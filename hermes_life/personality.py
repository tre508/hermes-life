"""Versioned approved identity, bounded outcome-based experience context.

MEM-AUD-01 (memory-and-identity.md §3.1): the persona is a VERSIONED, APPROVED
configuration — not a hardcoded constant. Revisions are created as drafts via
the API, activated by an explicit approval, and reverted by approving an older
revision again. Ordinary memory extraction never writes this store; only the
identity routes do. Revision 1 is seeded from the original built-in persona so
existing behaviour is preserved bit-for-bit.
"""
import hashlib
import time
import json
import uuid
from pathlib import Path

from .store import now
from .context_budget import ContextBudget
from .retrieval_audit import RetrievalAudit
from .retrieval import asks_about_history
from . import memory_scope as scope
from .reflection import Reflection
from .technical_memory import TechnicalMemory, observation, split_report_full, REPORT_INSTRUCTIONS
from .conversation_recall import Recall

def _load_persona():
    """soul.md is the single source of truth for the persona text.

    The worker CLI identity (~/.hermes/SOUL.md, deployed by
    tools/devconfig/I-sync-worker-soul.sh) and this app must never drift apart,
    so the persona is read from the repo's soul.md instead of being duplicated
    here as a constant. Everything after the document's own title line is
    persona content: identity, non-negotiables, flavor lines and boundaries.

    A missing file is a hard error on purpose. Falling back to a stale embedded
    copy is exactly how the two identities drifted apart before.
    """
    here = Path(__file__).resolve()
    for candidate in (here.parent.parent / 'soul.md', here.parent / 'soul.md'):
        if candidate.is_file():
            text = candidate.read_text(encoding='utf-8').strip()
            title = '**SOUL.md**'
            if text.startswith(title):
                text = text[len(title):].lstrip('\n').strip()
            return text
    raise RuntimeError(
        'soul.md not found next to the hermes_life package; the persona is '
        'defined there (single source of truth) and cannot be synthesised')


PERSONA = _load_persona()

#: HL-PERS-001 §2 layer 2 / §3 Experience: an "experience" is a terminal, user-facing task outcome.
#: 'stopped' is not a task state in this system (it is an internal verification reason), so it is absent.
TERMINAL_TASK_STATES = ('completed', 'failed', 'cancelled')

#: Upper bound for one identity revision. The canonical persona (soul.md) is the
#: single source of truth and is ~15k chars, so the old 8000 cap blocked
#: activating it outright. The bound still exists so a runaway document cannot
#: be injected into every prompt.
MAX_IDENTITY_CHARS = 24000

#: MEM-AUD-01: one versioned identity store. A single active revision is
#: enforced by a partial unique index; history is retained for audit/revert.
IDENTITY_SCHEMA = """
CREATE TABLE IF NOT EXISTS hl_identity_revisions (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL UNIQUE,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','retired')),
    approved_by TEXT,
    effective_at TEXT,
    note TEXT,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_single_active
    ON hl_identity_revisions(status) WHERE status='active';
"""


