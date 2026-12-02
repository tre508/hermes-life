"""Autonomous episodic and relational memory formation (memory-and-identity.md §5.1 (formation)).

Evaluates conversation turns after completion and proposes episodic/relational
memory records without requiring the user to explicitly request storage.

Hooks into Runtime.run_task() alongside vault_memory.extract_completed().
"""
import json
import os
import re
import uuid
from pathlib import Path

from .conversation_recall import stamp, tokens
from . import memory_scope as scope
from .memory_evidence import MemoryEvidence
from . import secret_screen

# MEM-AUD-14: the credential screen lives in one module now and is applied
# to BOTH sides of the exchange. The old regex only ran on the user message,
# so an assistant echo of a secret was formed into a memory.
PRIVATE = re.compile(r'(?i)(?:password\s*[:=]|api[_ -]?key\s*[:=]|bearer\s+[a-z0-9]|sk-[a-z0-9]|private[_ -]?key|-----BEGIN .*PRIVATE KEY-----)')

#: Episodic kinds deemed significant enough for autonomous formation.
AUTO_EPISODIC_KINDS = (
    'significant_conversation', 'shared_discovery', 'milestone',
    'unfinished_discussion', 'lesson_learned', 'humorous_exchange',
    'important_decision',
)

#: Relational categories that can be detected conversationally.
AUTO_RELATIONAL_CATEGORIES = (
    'shared_reference', 'conversational_dynamic', 'collaborative_pattern',
    'evolving_understanding', 'shared_humour', 'recurring_theme',
)


#: MEM-AUD-02: durable formation markers. `hl_autonomous_formation_runs` is the
#: idempotency ledger for episodic/relational formation (one row per task), and
#: `hl_relational_reinforcements` guarantees a retried job cannot double-count a
#: reinforcement of the same memory from the same task.
FORMATION_SCHEMA = """
CREATE TABLE IF NOT EXISTS hl_autonomous_formation_runs (
    task_id TEXT PRIMARY KEY,
    conversation_id TEXT,
    state TEXT NOT NULL,
    summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hl_relational_reinforcements (
    task_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (task_id, memory_id)
);
"""


def _compact(text):
    return ' '.join(str(text).split())


def _parse_json(text):
    text = text.strip()
    if text.startswith('```'):
        text = re.sub(r'^```(?:json)?\s*|\s*```$', '', text, flags=re.I).strip()
    return json.loads(text)


# --------------------------------------------------------------------------- formation prompts

_EPISODIC_PROMPT = """You are a memory formation service. Your only job is to evaluate a conversation
exchange and determine whether it produced something worth remembering as an
episodic memory — a significant experience, discovery, milestone, unfinished
discussion, lesson, humorous exchange, or important decision.

Rules:
- Only propose memories that are clearly supported by the conversation text.
- Do NOT fabricate significance where none exists.
- Most routine exchanges produce nothing durable — return empty in that case.
- The summary must be factual and grounded in the exchange, not dramatic.
- Max 3 candidates. Quality over quantity.
- Return ONLY valid JSON, no other text.

EXISTING EPISODIC MEMORIES:
{existing}

USER MESSAGE:
{user_text}

ASSISTANT RESPONSE:
{assistant_text}

Respond with a JSON object in this exact schema:
{{
  "candidates": [
    {{
      "kind": "significant_conversation|shared_discovery|milestone|unfinished_discussion|lesson_learned|humorous_exchange|important_decision",
      "title": "short descriptive title",
      "summary": "concise factual summary of what happened (20-400 chars)",
      "context": "narrative context of the exchange",
      "significance": "why this matters or is worth remembering",
      "retrieval_triggers": ["keyword1", "keyword2", ...],
      "emotional_context": "optional emotional tone"
    }}
  ]
}}

If nothing is worth remembering as an episodic memory, return {{"candidates": []}}.
"""