class Personality:
    def __init__(self, store, episodic_memory=None, relational_memory=None, retrieval=None):
        self.store = store
        with store.lock:
            store.connection.executescript(IDENTITY_SCHEMA)
            # Seed revision 1 from the built-in persona exactly once: existing
            # deployments keep their behaviour bit-for-bit, and the seeded row
            # gives the approval/revert flow an auditable baseline.
            empty = store.connection.execute(
                'SELECT COUNT(*) FROM hl_identity_revisions').fetchone()[0] == 0
            if empty:
                store.connection.execute(
                    """INSERT INTO hl_identity_revisions
                       (id,version,content,status,approved_by,effective_at,note,created_at)
                       VALUES (?,?,?,?,?,?,?,?)""",
                    (str(uuid.uuid4()), 1, PERSONA, 'active', 'bootstrap',
                     now(), 'initial built-in persona (seeded)', now()))
            store.connection.commit()
        self.reflection = Reflection(store)
        self.technical_memory = TechnicalMemory(store)
        self.recall = Recall(store)  # User preferences, corrections, decisions, workflows
        self.episodic_memory = episodic_memory  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
        self.relational_memory = relational_memory  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
        self.retrieval = retrieval  # memory-and-identity.md §5.3 (retrieval)
        # MEM-AUD-07: request-level retrieval audit (schema v50).
        self.retrieval_audit = RetrievalAudit(store)

    # ------------------------------------------------------------- identity (MEM-AUD-01)

    def active_identity(self):
        """The one active approved identity revision (or None before seeding)."""
        with self.store.lock:
            row = self.store.connection.execute(
                "SELECT * FROM hl_identity_revisions WHERE status='active'").fetchone()
        return dict(row) if row else None

    def revisions(self):
        """All identity revisions, newest first — the audit trail."""
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_identity_revisions ORDER BY version DESC').fetchall()
        return [dict(r) for r in rows]

    def create_identity_revision(self, content, note=None, actor='user'):
        """Stage a DRAFT identity revision. Nothing active changes until approve_identity."""
        content = (content or '').strip()
        # 24000 (not 8000): the canonical persona is soul.md, currently ~15k chars
        # including its non-negotiables/flavor/boundaries sections. The old 8000
        # cap made the single source of truth impossible to activate at all.
        if not (20 <= len(content) <= MAX_IDENTITY_CHARS):
            raise ValueError(
                f'Identity content must be between 20 and {MAX_IDENTITY_CHARS} characters')
        with self.store.lock:
            version = self.store.connection.execute(
                'SELECT COALESCE(MAX(version),0)+1 FROM hl_identity_revisions').fetchone()[0]
            ident = str(uuid.uuid4())
            self.store.connection.execute(
                """INSERT INTO hl_identity_revisions
                   (id,version,content,status,approved_by,effective_at,note,created_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (ident, version, content, 'draft', None, None,
                 (note or '').strip()[:500] or None, now()))
            self.store.connection.commit()
        self.store.emit('identity.revision_created', {
            'id': ident, 'version': version, 'actor': actor}, origin='personality')
        return {'id': ident, 'version': version, 'status': 'draft'}

    def approve_identity(self, ident, approved_by='user'):
        """Explicit approval: activates a draft OR re-activates a retired revision
        (that is the revert path). The previously active revision is retired.
        Ordinary memory extraction has no path into this method."""
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT id,status FROM hl_identity_revisions WHERE id=?', (ident,)).fetchone()
            if row is None:
                raise ValueError('Identity revision not found')
            if row['status'] == 'active':
                return self.active_identity()
            previous = self.store.connection.execute(
                "SELECT id FROM hl_identity_revisions WHERE status='active'").fetchone()
            stamp = now()
            if previous:
                self.store.connection.execute(
                    "UPDATE hl_identity_revisions SET status='retired' WHERE id=?",
                    (previous['id'],))
            self.store.connection.execute(
                """UPDATE hl_identity_revisions
                   SET status='active', approved_by=?, effective_at=? WHERE id=?""",
                ((approved_by or 'user').strip()[:120] or 'user', stamp, ident))
            self.store.connection.commit()
        revision = self.active_identity()
        self.store.emit('identity.activated', {
            'id': revision['id'], 'version': revision['version'],
            'previous_id': previous['id'] if previous else None,
            'approved_by': revision['approved_by']}, origin='personality')
        return revision

    def record_applied_context(self, task_id, persona_sha256, memory_ids, lesson_ids,
                               identity_revision=None, context_tokens=None):
        """Record what this run was given, so "the profile adapted future behaviour" is checkable.

        HL-PERS-001 §7 #5 / §9: written before the model runs — it describes the input, not a claim the
        model made about itself. JSON keeps the ids inspectable without another table.
        MEM-AUD-01: identity_revision records WHICH approved revision was loaded, not just a hash.
        """
        if not task_id:return None
        applied={'applied_persona_sha256':persona_sha256,
                 'applied_memory_ids':json.dumps(sorted(set(memory_ids))),
                 'applied_lesson_ids':json.dumps(sorted(set(lesson_ids))),
                 'applied_identity_revision':identity_revision,
                 'context_tokens':context_tokens}
        with self.store.lock:
            self.store.connection.execute(
                'UPDATE tasks SET applied_persona_sha256=?, applied_memory_ids=?, applied_lesson_ids=?,'
                ' applied_identity_revision=?, context_tokens=? WHERE id=?',
                (applied['applied_persona_sha256'],applied['applied_memory_ids'],
                 applied['applied_lesson_ids'],identity_revision,context_tokens,task_id))
            self.store.connection.commit()
        return applied

    def get(self):
        with self.store.lock:
            row = self.store.connection.execute('SELECT COUNT(*) FROM persona_experiences').fetchone()
        revision = self.active_identity()
        persona = revision['content'] if revision else PERSONA
        return {'name':'Hermes', 'persona':persona, 'mode':'versioned-identity',
                'identity_revision': (
                    {'id': revision['id'], 'version': revision['version'],
                     'approved_by': revision['approved_by'], 'effective_at': revision['effective_at']}
                    if revision else None),
                'experience_count':row[0]}

    def experiences(self, limit=5):
        """Recent terminal task outcomes — NOT the internal reflective-run store (see reflection.stats)."""
        with self.store.lock:
            return self.store.connection.execute(
                'SELECT task_id, goal_id, state, note, created_at FROM persona_experiences'
                ' ORDER BY id DESC LIMIT ?',
                (min(max(int(limit),0),10),)
            ).fetchall()

    def record_experience(self, task_id, state, note='', goal_id=None):
        """Record one experience for a terminal task outcome (HL-PERS-001 §3 Experience collection).

        A non-terminal state is refused rather than guessed, and the row is keyed by task_id, so one task
        contributes exactly one experience even if its terminal state is written more than once.
        """
        if state not in TERMINAL_TASK_STATES:
            return None
        entry = {'task_id': task_id, 'goal_id': goal_id, 'state': state, 'note': (note or '')[:600]}
        with self.store.lock:
            self.store.connection.execute(
                '''INSERT INTO persona_experiences (task_id,goal_id,state,note,created_at)
                   VALUES (:task_id,:goal_id,:state,:note,:created_at)
                   ON CONFLICT(task_id) DO UPDATE SET
                     goal_id=excluded.goal_id, state=excluded.state, note=excluded.note''',
                {**entry, 'created_at': now()})
            self.store.connection.commit()
        return entry

    def learned_profile(self, limit=10):
        """Get the current learned behavioral profile: active preferences, corrections, decisions, workflows."""
        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, content, kind, source_conversation_id, source_turn_id, created_at,
                          updated_at, evidence_excerpt, origin, confidence, expires_at,
                          rationale, decided_by
                   FROM hl_memories WHERE status="active"
                   -- HL-PERS-001 §5E: an explicit user statement outranks a model inference, and
                   -- NULL origin (a row written before v30) is not known to be explicit.
                   ORDER BY (origin="explicit") DESC, kind="preference" DESC, kind="correction" DESC,
                            updated_at DESC LIMIT ?''',
                (min(max(int(limit),0),20),)
            ).fetchall()
        return [dict(r) for r in rows]

    def relevant_learned_context(self, prompt, conversation_id=None, limit=5):
        """Retrieve relevant learned memories for a task prompt."""
        return self.recall.retrieve(prompt, conversation_id, limit)


PROFILE_LIMITS = {'preference': 5, 'correction': 5, 'decision': 3, 'workflow': 3}
PROFILE_LABELS = {'preference': 'Preference', 'correction': 'Correction', 'decision': 'Decision', 'workflow': 'Workflow'}


def injected_profile_memories(learned_profile):
    """The learned memories a prompt actually receives, in the order they are printed.

    One source of truth for both the prompt and the record of what the prompt contained, so a run
    cannot claim to have been told something it never saw (HL-PERS-001 §7 #5).
    """
    selected = []
    for kind, cap in PROFILE_LIMITS.items():
        selected += [m for m in learned_profile if m.get('kind') == kind][:cap]
    return selected


def task_context(profile, learned_profile=None, task_knowledge=None):
    """Build the personality preamble including core identity and learned behavioral profile."""
    lines = ['[Hermes Life persona: fixed identity]', profile['persona'], '[/Hermes Life persona]']
    
    if learned_profile:
        injected = injected_profile_memories(learned_profile)
        if injected:
            # Provenance is labelled so the model can weigh an explicit statement above an inference.
            def line(label, memory):
                origin = memory.get('origin') if isinstance(memory, dict) else None
                return f'- {label}{" (user-stated)" if origin == "explicit" else " (inferred)"}: {memory["content"]}'
            lines.append('')
            lines.append('[Learned behavioral profile — durable preferences from prior interaction]')
            for m in injected:
                lines.append(line(PROFILE_LABELS[m['kind']], m))
            lines.append('[/Learned behavioral profile]')
    
    if task_knowledge:
        lines.append('')
        lines.append(task_knowledge)
    
    return '\n'.join(lines) + '\n\n'


def compose_prompt(*, library, profile, learned_profile, task_knowledge,
                   episodic_context=None, relational_context=None,
                   memory_context=None, lessons, reflections, prompt,
                   budget=None):
    """The single, documented context-assembly order for a user-facing prompt (HL-PERS-001 §5A/§5C/#11).

    This function is the only owner of that order: nothing else concatenates these sources, so a source
    cannot be injected twice or in an unstated position. The order is:

    1. reference-library excerpts   retrieved, untrusted source data (verify before use)
    2. core identity                the fixed persona
    3. learned behavioural profile  durable preferences / corrections / decisions / workflows
    4. recalled task memory         past turns and learned memories relevant to this prompt
    5. contextual memory            retrieved from all memory layers (memory-and-identity.md §5.3 (retrieval))
       (replaces separate episodic + relational blocks when available)
    6. (legacy) episodic memory     significant shared experiences — only when memory_context is absent
    7. (legacy) relational memory   conversational patterns — only when memory_context is absent
    8. technical lessons            stored evidence-backed lessons that matched the prompt
    9. past reflections             prior outcome summaries
    10. the task prompt
    11. the learning-report protocol asked to be appended to the human answer
    """
    memory_block = memory_context or (episodic_context or '') + (relational_context or '')
    identity_block = task_context(profile, learned_profile, task_knowledge)
    sections = [
        ('library', library, 10),
        ('identity', identity_block, 90),
        ('memory', memory_block, 40),
        ('lessons', lessons, 30),
        ('reflections', reflections, 20),
        ('prompt', prompt + '\n\n' + REPORT_INSTRUCTIONS, 100),
    ]
    if budget is None:
        return ''.join(text for _name, text, _priority in sections)
    # MEM-AUD-11: one budget covers the WHOLE assembled prompt. The identity
    # and the user's own prompt have the highest priority and survive; the
    # least valuable context is trimmed first.
    assembled, report = budget.fit(sections)
    compose_prompt.last_report = report
    return assembled


class PersonalityAdapter:
    """Injects the effective personality context — for user-facing work only.

    HL-PERS-001 §5A/§5C/§6/#11: the persona, the learned behavioural profile, recalled lessons,
    reflections and the learning-report protocol belong to work the user asked for. Analysis passes
    (criteria compilation, adjudication, memory extraction) answer in data, so they keep the prompt
    exactly as written and record nothing: evidence is judged on evidence, and an internal call
    cannot inflate the experience/lesson stores with its own output.
    """
    def __init__(self, delegate, personality, audience='chat', library=None):
        self.delegate=delegate
        self.personality=personality
        self.audience=audience
        self.library=library
    def available(self):
        return self.delegate.available()
    @property
    def transport(self):
        # Discovery/investigation/formulation/implementation assert the SSH work-machine
        # transport by inspecting the outermost adapter, so the value has to
        # survive this wrapper chain.
        return getattr(self.delegate,'transport',None)
    def _ssh_base(self):
        return self.delegate._ssh_base()
    def run(self, prompt, event_callback, task_id=None, **chat_model):
        if self.audience!='chat' or self.personality is None:
            return self.delegate.run(prompt,event_callback,task_id,**chat_model) if chat_model else self.delegate.run(prompt,event_callback,task_id)
        # MEM-AT-04: `limitations` is reported metadata for the audit, NOT a
        # delegate argument — the adapter's run() signature does not accept
        # it, so it is taken out of the kwargs before the delegate is called.
        limitations = list((chat_model or {}).pop('limitations', []) or [])
        reflection=self.personality.reflection
        memory=self.personality.technical_memory
        kinds=[]
        tool_evidence=[]
        relevant=memory.recall(prompt)
        
        # Get learned behavioral profile for this task
        learned = self.personality.learned_profile()
        
        # Get relevant memories from conversation recall, keeping the ids so the run can record what it
        # was actually told (HL-PERS-001 §7 #5) instead of leaving "it adapted" unverifiable.
        # MEM-AUD-04: retrieval is scoped — the task's project decides which
        # project memories may enter this prompt, and user-global memories
        # remain visible everywhere.
        project_scope = scope.project_for_task(self.personality.store, task_id)
        # MEM-AUD-11: the recalled history is capped by a token slice, and the
        # whole prompt is capped by the global budget below.
        history_budget = ContextBudget(
            total_tokens=max(200, int(ContextBudget().available_tokens * 0.25)),
            response_reserve=0, conversation_reserve=0)
        entries = self.personality.recall.relevant_context(
            prompt, project_scope=project_scope,
            max_tokens=history_budget.available_tokens)
        relevant_memories = self.personality.recall.format_relevant_context(entries)
        # Every memory that reaches the prompt: the retrieved history AND the learned-profile block.
        applied_memory_ids = sorted({entry['memory_id'] for entry in entries if entry['memory_id']}
                                    | {row['id'] for row in injected_profile_memories(learned)})
        
        # Retrieve contextual memory via the enhanced pipeline (memory-and-identity.md §5.3 (retrieval))
        # or fall back to the legacy separate-layer calls.
        memory_context = ''
        episodic_context = ''
        relational_context = ''
        retrieval_entries = []
        retrieval_layers = []
        retrieval = getattr(self.personality, 'retrieval', None)
        if retrieval is not None:
            try:
                ctx = retrieval.retrieve(prompt, project_scope=project_scope)
                if ctx.context_block:
                    memory_context = ctx.context_block
                    applied_memory_ids.extend(ctx.entry_ids)
                retrieval_entries = list(ctx.entries or [])
                retrieval_layers = list((ctx.metadata or {}).get('layers_contributed') or [])
            except Exception:
                pass  # Pipeline failure falls through to legacy path

        # Legacy fallback: separate episodic + relational retrieval
        if not memory_context:
            episodic_context = ''
            relational_context = ''
            if hasattr(self.personality, 'episodic_memory') and self.personality.episodic_memory is not None:
                ep_entries = self.personality.episodic_memory.relevant_context(
                    prompt, project_scope=project_scope)
                episodic_context = self.personality.episodic_memory.format_context(ep_entries)
                applied_memory_ids.extend(e[1]['id'] for e in ep_entries)
            if hasattr(self.personality, 'relational_memory') and self.personality.relational_memory is not None:
                rel_entries = self.personality.relational_memory.relevant_context(
                    prompt, project_scope=project_scope)
                relational_context = self.personality.relational_memory.format_context(rel_entries)
                applied_memory_ids.extend(r[1]['id'] for r in rel_entries)
            memory_context = (episodic_context or '') + (relational_context or '')
            # MEM-AT-07: the legacy path owes the model the same truthful
            # statement the pipeline gives it — "no adequate history" rather
            # than a blank the model may fill with an invented exchange.
            if not memory_context and asks_about_history(prompt):
                memory_context = ('[Memory context — no adequate history was found for this '
                                  'request. Do not invent a prior exchange, decision or '
                                  'preference; say that it is not recorded.]\n\n')
        applied_memory_ids = sorted(set(applied_memory_ids))
        
        def collect(kind, payload):
            if len(kinds)<1000: kinds.append(str(kind)[:80])
            evidence=observation(kind,payload)
            if evidence is not None and len(tool_evidence)<80:
                tool_evidence.append(evidence)
            event_callback(kind,payload)
        
        # Build the augmented prompt through the single documented assembly order. The library is one
        # source *inside* that order, not a wrapper around it (HL-PERS-001 §5A/§5C/#11).
        request_started = time.perf_counter()
        profile = self.personality.get()
        # MEM-AUD-11: one token budget for the whole prompt, with room
        # reserved for the response and the current conversation.
        budget = ContextBudget()
        augmented = compose_prompt(
            library=self.library.context(prompt) if self.library is not None else '',
            profile=profile, learned_profile=learned, task_knowledge=relevant_memories,
            memory_context=memory_context,
            lessons=memory.context(relevant), reflections=reflection.context(prompt), prompt=prompt,
            budget=budget)
        # Recorded before the delegate runs: this is the input the task received.
        revision = profile.get('identity_revision')
        context_tokens = getattr(compose_prompt, 'last_report', {}).get('used_tokens')
        self.personality.record_applied_context(task_id,
            hashlib.sha256(profile['persona'].encode('utf-8')).hexdigest(),
            applied_memory_ids, [row['id'] for row in relevant],
            identity_revision=revision['id'] if revision else None,
            context_tokens=context_tokens)
        # MEM-AUD-07: request-level retrieval audit — request id, identity
        # revision, the memory ids AND revisions that were selected, status,
        # timing and budget usage. Without this, "what was the model told?" is
        # only answerable by reading the prompt builder.
        audit = getattr(self.personality, 'retrieval_audit', None)
        if audit is not None:
            try:
                # MEM-AT-04: the provider/model that ran is recorded WITH the
                # identity revision and the selected memories, so "the same
                # approved identity and eligible context were used across a
                # provider change" is checkable instead of assumed.
                provider = chat_model.get('provider') if chat_model else None
                model = chat_model.get('model') if chat_model else None
                audit.record(
                    request_id=task_id or str(uuid.uuid4()),
                    task_id=task_id,
                    audience=self.audience,
                    identity_revision=revision['id'] if revision else None,
                    prompt=prompt,
                    entries=retrieval_entries,
                    status='ok',
                    duration_ms=int((time.perf_counter() - request_started) * 1000),
                    context_tokens=context_tokens,
                    budget_total_tokens=budget.total_tokens,
                    provider=provider,
                    model=model,
                    limitations=limitations)
            except Exception:
                pass  # auditing must never break a response
        
        try:
            result=self.delegate.run(augmented,collect,task_id,**chat_model) if chat_model else self.delegate.run(augmented,collect,task_id)
        except Exception as exc:
            run_id=reflection.record(prompt,None,kinds,error=exc)
            memory.track_reuse([row['id'] for row in relevant],run_id,'failed')
            raise
        if isinstance(result,dict):
            raw=result.get('result','')
            clean,lessons,applied=split_report_full(raw)
            result=dict(result)
            result['result']=clean
            run_id=reflection.record(prompt,result,kinds)
            memory.record(run_id,prompt,lessons,tool_evidence)
            memory.track_reuse([row['id'] for row in relevant],run_id,'completed')
            memory.record_applications(run_id,applied,[row['id'] for row in relevant],tool_evidence)
        return result
    def cancel(self, task_id):
        return self.delegate.cancel(task_id)

def add_identity_routes(app, runtime):
    """MEM-AUD-01 routes: inspect, stage, approve/revert identity revisions.

    Every change is explicit and auditable — drafts never affect responses,
    activation requires an approver, and reverting is approving an older
    revision again. Memory extraction has no path into these handlers.
    """
    personality = runtime.personality

    @app.get('/api/identity/current')
    def identity_current():
        revision = personality.active_identity()
        if revision is None:
            from fastapi import HTTPException
            raise HTTPException(503, 'no active identity revision')
        return revision

    @app.get('/api/identity/revisions')
    def identity_revisions():
        return {'revisions': personality.revisions()}

    @app.post('/api/identity/revisions')
    def identity_create(payload: dict):
        try:
            return personality.create_identity_revision(
                str(payload.get('content') or ''),
                note=payload.get('note'),
                actor=str(payload.get('actor') or 'user'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))

    @app.post('/api/identity/revisions/{revision_id}/approve')
    def identity_approve(revision_id: str, payload: dict = {}):
        try:
            return personality.approve_identity(
                revision_id, approved_by=str(payload.get('approved_by') or 'user'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))