_RELATIONAL_PROMPT = """You are a relational memory formation service. Your only job is to evaluate
a conversation exchange and detect whether it reveals or reinforces a
relational pattern: shared references, conversational dynamics, collaborative
patterns, evolving understanding, shared humour, or recurring themes.

Rules:
- Only propose memories that are clearly supported by the conversation text.
- Do NOT fabricate rapport where none exists.
- Most routine exchanges produce nothing durable — return empty in that case.
- Max 2 candidates. Quality over quantity.
- Return ONLY valid JSON, no other text.

EXISTING RELATIONAL MEMORIES:
{existing}

USER MESSAGE:
{user_text}

ASSISTANT RESPONSE:
{assistant_text}

Respond with a JSON object in this exact schema:
{{
  "candidates": [
    {{
      "category": "shared_reference|conversational_dynamic|collaborative_pattern|evolving_understanding|shared_humour|recurring_theme",
      "title": "short descriptive title",
      "context": "description of the relational pattern (20+ chars)",
      "significance": "why this matters for the conversational relationship",
      "retrieval_triggers": ["keyword1", "keyword2", ...],
      "reinforce_existing_id": "optional: id of an existing relational memory this reinforces"
    }}
  ]
}}

If nothing worth remembering relationally, return {{"candidates": []}}.
"""



#: Words too common to say anything about grounding.
_STOPWORDS = frozenset('the and that have this for with you your they from were was been\nare not but all can will would there their they them then than what when which who\nhow why did does do done has had here him his her she about into over under more\nmost some such only own same very just also because while where both each few')


def _content_tokens(text):
    """Content words of a candidate, used for deterministic grounding checks."""
    words = re.findall(r"[a-z0-9']+", (text or '').lower())
    return {w for w in words if len(w) >= 4 and w not in _STOPWORDS}


def classify_origin(candidate_text, user_text, assistant_text):
    """Decide WHO the claim came from — mechanically, not from the model.

    MEM-AT-09: "Assistant-generated suggestions and unverified claims are not
    user preferences or confirmed events." The formation service proposes
    candidates, so the candidate itself cannot be trusted to say where it
    came from — the grounding is measured against the two sides of the
    exchange.

    Returns (origin, evidence_class):
      user_stated       the claim is grounded in what the USER said
      assistant_generated  the claim is grounded in the ASSISTANT's words
      observed          grounded in the exchange as a whole
      unknown           not grounded enough to tell
    """
    tokens = _content_tokens(candidate_text)
    if not tokens:
        return 'unknown', 'unknown'
    user_tokens = _content_tokens(user_text)
    assistant_tokens = _content_tokens(assistant_text)
    in_user = len(tokens & user_tokens) / len(tokens)
    in_assistant = len(tokens & assistant_tokens) / len(tokens)
    if in_user >= 0.4 and in_user >= in_assistant:
        return 'user_stated', 'user_stated'
    if in_assistant >= 0.4:
        return 'assistant_generated', 'inference'
    if in_user > 0.2 or in_assistant > 0.2:
        return 'observed', 'observed'
    return 'unknown', 'unknown'


# ======================================================================= AutonomousMemory

class AutonomousMemory:
    """Autonomous formation of episodic and relational memories after conversation turns.

    Hooks into Runtime.run_task() alongside the existing VaultMemory extraction.
    Each extracted memory is validated and stored via the existing EpisodicMemory
    and RelationalMemory classes, then mirrored to the Obsidian vault.
    """

    def __init__(self, store, episodic_memory, relational_memory, adapter=None):
        self.store = store
        self.episodic = episodic_memory
        self.relational = relational_memory
        self.adapter = adapter
        # MEM-AUD-05/AT-05: source anchors for the episodic and relational
        # families — the same evidence service the semantic path uses.
        self.evidence = MemoryEvidence(store)
        # MEM-AUD-02: idempotency is DURABLE, not an in-memory set. The
        # formation ledger (one row per task) replaces the old `_processed`
        # set, which restarted with the process and silently truncated.
        with store.lock:
            store.connection.executescript(FORMATION_SCHEMA)
            store.connection.commit()

    # ---- read conversation turn (parallels VaultMemory._read) ----

    def _read_turn(self, conversation_id, task_id):
        """Read the most recent user+assistant turn for a completed task."""
        with self.store.lock:
            db = self.store.connection
            task = db.execute('SELECT state FROM tasks WHERE id=?', (task_id,)).fetchone()
            if not task or task['state'] != 'completed':
                return None
            user = db.execute('''SELECT t.id, t.content FROM hl_conversation_turns t
                WHERE t.conversation_id=? AND t.task_id=? AND t.role='user'
                AND NOT EXISTS(SELECT 1 FROM hl_turn_revisions r WHERE r.original_turn_id=t.id)
                ORDER BY t.id DESC LIMIT 1''',
                (conversation_id, task_id)).fetchone()
            if not user:
                return None
            assistant = db.execute('''SELECT content FROM hl_conversation_turns
                WHERE conversation_id=? AND task_id=? AND role='assistant'
                ORDER BY id DESC LIMIT 1''',
                (conversation_id, task_id)).fetchone()
            return dict(user), (assistant['content'] if assistant else '')

    def _existing_episodic(self):
        """Load recent active episodic memories for dedup/context."""
        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, title, summary, kind, retrieval_triggers
                   FROM hl_episodic_memories WHERE status='active'
                   ORDER BY created_at DESC LIMIT 80'''
            ).fetchall()
        return [dict(r) for r in rows]

    def _existing_relational(self):
        """Load recent active relational memories for dedup/reinforce."""
        with self.store.lock:
            rows = self.store.connection.execute(
                '''SELECT id, category, title, context, retrieval_triggers,
                          reinforced_count
                   FROM hl_relational_memories WHERE status='active'
                   ORDER BY last_reinforced_at DESC LIMIT 80'''
            ).fetchall()
        return [dict(r) for r in rows]

    # ---- episodic formation ----

    def _propose_episodic(self, user_text, assistant_text, existing):
        """Ask the analysis adapter to propose episodic memory candidates."""
        if self.adapter is None:
            return []
        old = [{'id': e['id'], 'title': e['title'][:100],
                'summary': e['summary'][:300], 'kind': e['kind']}
               for e in existing[:30]]
        prompt = _EPISODIC_PROMPT.format(
            existing=json.dumps(old, ensure_ascii=False),
            user_text=json.dumps(user_text[:3000], ensure_ascii=False),
            assistant_text=json.dumps(assistant_text[:2000], ensure_ascii=False),
        )
        response = self.adapter.run(prompt, lambda *_: None)
        try:
            obj = _parse_json(response.get('result', ''))
        except (json.JSONDecodeError, ValueError) as exc:
            # HA-030: an unparsable proposal is a rejection like any other and must show up in
            # the accounting instead of silently looking like "nothing worth remembering".
            return [], type(exc).__name__
        if not isinstance(obj, dict):
            return [], 'not_a_json_object'
        items = obj.get('candidates', [])
        if not isinstance(items, list):
            return [], 'invalid_candidates_container'
        return [item for item in items if isinstance(item, dict)], None

    def _store_episodic(self, candidate, conversation_id, source_turn_id, project_scope=None,
                        user_text='', assistant_text=''):
        """Validate and store an episodic candidate.

        Returns (stored id or None, rejection reason or None) — a rejected candidate must say
        why, so the formation summary can show what the validators actually cost (HA-030).
        """
        kind = candidate.get('kind', '')
        if kind not in AUTO_EPISODIC_KINDS:
            return None, 'invalid_kind'
        title = _compact(candidate.get('title', ''))[:200]
        summary = _compact(candidate.get('summary', ''))
        if not title:
            return None, 'missing_title'
        if not summary:
            return None, 'missing_summary'
        # HA-030: an over-long summary is trimmed to the store's ceiling, not discarded — its
        # length says nothing about whether the memory is grounded in the exchange.
        summary = summary[:4000].rstrip()
        if len(summary) < 20:
            return None, 'short_summary'
        # MEM-AUD-02: source-keyed dedup FIRST (LLM proposal second). A retried
        # job re-proposes the same candidate; the source turn + title pair is
        # the same memory, so it must not be stored twice.
        if source_turn_id:
            with self.store.lock:
                duplicate = self.store.connection.execute(
                    """SELECT id FROM hl_episodic_memories
                       WHERE source_turn_id=? AND title=? AND status='active' LIMIT 1""",
                    (source_turn_id, title)).fetchone()
            if duplicate is not None:
                # Already stored by an earlier attempt of this same job — the
                # memory exists, but this attempt did not store it, so it must
                # not be counted as newly formed.
                return None, 'duplicate_source'
        context = _compact(candidate.get('context', ''))[:2000] or None
        significance = _compact(candidate.get('significance', ''))[:1000] or None
        triggers = candidate.get('retrieval_triggers')
        if isinstance(triggers, list):
            triggers = [str(t) for t in triggers if isinstance(t, (str, int))][:20]
        else:
            triggers = None
        emotional = _compact(candidate.get('emotional_context', ''))[:500] or None
        # MEM-AT-09: who said it? A claim grounded only in the ASSISTANT's
        # words is an assistant suggestion, not a user fact.
        origin, evidence_class = classify_origin(
            f"{title} {summary} {context}", user_text, assistant_text)
        try:
            result = self.episodic.record(
                title=title, summary=summary, kind=kind,
                context=context, significance=significance,
                retrieval_triggers=triggers,
                emotional_context=emotional,
                conversation_id=conversation_id,
                source_turn_id=source_turn_id,
                project_scope=project_scope,
                evidence_class=evidence_class,
                origin=origin,
            )
            # MEM-AT-05: an episodic memory carries the SOURCE it came from,
            # not just the conversation it happened in. The anchor is what
            # makes "show me the original exchange" answerable.
            if source_turn_id:
                try:
                    self.evidence.add_source(
                        'episodic', result['id'], 'message', source_turn_id,
                        excerpt=summary[:300])
                except Exception:
                    # The anchor is enrichment: a store without the anchor
                    # table still stores the memory. It must never cost the
                    # formation itself.
                    pass
            return result['id'], None
        except (ValueError, TypeError):
            return None, 'store_rejected'

    # ---- relational formation ----

    def _propose_relational(self, user_text, assistant_text, existing):
        """Ask the analysis adapter to propose relational memory candidates."""
        if self.adapter is None:
            return []
        old = [{'id': e['id'], 'category': e['category'],
                'title': e['title'][:100], 'context': e['context'][:300],
                'reinforced_count': e['reinforced_count']}
               for e in existing[:30]]
        prompt = _RELATIONAL_PROMPT.format(
            existing=json.dumps(old, ensure_ascii=False),
            user_text=json.dumps(user_text[:3000], ensure_ascii=False),
            assistant_text=json.dumps(assistant_text[:2000], ensure_ascii=False),
        )
        response = self.adapter.run(prompt, lambda *_: None)
        try:
            obj = _parse_json(response.get('result', ''))
        except (json.JSONDecodeError, ValueError) as exc:
            return [], type(exc).__name__
        if not isinstance(obj, dict):
            return [], 'not_a_json_object'
        items = obj.get('candidates', [])
        if not isinstance(items, list):
            return [], 'invalid_candidates_container'
        return [item for item in items if isinstance(item, dict)], None

    def _reinforce_once(self, task_id, memory_id, triggers):
        """Reinforce a relational memory at most once per task.

        MEM-AUD-02: a retried job must not inflate reinforcement counts.
        """
        with self.store.lock:
            cursor = self.store.connection.execute(
                'INSERT OR IGNORE INTO hl_relational_reinforcements (task_id,memory_id,created_at)'
                ' VALUES (?,?,?)', (task_id, memory_id, stamp()))
            inserted = cursor.rowcount == 1
        if not inserted:
            return False
        self.relational.reinforce(memory_id, triggers)
        return True

    def _store_relational(self, candidate, conversation_id, task_id=None, project_scope=None,
                           user_text='', assistant_text='', source_turn_id=None):
        """Validate and store a relational candidate, handling reinforce vs new.

        Returns (result dict or None, rejection reason or None) — the same accounting contract
        as _store_episodic.
        """
        category = candidate.get('category', '')
        if category not in AUTO_RELATIONAL_CATEGORIES:
            return None, 'invalid_category'
        title = _compact(candidate.get('title', ''))[:200]
        context = _compact(candidate.get('context', ''))
        if not title:
            return None, 'missing_title'
        if not context or len(context) < 20:
            return None, 'short_context'
        significance = _compact(candidate.get('significance', ''))[:1000] or None
        triggers = candidate.get('retrieval_triggers')
        if isinstance(triggers, list):
            triggers = [str(t) for t in triggers if isinstance(t, (str, int))][:20]
        else:
            triggers = None
        reinforce_id = candidate.get('reinforce_existing_id', '')
        # MEM-AT-09: the grounding of THIS candidate. An assistant-only claim
        # cannot establish or reinforce a shared reference — the spec says
        # repeated user participation or explicit confirmation establishes one,
        # and lack of objection alone is not confirmation.
        origin, evidence_class = classify_origin(
            f"{title} {context}", user_text, assistant_text)

        # If the candidate names an existing memory to reinforce
        if reinforce_id:
            try:
                existing = self.relational.get(reinforce_id)
                if existing and existing['status'] == 'active':
                    if origin == 'assistant_generated':
                        # An assistant claim is not user participation — it
                        # cannot reinforce a shared reference.
                        return None, 'assistant_claim_cannot_reinforce'
                    if task_id and not self._reinforce_once(task_id, reinforce_id, triggers):
                        return {'id': reinforce_id, 'action': 'reinforced_duplicate'}, None
                    self.relational.reinforce(reinforce_id, triggers)
                    return {'id': reinforce_id, 'action': 'reinforced'}, None
            except (KeyError, ValueError):
                pass  # fall through to creating new

        # Check for strong similarity with existing active memories.
        # `_existing_relational` already selects active rows only — the old `existing['status']`
        # guard keyed on a column its query never returned and raised KeyError, silently killing
        # the whole relational batch once one memory existed (HA-030).
        if not reinforce_id:
            for existing in self._existing_relational():
                e_title = (existing.get('title') or '').lower()
                e_context = (existing.get('context') or '').lower()
                if (title.lower() == e_title or
                        context.lower()[:100] == e_context[:100]):
                    if origin == 'assistant_generated':
                        return None, 'assistant_claim_cannot_reinforce'
                    try:
                        if task_id and not self._reinforce_once(task_id, existing['id'], triggers):
                            return {'id': existing['id'], 'action': 'reinforced_duplicate'}, None
                        self.relational.reinforce(existing['id'], triggers)
                        return {'id': existing['id'], 'action': 'reinforced'}, None
                    except (KeyError, ValueError):
                        pass

        # Create new
        try:
            result = self.relational.record(
                category=category, title=title, context=context,
                significance=significance,
                retrieval_triggers=triggers,
                origin_conversation_id=conversation_id,
                project_scope=project_scope,
                evidence_class=evidence_class,
                origin=origin,
            )
            # MEM-AT-05: relational records anchor their source as well.
            if source_turn_id:
                try:
                    self.evidence.add_source(
                        'relational', result['id'], 'message', source_turn_id,
                        excerpt=context[:300])
                except Exception:
                    pass  # enrichment only — never costs the formation
            return {'id': result['id'], 'action': 'created'}, None
        except (ValueError, TypeError):
            return None, 'store_rejected'

    def _record_formation(self, task_id, conversation_id, state, summary):
        """Persist the formation outcome for a task (idempotency ledger)."""
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_autonomous_formation_runs
                   (task_id,conversation_id,state,summary,created_at,updated_at)
                   VALUES (?,?,?,?,?,?)
                   ON CONFLICT(task_id) DO UPDATE SET
                     state=excluded.state, summary=excluded.summary, updated_at=excluded.updated_at""",
                (task_id, conversation_id, state, json.dumps(summary, sort_keys=True, default=str),
                 stamp(), stamp()))
            self.store.connection.commit()

    def formation_runs(self, limit=100):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_autonomous_formation_runs ORDER BY updated_at DESC LIMIT ?',
                (min(max(int(limit), 1), 500),)).fetchall()
        return [dict(r) for r in rows]

    # ---- main extract method ----

    def extract_completed(self, conversation_id, task_id):
        """Evaluate a completed task for episodic and relational memory formation.

        Called from Runtime.run_task() after vault_memory.extract_completed().
        Returns count of memories formed.
        """
        # Skip if already processed or no adapter
        # MEM-AUD-02: the guard is a DURABLE ledger row, so a retried job (or a
        # restart) cannot form the same memories twice.
        if self.adapter is None:
            return 0
        if not conversation_id:
            return 0
        with self.store.lock:
            prior = self.store.connection.execute(
                'SELECT state FROM hl_autonomous_formation_runs WHERE task_id=?',
                (task_id,)).fetchone()
        if prior is not None and prior['state'] == 'done':
            self.store.emit('autonomous_memory.formation_duplicate_suppressed',
                            {'task_id': task_id}, task_id)
            return 0

        # Read the turn
        data = self._read_turn(conversation_id, task_id)
        if not data:
            return 0
        user_row, assistant_text = data
        user_text = user_row['content']
        # MEM-AUD-04: formation stamps the project the task belongs to, so a
        # project-scoped memory is only retrieved inside that project.
        project_scope = scope.project_for_task(self.store, task_id)

        # Skip very short or private messages
        if len(user_text) < 40 or len(user_text) > 6000:
            self._record_formation(task_id, conversation_id, 'skipped_short', {})
            return 0
        # MEM-AUD-14: screen BOTH sides. A secret can arrive in the user's
        # message OR in the assistant's answer (an echo), and neither may
        # become a durable memory.
        if secret_screen.contains_secret(user_text) or secret_screen.contains_secret(assistant_text):
            self._record_formation(task_id, conversation_id, 'skipped_private', {})
            return 0

        formed = 0
        # HA-030: every candidate outcome is counted and reported, so "the stores stayed empty"
        # can be told apart from "nothing was proposed" and "the validators said no" — the live
        # episodic/relational stores had 2/1 rows with no recorded reason for anything else.
        from collections import Counter
        layers = {'episodic': Counter(), 'relational': Counter()}

        def layer_summary(layer):
            counter = layers[layer]
            return {'candidates': counter['candidates'], 'stored': counter['stored'],
                    'reinforced': counter['reinforced'],
                    'rejected': {k[7:]: v for k, v in counter.items() if k.startswith('reject_')}}

        # Episodic
        try:
            existing_ep = self._existing_episodic()
            ep_candidates, ep_error = self._propose_episodic(user_text, assistant_text, existing_ep)
            layers['episodic']['candidates'] = len(ep_candidates)
            if ep_error:
                layers['episodic']['reject_' + ep_error] += 1
            for cand in ep_candidates[:3]:
                result, reason = self._store_episodic(cand, conversation_id, user_row['id'],
                                                       project_scope=project_scope,
                                                       user_text=user_text,
                                                       assistant_text=assistant_text)
                if result:
                    formed += 1
                    layers['episodic']['stored'] += 1
                else:
                    layers['episodic']['reject_' + (reason or 'unclassified')] += 1
        except Exception as exc:
            self.store.emit('autonomous_memory.episodic_failed',
                            {'task_id': task_id, 'error': type(exc).__name__}, task_id)
            layers['episodic']['reject_internal_error'] += 1

        # Relational
        try:
            existing_rel = self._existing_relational()
            rel_candidates, rel_error = self._propose_relational(user_text, assistant_text, existing_rel)
            layers['relational']['candidates'] = len(rel_candidates)
            if rel_error:
                layers['relational']['reject_' + rel_error] += 1
            for cand in rel_candidates[:2]:
                result, reason = self._store_relational(cand, conversation_id, task_id,
                                                       project_scope=project_scope,
                                                       user_text=user_text,
                                                       assistant_text=assistant_text,
                                                       source_turn_id=user_row['id'])
                if result:
                    action = result.get('action')
                    if action == 'reinforced_duplicate':
                        # A retry re-proposed the same reinforcement: the count
                        # was already bumped, so this is a rejection, not a store.
                        layers['relational']['reject_duplicate_source'] += 1
                    else:
                        formed += 1
                        # A reinforce re-bumps an existing row; only 'created' writes a new one.
                        layers['relational']['reinforced' if action == 'reinforced' else 'stored'] += 1
                else:
                    layers['relational']['reject_' + (reason or 'unclassified')] += 1
        except Exception as exc:
            self.store.emit('autonomous_memory.relational_failed',
                            {'task_id': task_id, 'error': type(exc).__name__}, task_id)
            layers['relational']['reject_internal_error'] += 1

        # Record the run — DURABLY (MEM-AUD-02). This row is what makes a
        # retry or a restart a no-op instead of a second formation.
        self._record_formation(task_id, conversation_id, 'done', {
            'memories_formed': formed,
            'episodic': layer_summary('episodic'),
            'relational': layer_summary('relational'),
        })

        self.store.emit('autonomous_memory.formation_summary',
                        {'task_id': task_id, 'memories_formed': formed,
                         'episodic': layer_summary('episodic'),
                         'relational': layer_summary('relational')}, task_id)
        if formed:
            self.store.emit('autonomous_memory.formation',
                            {'task_id': task_id, 'memories_formed': formed}, task_id)

        return formed


# ======================================================================= API routes

def add_autonomous_memory_routes(app, runtime):
    """Register autonomous memory endpoints."""
    autonomous: AutonomousMemory = runtime.autonomous_memory

    @app.get('/api/autonomous-memory/status')
    def autonomous_memory_status():
        return {
            'adapter_available': autonomous.adapter is not None,
            'processed_count': len(autonomous.formation_runs(500)),
        }

    @app.post('/api/autonomous-memory/extract')
    def autonomous_memory_extract(payload: dict):
        """Manually queue extraction for a completed task.

        MEM-AUD-02: the manual path goes through the same durable job queue as
        the automatic one — same idempotency key, same retry/audit trail.
        """
        conversation_id = payload.get('conversation_id', '') or None
        task_id = payload.get('task_id', '') or None
        if not conversation_id or not task_id:
            from fastapi import HTTPException
            raise HTTPException(422, 'conversation_id and task_id are required')
        try:
            job = runtime.memory_jobs.enqueue('formation', conversation_id, task_id,
                                              key=f'formation:{task_id}')
            return {'job': job, 'memories_formed': 0}
        except Exception as exc:
            from fastapi import HTTPException
            raise HTTPException(500, str(exc))

    @app.get('/api/autonomous-memory/stats')
    def autonomous_memory_stats():
        """Aggregate stats on what's been formed."""
        with runtime.store.lock:
            db = runtime.store.connection
            ep_count = db.execute(
                "SELECT COUNT(*) FROM hl_episodic_memories WHERE status='active'"
            ).fetchone()[0]
            rel_count = db.execute(
                "SELECT COUNT(*) FROM hl_relational_memories WHERE status='active'"
            ).fetchone()[0]
            ep_by_kind = dict(db.execute(
                'SELECT kind, COUNT(*) FROM hl_episodic_memories WHERE status="active" GROUP BY kind'
            ).fetchall())
            rel_by_cat = dict(db.execute(
                'SELECT category, COUNT(*) FROM hl_relational_memories WHERE status="active" GROUP BY category'
            ).fetchall())
        return {
            'episodic': {'total': ep_count, 'by_kind': ep_by_kind},
            'relational': {'total': rel_count, 'by_category': rel_by_cat},
        }