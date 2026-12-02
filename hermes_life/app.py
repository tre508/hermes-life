import sqlite3
import asyncio
import os
import signal
import threading
import time
from pathlib import Path
from contextlib import asynccontextmanager
from .schema import migrate, recover_interrupted
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from typing import List
from .store import Store, now
from .hermes_adapter import HermesAdapter, PROFILES
from .world import sync_world
from .autonomy import Autonomy
from .discovery import Discovery
from .decision import DecisionEngine
from .curiosity_workflow import register_routes as register_curiosity_workflow_routes  # HL_FLOW_003
from .formulation import GoalFormulator
from .investigation import InvestigationPlanner
from .implementation import ImplementationEngine
from .implementation_review import ImplementationReview
from .implementation_revision import ImplementationRevision
from .verification import VerificationEngine  # HL-VERIFY-001
from .workflow_status import WorkflowStatus  # HL-UI-STATE-001
from .personality import Personality, PersonalityAdapter, add_identity_routes
from .conversation_memory import ConversationMemory
from .conversation_recall import Recall
from .vault_memory import VaultMemory  # PHASE49_VAULT_MEMORY
from .memory_service import MemoryService, add_memory_routes  # P4_OBSIDIAN_ADAPTER
from .extended_memory import EpisodicMemory, RelationalMemory, add_extended_memory_routes  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
from .autonomous_memory import AutonomousMemory, add_autonomous_memory_routes  # memory-and-identity.md §5.1 (formation)
from .consolidation import MemoryConsolidation, add_consolidation_routes  # memory-and-identity.md §5.2 (consolidation)
from .retrieval import RetrievalPipeline, add_retrieval_routes  # memory-and-identity.md §5.3 (retrieval)
from .memory_jobs import MemoryJobStore, MemoryJobWorker, add_memory_job_routes  # MEM-AUD-02
from .memory_controls import MemoryControls, add_memory_control_routes  # MEM-AUD-03
from .memory_evidence import MemoryEvidence, add_memory_evidence_routes  # MEM-AUD-05
from .retrieval_audit import RetrievalAudit, add_retrieval_audit_routes  # MEM-AUD-07
from .memory_backup import add_backup_routes  # MEM-AT-18: backup/restore
from .vault_writer import VaultWriter, add_vault_writer_routes  # MEM-AUD-06
from .knowledge_library import KnowledgeLibrary
from .search import add_search_routes  # HERMESHA §2/§3/§5 global search aggregate
from .project_workspaces import ProjectWorkspaces, add_project_routes, add_fs_routes, SELECTOR  # PHASE411_PROJECT_WORKSPACES
from .project_knowledge import ProjectKnowledge, add_knowledge_routes  # PHASE414_PROJECT_KNOWLEDGE
from .project_approvals import add_approval_routes  # PHASE412_APPROVALS
from .maintenance import MaintenanceService
from .study import StudyService, create_study_service
from .chat_models import ChatModels

#: convo-redesign.md §10 — for a follow-up in an existing conversation, continue
#: the previous Hermes CLI session (`hermes chat --resume <id>`) instead of
#: replaying the earlier turns as text. OFF by default: the resume path cannot be
#: exercised without a live work-machine session, so it is opted into per
#: deployment and verified against the real worker before it is relied on.
RESUME_SESSIONS = os.getenv('HERMES_LIFE_RESUME_SESSIONS', '').strip().lower() in ('1', 'true', 'yes', 'on')


class GoalInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    prompt: str = Field(min_length=1, max_length=20000)
    priority: int = Field(default=50, ge=0, le=100)

class AutonomyInput(BaseModel):
    enabled: bool

class TaskInput(BaseModel):
    prompt: str = Field(min_length=1, max_length=20000)
    conversation_id: str | None = None
    revision_of: int | None = None
    revision_text: str | None = None
    provider: str | None = None
    model: str | None = None
    #: Explicit session to continue (convo-redesign.md §10). Takes precedence
    #: over the conversation's most recent session; without it, resume is only
    #: attempted when HERMES_LIFE_RESUME_SESSIONS is enabled.
    resume_session_id: str | None = None

#: Environment allowlist for the /ws/terminal PTY shell (HA-002). The uvicorn
#: process carries keys.env secrets (API keys, gate hash) that must never be
#: inherited by a shell, authenticated or not: anything not on this list is
#: dropped from the child environment.
_TERMINAL_ENV_ALLOW = ('PATH', 'HOME', 'USER', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'TMPDIR')


def terminal_environ(base: dict | None = None) -> dict:
    src = dict(os.environ if base is None else base)
    env = {k: v for k, v in src.items() if k in _TERMINAL_ENV_ALLOW}
    env.setdefault('TERM', 'xterm-256color')
    env.setdefault('PATH', '/usr/local/bin:/usr/bin:/bin')
    return env


#: HA-028: how many concurrent PTY shells /ws/terminal serves at once. Each
#: session is a full forked shell; without a cap a client could fork the server
#: inside out.
TERMINAL_MAX_SESSIONS = 4


def reap_child(pid, grace=1.0):
    """HA-028: reap a forked PTY shell so a session leaves no zombie behind.

    The caller has already sent SIGTERM. Runs in a daemon thread: poll WNOHANG
    for `grace` seconds (a shell that exits on its own is collected at once),
    escalate to SIGKILL if it outlives the grace, then block on waitpid — the
    child is always reaped and no caller ever waits on it.
    """
    deadline = time.monotonic() + grace
    while True:
        try:
            if os.waitpid(pid, os.WNOHANG)[0] == pid:
                return
        except ChildProcessError:
            return  # already reaped elsewhere
        if time.monotonic() >= deadline:
            break
        time.sleep(0.05)
    try:
        os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, OSError):
        pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


class TerminalSessions:
    """HA-028: the cap on concurrent /ws/terminal shells.

    Excess connections are refused with the same close code (4403) as the
    disabled path, before anything is forked.
    """

    def __init__(self, limit=TERMINAL_MAX_SESSIONS):
        self.limit = limit
        self._lock = threading.Lock()
        self._open = 0

    def acquire(self):
        with self._lock:
            if self._open >= self.limit:
                return False
            self._open += 1
            return True

    def release(self):
        with self._lock:
            self._open = max(0, self._open - 1)


def parse_after(value) -> int:
    """HA-024: the ?after= watermark, parsed defensively.

    A client can put anything in the query string; the old int() raised
    ValueError straight out of the socket handler and killed the connection.
    Bad input gets 0 — the same watermark a missing ?after gets.
    """
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


class EventStream:
    """HA-024: one poller feeding every /ws/events connection.

    Each connection used to run its own 0.4s loop that called sync_world (a DB
    write with a commit) and a full event query per tick — N connections meant N
    writes and N queries per tick under the global store lock. One shared poller
    does a single batch fetch per tick and fans it out over per-socket
    watermarks. The wire contract is unchanged: one event record JSON per
    message, and ?after= still means "only events after this sequence".
    """

    def __init__(self, store, interval=0.4):
        self.store = store
        self.interval = interval
        self._guard = threading.Lock()
        self._sockets = {}  # websocket -> per-socket ?after= watermark
        self._pump = None

    def join(self, websocket, after):
        """Register a socket at its watermark, starting the poller on first join."""
        with self._guard:
            self._sockets[websocket] = after
            if self._pump is None or self._pump.done():
                self._pump = asyncio.create_task(self._run())

    def leave(self, websocket):
        with self._guard:
            self._sockets.pop(websocket, None)

    async def _run(self):
        try:
            while True:
                with self._guard:
                    if not self._sockets:
                        return
                    marks = dict(self._sockets)
                try:
                    batch = self.store.events(min(marks.values()))
                except Exception:
                    batch = []  # a transient read error must not kill every stream
                for websocket, mark in marks.items():
                    gone = False
                    for event in batch:
                        if event['sequence'] <= mark:
                            continue
                        try:
                            await websocket.send_json(event)
                        except Exception:
                            self.leave(websocket)  # a dead socket drops out here
                            gone = True
                            break
                        mark = event['sequence']
                    if not gone:
                        with self._guard:
                            if websocket in self._sockets:
                                self._sockets[websocket] = mark
                await asyncio.sleep(self.interval)
        finally:
            with self._guard:
                self._pump = None


class Runtime:
    def __init__(self, database, adapter=None):
        self.store = Store(database)
        self.chat_models = ChatModels(self.store)
        # ChatModels' table is NOT part of schema.migrate — it used to be created
        # only in the FastAPI lifespan, so every Runtime used outside the HTTP
        # app (tests, CLI, background workers) failed its first task with
        # "no such table: chat_task_models". The runtime owns its schema.
        self.chat_models.migrate()
        # MEM-AUD-06: ONE vault writer, created first so every component that
        # writes generated content shares it (memory service, episodic and
        # relational mirrors, consolidation).
        self.vault_writer = VaultWriter(self.store)
        self.episodic_memory = EpisodicMemory(self.store, writer=self.vault_writer)  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
        self.relational_memory = RelationalMemory(self.store, writer=self.vault_writer)  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
        self.conversations = ConversationMemory(self.store)
        self.recall = Recall(self.store)
        self.vault_memory = VaultMemory(self.store, self.recall, writer=self.vault_writer)
        # MEM-AUD-06: the service writes through the SAME vault writer.
        self.memory = MemoryService(self.store, writer=self.vault_writer)  # P4_OBSIDIAN_ADAPTER
        self.knowledge_library = KnowledgeLibrary(self.store)
        timeout = int(os.getenv('HERMES_LIFE_TIMEOUT', '1800'))

        # HL-AUTO-004: a scope is a capability, not a label. A call site holds the
        # chain matching the approval it acts on, so an approved read-only
        # investigation cannot reach the interactive toolset.
        self.delegates = {profile: (adapter if adapter is not None else HermesAdapter(
            timeout_seconds=timeout, profile=profile)) for profile in PROFILES}
        # Enhanced contextual retrieval pipeline (memory-and-identity.md §5.3 (retrieval))
        self.retrieval = RetrievalPipeline(
            store=self.store,
            recall=self.recall,
            episodic_memory=self.episodic_memory,
            relational_memory=self.relational_memory,
            vault_memory=self.vault_memory,
        )
        # Personality depends on episodic_memory, relational_memory, AND retrieval.
        # Constructed BEFORE the adapter chains below: PersonalityAdapter receives
        # it, so first use must never precede assignment (HA-003).
        self.personality = Personality(self.store, self.episodic_memory,
                                       self.relational_memory, self.retrieval)
        # HL-PERS-001 §5A/§5C/#11: the user-facing chain carries persona, learned profile, recalled
        # memory, lessons, reflections and library excerpts — all composed by PersonalityAdapter in the
        # one documented order (personality.compose_prompt). The library is a source inside that order,
        # not a wrapper around it.
        self.adapters = {profile: PersonalityAdapter(
            self.delegates[profile], self.personality, audience='chat',
            library=self.knowledge_library) for profile in PROFILES}
        self.adapter = self.adapters['interactive']
        # Persona-free, library-free chains for prompts whose answer is judged or parsed as data
        # (verification criteria and adjudication, memory extraction). Same tool scope, no injection.
        self.analysis_adapters = dict(self.delegates)
        self.analysis_adapter = self.analysis_adapters['read_only']
        self.vault_memory.adapter = self.analysis_adapter
        # Autonomous episodic/relational memory formation (memory-and-identity.md §5.1 (formation))
        self.autonomous_memory = AutonomousMemory(
            self.store, self.episodic_memory, self.relational_memory)
        self.autonomous_memory.adapter = self.analysis_adapter  # extraction answers in JSON, not in persona
        # Memory consolidation service (memory-and-identity.md §5.2 (consolidation))
        # MEM-AUD-06: consolidation writes projections through the same writer.
        self.consolidation = MemoryConsolidation(self.store, writer=self.vault_writer)
        # MEM-AUD-02: durable formation jobs. The worker is started in the
        # lifespan (see startup), not here, so nothing runs before migrations.
        self.memory_jobs = MemoryJobStore(self.store)
        # MEM-AUD-03: user-facing suppression/deletion controls over every
        # memory family (structured rows + vault notes).
        self.memory_controls = MemoryControls(
            self.store, episodic=self.episodic_memory,
            relational=self.relational_memory, notes=self.memory)
        # MEM-AUD-05: evidence classes, disputes, relations and source anchors.
        self.memory_evidence = MemoryEvidence(self.store)
        # MEM-AUD-07: request-level retrieval audit.
        self.retrieval_audit = RetrievalAudit(self.store)
        #: Task id → explicit CLI session to continue, set by POST /api/tasks
        #: (convo-redesign.md §10). Popped by run_task; never persisted, because
        #: the task row records the session the CLI reports on exit instead.
        self.resume_overrides = {}
        self.project_workspaces = ProjectWorkspaces(self)
        self.project_knowledge = ProjectKnowledge(self)
        self.maintenance = MaintenanceService(self)
        self.study = create_study_service(self.store, self)
        self.active = threading.Lock()

    def worker(self):
        """The coding worker behind the adapter chain (transport, target, agent binary)."""
        from .guest_env import GUEST_HOME, HERMES_BIN
        obj = self.adapter
        seen = []
        for _ in range(6):
            seen.append(obj)
            obj = getattr(obj, 'delegate', None)
            if obj is None:
                break
        transport = next((getattr(o, 'transport') for o in seen if getattr(o, 'transport', None)), 'local')
        host = next((getattr(o, 'host', None) for o in seen if getattr(o, 'host', None)), None)
        user = next((getattr(o, 'user', None) for o in seen if getattr(o, 'user', None)), None)
        port = next((getattr(o, 'port', None) for o in seen if getattr(o, 'port', None)), None)
        return {
            'transport': transport,
            'target': f'{user}@{host}:{port}' if transport == 'ssh' and host else 'local',
            'guest_home': GUEST_HOME,
            'agent': HERMES_BIN if transport == 'ssh' else getattr(self.adapter, 'executable', 'hermes'),
        }

    def task_scope(self, ident):
        """HL-AUTO-004: the approval that created a task decides its capability.

        Both approval paths (curiosity/discovery evidence and formulation) link the
        goal to an approved formulation, so a read-only investigation is identified
        from durable lineage rather than from prompt text. Manual chat and manual
        goals carry no such lineage and keep the interactive scope.
        """
        with self.store.lock:
            row = self.store.connection.execute(
                "SELECT 1 FROM goals g JOIN formulated_goals f ON f.goal_id=g.id "
                "WHERE g.task_id=? AND f.state='approved' LIMIT 1", (ident,)).fetchone()
        return 'read_only' if row else 'interactive'

    # ---- MEM-AUD-02: durable formation job handlers -------------------

    def _run_vault_extraction_job(self, job):
        """Vault extraction as a durable job. Vault extraction is already
        idempotent per task (hl_memory_extraction_runs is keyed by task_id)."""
        conversation_id = job.get('conversation_id')
        task_id = job.get('task_id')
        if not conversation_id or not task_id:
            return {'skipped': True, 'reason': 'missing conversation_id or task_id'}
        return {'stored': self.vault_memory.extract_completed(conversation_id, task_id)}

    def _run_formation_job(self, job):
        """Episodic + relational formation as a durable job."""
        conversation_id = job.get('conversation_id')
        task_id = job.get('task_id')
        if not conversation_id or not task_id:
            return {'skipped': True, 'reason': 'missing conversation_id or task_id'}
        # MEM-AUD-03: a queued job consults the exclusion policy before it
        # forms anything — a suppressed conversation/task must not produce new
        # memories.
        excluded = self.memory_controls.excluded_by_policy(
            'formation', conversation_id=conversation_id, task_id=task_id)
        if excluded:
            return {'skipped': True, 'reason': excluded}
        return {'memories_formed': self.autonomous_memory.extract_completed(conversation_id, task_id)}

    def run_task(self, ident):
        try:
            scope = self.task_scope(ident)
            adapter = self.adapters[scope]
            task = self.store.task(ident)
            prompt = task['prompt'] if task else ''
            self.store.update_task(ident, 'running')
            self.store.set_agent('executing',ident)
            self.store.emit('task.started', {'scope': scope}, ident)
            # The model the user CHOSE for this task. selected_for_task() ignores a
            # row that exists only because telemetry was observed, so an empty
            # provider/model is never passed to the adapter as a chosen model.
            choice = self.chat_models.selected_for_task(ident)
            def on_event(name, payload):
                # Recorded for EVERY chat, not only ones where a model was picked:
                # the runtime names the model it loaded (`hermes.system`) and reports
                # its counters (`hermes.result`), and this is what creates the usage
                # row for "Worker default" chats that have no model choice.
                # `hermes.session_usage` is the CLI's own authoritative record for
                # the session — the real model, the last request's prompt size and
                # the price it computed — and it wins where the pairs disagree.
                if name in ('hermes.result', 'hermes.system', 'hermes.session_usage'):
                    self.chat_models.observe(ident, payload)
                # The CLI names its session in its init event, before the first
                # token. Recording it here (not only when the turn ends) is what
                # lets the chat re-read this turn's transcript WHILE it runs: the
                # stream carries tool activity but no reasoning, so the stored
                # transcript is the only place the reasoning exists before the
                # turn completes. State is preserved — this only adds the id.
                if isinstance(payload, dict):
                    early_session = payload.get('session_id')
                    current = self.store.task(ident) or {}
                    if early_session and not current.get('session_id'):
                        self.store.update_task(ident, current.get('state') or 'running',
                                               session_id=str(early_session))
                self.store.emit(name, payload, ident)
            conversation_id = self.conversations.conversation_for_task(ident)
            # convo-redesign.md §10: continue the conversation's previous Hermes
            # CLI session when one is available. The session already carries the
            # earlier turns, so replaying them as text would duplicate them —
            # the text context is therefore skipped while resuming. Recall and
            # vault memory stay: they are Hermes Life knowledge, not session
            # history, so the session does not already hold them.
            resume = self.resume_overrides.pop(ident, None)
            if resume is None and RESUME_SESSIONS and conversation_id:
                resume = self.conversations.latest_session_id(conversation_id, exclude_task=ident)
            context = self.conversations.context(conversation_id, ident) if conversation_id and not resume else ''
            # Select a registered project from chat or goal prompts using @project slug.
            selected = SELECTOR.search(prompt)
            if selected:
                # A read-only scope must not be told it may modify the workspace.
                workspace = self.project_workspaces.context(
                    selected.group(1), read_only=(scope == 'read_only'))
                context = workspace + self.project_knowledge.context(selected.group(1), prompt) + context

            recall = self.recall.retrieve(prompt, conversation_id) if conversation_id else ''
            recall += self.vault_memory.retrieve_notes(prompt)
            # Only pass `resume` when there is something to resume. Adapters that
            # predate the kwarg (and every duck-typed adapter stub) accept the
            # documented signature only, so an unconditional `resume=None` turns
            # their tasks into TypeErrors — i.e. silent failures.
            run_kwargs = {'resume': resume} if resume else {}
            # MEM-AT-04: a provider change keeps the same approved identity
            # revision and the same eligible context (both are read from the
            # stores, not from the provider) — but the provider's LIMITS are
            # named and recorded instead of left for the user to discover.
            limitations = []
            if choice and scope == 'interactive':
                limitations = runtime.chat_models.compute_limitations(
                    choice['provider'], choice['model'],
                    context_window=choice.get('context_window'))
                run_kwargs['limitations'] = limitations
                result = adapter.run(recall + context + prompt, on_event, ident,
                                     provider=choice['provider'], model=choice['model'], **run_kwargs)
            else:
                result = adapter.run(recall + context + prompt, on_event, ident, **run_kwargs)
            if limitations:
                # The prompt size is only known once the run recorded it, so
                # the limit is recomputed against the ACTUAL context tokens.
                try:
                    actual = (self.store.task(ident) or {}).get('context_tokens')
                    limitations = runtime.chat_models.compute_limitations(
                        choice['provider'], choice['model'],
                        context_window=choice.get('context_window'),
                        context_tokens=actual)
                    runtime.chat_models.set_limitations(ident, limitations)
                except Exception:
                    pass
            cancelled = self._is_cancelled(ident)  # HA-022: a cancel settles the task first
            if not cancelled:
                self.store.update_task(ident, 'completed', **result)
                self.record_experience(ident, 'completed', prompt)
            if conversation_id:
                self.conversations.finish(conversation_id, ident, result)
                # MEM-AUD-02: formation is enqueued, not run inline. The two LLM
                # calls no longer delay task settlement, and the job row is the
                # durable, retryable record of the work (idempotency key per task).
                try:
                    self.memory_jobs.enqueue('vault', conversation_id, ident,
                                             key=f'vault:{ident}')
                    self.memory_jobs.enqueue('formation', conversation_id, ident,
                                             key=f'formation:{ident}')
                except Exception as exc:
                    self.store.emit("autonomous_memory.extraction_failed", {"error":str(exc)[:400]}, ident)
            if not cancelled:
                self.store.emit('task.completed', {'session_id':result.get('session_id')},ident)
        except Exception as exc:
            cancelled = self._is_cancelled(ident)  # HA-022: a killed task stays cancelled
            if not cancelled:
                self.store.update_task(ident, 'failed', error=str(exc))
                self.record_experience(ident, 'failed', str(exc))
            conversation_id = self.conversations.conversation_for_task(ident)
            if conversation_id: self.conversations.finish(conversation_id, ident, {'error':str(exc)})
            if not cancelled:
                self.store.emit('task.failed', {'error':str(exc)},ident)
        finally:
            self.store.set_agent('idle')
            self.active.release()

    def _is_cancelled(self, ident):
        """HA-022: did cancel_task settle this task while it was still running?

        adapter.cancel kills the worker, but this run's own completion/failure
        bookkeeping still unwinds afterwards — left unchecked it would flip a
        task the API already reported as 'cancelled' to completed/failed.
        """
        return (self.store.task(ident) or {}).get('state') == 'cancelled'

    def record_experience(self, task_id, state, note=''):
        """One experience per terminal task outcome (HL-PERS-001 §2 layer 2 / §3 Experience collection).

        Deliberately separate from the internal reflective-run store: only a completed/failed/cancelled
        task counts, and it counts exactly once (keyed by task_id). Bookkeeping must never change the
        task's own terminal state, so a failure here is reported as an event and swallowed.
        """
        try:
            with self.store.lock:
                row = self.store.connection.execute(
                    'SELECT id FROM goals WHERE task_id=?', (task_id,)).fetchone()
            self.personality.record_experience(task_id, state, note, row['id'] if row else None)
        except Exception as exc:
            self.store.emit('experience.record_failed',
                            {'task_id': task_id, 'error': type(exc).__name__}, task_id)


def _recover_lifecycle_handoffs(autonomy, planner):
    """Restart recovery: replan approved investigations whose plan was never recorded.

    Runs once per backend start, only while autonomy is enabled, and is fully
    idempotent (plan() skips formulations that already have a plan).
    """
    try:
        if not autonomy.settings().get('enabled'):
            return
        planner.recover_pending()
    except Exception:
        pass  # recovery is best-effort and must never block or crash startup


def create_app(database=None, adapter=None):
    path = database or os.getenv('HERMES_LIFE_DB', str(Path.home() / '.local/share/hermes-life/life.db'))
    runtime = Runtime(path,adapter)
    autonomy = Autonomy(runtime)
    discovery = Discovery(runtime, autonomy)
    decision = DecisionEngine(runtime, autonomy, discovery)
    formulation = GoalFormulator(runtime, autonomy, discovery)
    planner = InvestigationPlanner(runtime, autonomy, formulation)
    implementer = ImplementationEngine(runtime, planner)
    reviewer = ImplementationReview(runtime, implementer)
    revisions = ImplementationRevision(runtime, implementer, reviewer)
    verifier = VerificationEngine(runtime, implementer, reviewer)  # HL-VERIFY-001
    workflow = WorkflowStatus(runtime)  # HL-UI-STATE-001: one read-only status authority
    # HL-AUTO-001 Phase 1: one policy engine + shared registries. Not a second scheduler —
    # selection still happens in Autonomy.tick; this governs authorization and evidence records.
    from .autonomy_policy import AutonomyPolicy, PolicyDenied
    from .opportunities import OpportunityRegistry
    from .initiative import InitiativeEngine
    from .bootstrap import ProjectBootstrapper, BootstrapError
    autonomy_policy = AutonomyPolicy(runtime.store)
    opportunities = OpportunityRegistry(runtime.store, autonomy_policy)
    initiative = InitiativeEngine(runtime.store, autonomy_policy, opportunities)
    bootstrapper = ProjectBootstrapper(runtime.store, autonomy_policy,
                                       workspaces=runtime.project_workspaces)
    from .portfolio import PortfolioEngine, DEFAULT_ESTIMATE_SECONDS
    portfolio = PortfolioEngine(runtime.store, autonomy_policy, bootstrapper)
    # Independent verification is wired into the three places that can change a candidate,
    # and can request a targeted revision through the existing FLOW-006 engine.
    planner.verifier = verifier
    implementer.verifier = verifier
    reviewer.verifier = verifier
    verifier.revisions = revisions
    autonomy.planner = planner  # lifecycle handoff at goal completion needs the planner
    autonomy.study = runtime.study  # HL-STUDY-004: scheduler hook for study units
    from .experience import ExperienceEngine
    experience = ExperienceEngine(runtime.store, opportunities)
    portfolio.experience = experience
    portfolio.autonomy = autonomy  # Phase 4: selection + completion hooks on the ONE scheduler
    autonomy.portfolio = portfolio
    @asynccontextmanager
    async def lifespan(app):
        with runtime.store.lock:
            migrate(runtime.store.connection)
            runtime.knowledge_library.migrate()
            recover_interrupted(runtime.store.connection)
        runtime.chat_models.migrate()
        # HA-024: world state is synced here at startup and on demand by
        # GET /api/world/state — never per /ws/events connection.
        sync_world(runtime.store)
        portfolio.reconcile()  # Phase 4: resolve leased milestones against real goal state
        autonomy.start()
        revisions.start()
        decision.start()
        runtime.consolidation.start()  # memory-and-identity.md §5.2 (consolidation)
        # MEM-AUD-02: recover jobs stranded 'running' by a crash, then run the
        # formation worker. Formation is durable and asynchronous from here on.
        runtime.memory_jobs.recover_running()
        runtime.memory_worker = MemoryJobWorker(
            runtime.store, runtime.memory_jobs, {
                'vault': runtime._run_vault_extraction_job,
                'formation': runtime._run_formation_job,
            })
        runtime.memory_worker.start()
        # HL-LIB-001 §4.4: backfill missing/stale chunk embeddings in a daemon thread
        # so startup never waits on the model; search stays functional meanwhile.
        def _backfill_library_embeddings():
            try:
                runtime.knowledge_library.backfill()
            except Exception:
                pass  # degraded mode: keyword-only search remains fully functional
        threading.Thread(target=_backfill_library_embeddings, daemon=True,
                         name='library-backfill').start()
        # Recover interrupted implementation runs (mark as interrupted, emit events)
        implementer.recover_interrupted()
        # Best-effort restart recovery for a handoff lost between goal completion and
        # plan creation. Gated on autonomy being enabled so planned/disabled installs
        # and the manual API flows are unaffected; plan() itself is idempotent.
        threading.Thread(target=_recover_lifecycle_handoffs, args=(autonomy, planner), daemon=True).start()
        try:
            yield
        finally:
            decision.stop()
            if getattr(runtime, 'memory_worker', None) is not None:
                runtime.memory_worker.stop()  # MEM-AUD-02
            runtime.consolidation.stop()  # memory-and-identity.md §5.2 (consolidation)
            revisions.stop()
            autonomy.stop()

    app = FastAPI(title='Hermes Life', version='0.3.8', lifespan=lifespan)
    # HL-AUTH-001: password-protected entrance for the public dev deployment.
    # Inert unless HERMES_LIFE_GATE_PASSWORD_HASH is configured — local dev and
    # tests are unaffected when the gate is off.
    from .entrance_gate import (GateConfig, add_gate_middleware, add_gate_routes,
                                add_passkey_routes)
    gate = GateConfig()
    app.state.gate = gate
    add_gate_routes(app, gate)
    add_passkey_routes(app, gate)
    add_gate_middleware(app, gate)  # added last so it is the outermost boundary
    app.state.runtime = runtime
    add_project_routes(app, runtime, runtime.project_workspaces)
    # §5: the hosted-filesystem browser — attachment without project registration.
    add_fs_routes(app, runtime, runtime.project_workspaces)
    add_knowledge_routes(app, runtime.project_knowledge)
    add_memory_routes(app, runtime)  # P4_OBSIDIAN_ADAPTER
    add_extended_memory_routes(app, runtime)  # memory-and-identity.md §6 (relational/episodic behaviour), §5.1 (formation)
    add_autonomous_memory_routes(app, runtime)  # memory-and-identity.md §5.1 (formation)
    add_identity_routes(app, runtime)  # MEM-AUD-01: versioned approved identity
    add_memory_job_routes(app, runtime)  # MEM-AUD-02: durable formation jobs
    add_memory_control_routes(app, runtime)  # MEM-AUD-03: suppression/deletion controls
    add_memory_evidence_routes(app, runtime)  # MEM-AUD-05: evidence/dispute/relations
    add_retrieval_audit_routes(app, runtime)  # MEM-AUD-07: retrieval audit
    add_backup_routes(app, runtime)  # MEM-AT-18: backup/restore
    add_vault_writer_routes(app, runtime)  # MEM-AUD-06: projection + edit audit
    add_consolidation_routes(app, runtime)  # memory-and-identity.md §5.2 (consolidation)
    add_retrieval_routes(app, runtime)  # memory-and-identity.md §5.3 (retrieval)
    add_search_routes(app, runtime)  # HERMESHA §2/§3/§5: one global search aggregate
    add_approval_routes(app, runtime.project_workspaces)
    app.state.autonomy = autonomy
    app.state.autonomy_policy = autonomy_policy
    app.state.opportunities = opportunities
    app.state.initiative = initiative
    app.state.bootstrapper = bootstrapper
    app.state.experience = experience
    app.state.discovery = discovery
    app.state.decision = decision
    app.state.formulation = formulation
    app.state.investigation_planner = planner
    app.state.implementer = implementer
    app.state.verifier = verifier
    app.state.workflow = workflow

    @app.get('/api/personality')
    def get_personality():
        return runtime.personality.get()

    @app.get('/api/reflections')
    def reflections():
        return {'stats':runtime.personality.reflection.stats(),
                'recent':[dict(r) for r in runtime.personality.reflection.recent(10)]}

    @app.get('/api/library/sources')
    def library_sources():
        return {'sources': runtime.knowledge_library.sources()}

    @app.post('/api/library/sources')
    def library_register(payload: dict):
        try:
            return runtime.knowledge_library.register(payload.get('url'), payload.get('title'),
                payload.get('kind','pdf'), payload.get('revision',''), payload.get('sha256',''))
        except (ValueError,TypeError) as exc:
            raise HTTPException(422, str(exc))

    @app.post('/api/library/sources/{source_id}/pages')
    def library_pages(source_id: int, payload: dict):
        try:
            return runtime.knowledge_library.add_pages(source_id, payload.get('pages'))
        except (ValueError,TypeError) as exc:
            raise HTTPException(422, str(exc))

    @app.get('/api/library/search')
    def library_search(q: str, limit: int=5):
        return {'matches':runtime.knowledge_library.search(q,limit)}

    @app.get('/api/technical-lessons')
    def technical_lessons(limit: int = 30):
        records = runtime.personality.technical_memory.list(limit)
        return {'total_returned': len(records), 'lessons': records}

    @app.get('/api/technical-lessons/{lesson_id}/challenges')
    def technical_lesson_challenges(lesson_id: int):
        return runtime.personality.technical_memory.challenge_history(lesson_id)

    @app.post('/api/technical-lessons/{lesson_id}/resolve')
    def resolve_technical_lesson(lesson_id: int, payload: dict):
        try:
            return runtime.personality.technical_memory.resolve(
                lesson_id, payload.get('verdict'), payload.get('rationale'),
                payload.get('verification_run_id'), payload.get('verification_excerpt'))
        except (ValueError, TypeError, sqlite3.IntegrityError) as exc:
            raise HTTPException(409, str(exc))

    @app.get('/api/personality/experiences')
    def personality_experiences():
        # Terminal task outcomes (HL-PERS-001 §3 Experience), not internal reflective runs.
        return [dict(row) for row in runtime.personality.experiences(10)]

    @app.get("/api/autonomy")
    def autonomy_state():
        return autonomy.settings()

    @app.put("/api/autonomy")
    def autonomy_control(payload: AutonomyInput):
        return autonomy.enable(payload.enabled)

    # -- HL-AUTO-001 Phase 1: policy, opportunities, proposals, decisions, budgets ----
    class AutonomyConfigInput(BaseModel):
        mode: str | None = None
        allowlist: list[str] | None = None

    @app.get('/api/autonomy/config')
    def autonomy_config():
        config = autonomy_policy.settings()
        config['budgets'] = [autonomy_policy.budget(r) for r in
                             ('time_seconds', 'tokens', 'storage_bytes', 'concurrency')]
        config['budgets'] = [b for b in config['budgets'] if b]
        return config

    @app.patch('/api/autonomy/config')
    def patch_autonomy_config(payload: AutonomyConfigInput):
        try:
            return autonomy_policy.configure(payload.mode, payload.allowlist)
        except ValueError as exc:
            raise HTTPException(422, str(exc))

    @app.get('/api/opportunities')
    def list_opportunities(status: str | None = None, limit: int = 100):
        return {'opportunities': opportunities.list(status, limit)}

    @app.post('/api/opportunities', status_code=201)
    def create_opportunity(payload: dict):
        try:
            row = opportunities.ingest(
                payload.get('source_type', ''), payload.get('title', ''),
                payload.get('problem', ''), evidence_refs=payload.get('evidence_refs'),
                benefit_hypothesis=payload.get('benefit_hypothesis'),
                confidence=payload.get('confidence', 0.5),
                dedupe_key=payload.get('dedupe_key'), project_id=payload.get('project_id'))
        except (TypeError, ValueError) as exc:
            raise HTTPException(422, str(exc))
        return ({'duplicate': True, 'opportunity': row} if row.get('duplicate')
                else {'duplicate': False, 'opportunity': row})

    @app.post('/api/opportunities/{ident}/propose')
    def propose_opportunity(ident: str, payload: dict):
        try:
            proposal = opportunities.propose(
                ident, payload.get('title', ''), payload.get('specification', ''),
                feasibility=payload.get('feasibility'),
                estimated_cost=payload.get('estimated_cost'),
                acceptance_criteria=payload.get('acceptance_criteria'))
        except PolicyDenied as exc:
            raise HTTPException(403, exc.decision['reason'])
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        if proposal is None:
            raise HTTPException(404, 'Opportunity not found')
        return proposal

    @app.post('/api/opportunities/{ident}/dismiss')
    def dismiss_opportunity(ident: str, payload: dict):
        try:
            row = opportunities.dismiss(ident, payload.get('reason', ''))
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        if row is None:
            raise HTTPException(404, 'Opportunity not found')
        return row

    @app.get('/api/proposals')
    def list_proposals(opportunity_id: str | None = None, limit: int = 100):
        return {'proposals': opportunities.proposals(opportunity_id, limit)}

    class ProposalDecisionInput(BaseModel):
        approve: bool
        actor: str | None = None
        rationale: str

    @app.post('/api/proposals/{proposal_id}/decision')
    def decide_proposal(proposal_id: str, payload: ProposalDecisionInput):
        try:
            row = opportunities.decide_proposal(proposal_id, payload.approve,
                                                payload.actor or 'user', payload.rationale)
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        if row is None:
            raise HTTPException(404, 'Proposal not found')
        return row

    @app.get('/api/autonomy/decisions')
    def autonomy_decisions(limit: int = 100):
        return {'decisions': opportunities.decisions(limit)}

    @app.get('/api/approvals')
    def autonomy_approvals(decision: str | None = None, limit: int = 100):
        return {'grants': autonomy_policy.grants(decision, limit)}

    class GrantInput(BaseModel):
        action: str
        project_id: str | None = None
        scope: dict | None = None
        actor: str | None = None
        rationale: str | None = None
        expires_at: str | None = None

    @app.post('/api/approvals', status_code=201)
    def create_grant(payload: GrantInput):
        try:
            return autonomy_policy.grant(payload.action, payload.project_id, payload.scope,
                                         payload.actor or 'user', payload.rationale,
                                         payload.expires_at)
        except ValueError as exc:
            raise HTTPException(422, str(exc))

    @app.post('/api/approvals/{grant_id}/revoke')
    def revoke_grant(grant_id: str, payload: dict):
        try:
            row = autonomy_policy.revoke(grant_id, payload.get('actor', 'user'),
                                         payload.get('rationale'))
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        if row is None:
            raise HTTPException(409, 'Grant is not active')
        return row

    class BudgetInput(BaseModel):
        resource: str
        limit_amount: float
        project_id: str | None = None
        window_days: int = 30

    @app.put('/api/autonomy/budgets')
    def set_budget(payload: BudgetInput):
        try:
            return autonomy_policy.set_budget(payload.resource, payload.limit_amount,
                                              payload.project_id, payload.window_days)
        except ValueError as exc:
            raise HTTPException(422, str(exc))

    # -- HL-AUTO-001 Phase 2: initiative ingestion, learning, ranking -----------------
    @app.post('/api/opportunities/scan')
    def scan_opportunities():
        return initiative.detect()

    @app.get('/api/opportunities/ranked')
    def ranked_opportunities(limit: int = 20):
        return {'opportunities': initiative.ranked(limit)}

    @app.get('/api/learning/objectives')
    def learning_objectives(status: str | None = None, limit: int = 100):
        return {'objectives': initiative.objectives(status, limit)}

    @app.post('/api/learning/objectives', status_code=201)
    def create_learning_objective(payload: dict):
        try:
            return initiative.create_objective(
                payload.get('skill', ''), payload.get('gap_source', ''),
                evidence_refs=payload.get('evidence_refs'),
                study_resource=payload.get('study_resource'),
                dedupe_key=payload.get('dedupe_key'))
        except ValueError as exc:
            raise HTTPException(422, str(exc))

    @app.post('/api/learning/objectives/{ident}/exercise', status_code=201)
    def record_exercise(ident: str, payload: dict):
        try:
            row = initiative.record_exercise(
                ident, payload.get('task_id', ''), payload.get('result', ''),
                evidence=payload.get('evidence'), exercise_ref=payload.get('exercise_ref'))
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        if row is None:
            raise HTTPException(404, 'Objective not found')
        return row

    @app.get('/api/skills')
    def verified_skills():
        return {'skills': initiative.skills()}

    # -- HL-AUTO-001 Phase 3: proposal -> project bootstrap ---------------------------
    class BootstrapInput(BaseModel):
        project_name: str
        remote_path: str

    @app.post('/api/proposals/{proposal_id}/bootstrap', status_code=201)
    def bootstrap_proposal(proposal_id: str, payload: BootstrapInput):
        try:
            record = bootstrapper.bootstrap(proposal_id, payload.project_name, payload.remote_path)
        except PolicyDenied as exc:
            raise HTTPException(403, exc.decision['reason'])
        except BootstrapError as exc:
            raise HTTPException(409, str(exc))
        if record is None:
            raise HTTPException(404, 'Proposal not found')
        return record

    @app.get('/api/bootstraps')
    def list_bootstraps(limit: int = 100):
        return {'bootstraps': bootstrapper.list_bootstraps(limit)}

    @app.get('/api/autonomy/projects')
    def autonomy_projects(origin: str | None = None):
        return {'projects': bootstrapper.projects(origin)}

    # -- HL-AUTO-001 Phase 4: portfolio orchestration ---------------------------------
    class MilestoneInput(BaseModel):
        title: str
        prompt: str
        order_index: int = 0
        dependency_ids: list[str] | None = None
        acceptance_criteria: str | None = None
        estimated_seconds: float | None = None

    @app.post('/api/autonomy/projects/{name}/milestones', status_code=201)
    def add_milestone(name: str, payload: MilestoneInput):
        try:
            return portfolio.add_milestone(
                name, payload.title, payload.prompt, payload.order_index,
                payload.dependency_ids, payload.acceptance_criteria,
                payload.estimated_seconds if payload.estimated_seconds is not None
                else DEFAULT_ESTIMATE_SECONDS)
        except ValueError as exc:
            raise HTTPException(409, str(exc))

    @app.get('/api/autonomy/projects/{name}/milestones')
    def list_milestones(name: str):
        if bootstrapper.project(name) is None:
            raise HTTPException(404, f'Unknown project: {name}')
        return {'milestones': portfolio.milestones(name)}

    @app.post('/api/autonomy/projects/{name}/pause')
    def pause_project(name: str):
        try:
            return portfolio.pause(name)
        except ValueError as exc:
            raise HTTPException(404, str(exc))

    @app.post('/api/autonomy/projects/{name}/resume')
    def resume_project(name: str):
        try:
            return portfolio.resume(name)
        except ValueError as exc:
            raise HTTPException(404, str(exc))

    @app.post('/api/autonomy/projects/{name}/cancel')
    def cancel_project(name: str):
        try:
            return portfolio.cancel(name)
        except ValueError as exc:
            raise HTTPException(404, str(exc))

    # -- HL-AUTO-001 Phase 5: experience records and bounded retries ------------------
    @app.get('/api/autonomy/experiences')
    def list_experiences(project: str | None = None, limit: int = 100):
        return {'experiences': experience.list(project, limit)}

    @app.post('/api/autonomy/milestones/{ident}/retry')
    def retry_milestone(ident: str):
        try:
            milestone = portfolio.retry_milestone(ident)
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        if milestone is None:
            raise HTTPException(404, 'Milestone not found')
        return milestone

    @app.get('/api/discoveries')
    def list_discoveries():
        # HL-UI-STATE-001: the displayed status comes from the chain, not from `state`.
        return workflow.annotate('discoveries', discovery.list())

    @app.post('/api/discoveries/scan')
    def scan_discoveries():
        try: return discovery.scan()
        except (ValueError,RuntimeError) as exc: raise HTTPException(409,str(exc))

    @app.post('/api/discoveries/{ident}/{action}')
    def decide_discovery(ident: str, action: str):
        try: item = discovery.transition(ident,action)
        except ValueError as exc: raise HTTPException(409,str(exc))
        if item is None: raise HTTPException(404,'Discovery not found')
        return item

    class DecisionInput(BaseModel):
        enabled: bool
        scan_interval_seconds: int = Field(default=3600, ge=60, le=86400)

    @app.get('/api/decisions')
    def decision_status():
        return decision.settings()

    @app.put('/api/decisions')
    def decision_control(payload: DecisionInput):
        return decision.configure(payload.enabled,payload.scan_interval_seconds)

    @app.post('/api/decisions/scan')
    def decision_scan():
        try: return decision.tick(force=True)
        except (ValueError,RuntimeError) as exc: raise HTTPException(409,str(exc))

    @app.get('/api/curiosity')
    def curiosity_queue():
        return workflow.annotate('curiosity', decision.curiosity())

    register_curiosity_workflow_routes(app, runtime, discovery, workflow)  # HL_FLOW_003 + HL-UI-STATE-001

    @app.post('/api/curiosity/{ident}/{state}')
    def curiosity_change(ident: str,state: str):
        try: result=decision.set_curiosity_state(ident,state)
        except ValueError as exc: raise HTTPException(400,str(exc))
        if result is None: raise HTTPException(404,'Question not found')
        return result

    @app.get('/api/formulations')
    def list_formulations():
        return formulation.list()

    @app.post('/api/formulations/from-discovery/{discovery_id}', status_code=201)
    def generate_formulation(discovery_id: str):
        try: return formulation.formulate(discovery_id)
        except KeyError as exc: raise HTTPException(404,str(exc))
        except (ValueError,RuntimeError) as exc: raise HTTPException(409,str(exc))
        except Exception as exc: raise HTTPException(422,'Invalid Hermes proposal: '+str(exc)[:240])

    @app.post('/api/formulations/{ident}/{action}')
    def decide_formulation(ident: str, action: str):
        try: item=formulation.transition(ident,action)
        except ValueError as exc: raise HTTPException(409,str(exc))
        if item is None: raise HTTPException(404,'Proposal not found')
        return item

    @app.get('/api/investigation-plans')
    def investigation_plans():
        return workflow.annotate('plans', planner.list())

    @app.post('/api/investigation-plans/{plan_id}/approve')
    def approve_investigation_plan(plan_id: str):
        try: item = planner.approve(plan_id)
        except ValueError as exc: raise HTTPException(409,str(exc))
        if item is None: raise HTTPException(404,'Plan not found')
        return item

    @app.post('/api/investigation-plans/from-formulation/{formulation_id}', status_code=201)
    def create_investigation_plan(formulation_id: str):
        try: return planner.plan(formulation_id)
        except KeyError as exc: raise HTTPException(404,str(exc))
        except (ValueError,RuntimeError) as exc: raise HTTPException(409,str(exc))
        except Exception as exc: raise HTTPException(422,'Invalid plan: '+str(exc)[:240])

    class VerificationSettingsInput(BaseModel):
        auto_revision: bool

    class ImplementationInput(BaseModel):
        # HL-FLOW-005: optional. When omitted the engine derives the project from the
        # plan's lineage (plan -> formulation -> discovery.project).
        project: str | None = Field(default=None, max_length=80)

    @app.get('/api/implementations')
    def implementations():
        return workflow.annotate('runs', implementer.list())

    @app.post('/api/implementations/{ident}/reevaluate')
    def reevaluate_implementation(ident: str):
        try:
            return implementer.reevaluate(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        except RuntimeError as exc:
            raise HTTPException(503, str(exc))

    @app.get('/api/implementations/{ident}/evaluations')
    def implementation_evaluations(ident: str):
        try:
            return implementer.evaluations(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))

    class ImplementationReviewInput(BaseModel):
        decision: str
        snapshot_sha256: str
        criteria: list[bool]
        feedback: str = ''

    @app.get('/api/implementations/{ident}/revisions')
    def get_implementation_revisions(ident: str):
        try:
            return revisions.list(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))

    @app.post('/api/implementations/{ident}/revisions/retry')
    def retry_implementation_revision(ident: str):
        try:
            return revisions.queue(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except ValueError as exc:
            raise HTTPException(409, str(exc))

    @app.get('/api/implementations/{ident}/environment')
    def implementation_environment(ident: str):
        """FLOW-007A: recorded platform-owned test environment for a run."""
        try:
            return implementer.environment(ident) or {}
        except KeyError as exc:
            raise HTTPException(404, str(exc))

    @app.get('/api/implementations/{ident}/review-state')
    def implementation_review_state(ident: str):
        if implementer.get(ident) is None:
            raise HTTPException(404, 'Implementation not found')
        return reviewer.get_decision(ident)

    @app.get('/api/implementations/{ident}/review')
    def get_implementation_review(ident: str):
        try:
            return reviewer.view(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(409, str(exc))

    @app.post('/api/implementations/{ident}/review')
    def decide_implementation_review(ident: str, payload: ImplementationReviewInput):
        try:
            result = reviewer.decide(ident, payload.decision, payload.snapshot_sha256,
                                     payload.criteria, payload.feedback)
            if payload.decision == 'revision_requested':
                try:
                    attempt = revisions.queue(ident)
                    result['revision'] = {'attempt_id': attempt['id'], 'state': attempt['state']}
                    result['next_action'] = 'Revision queued automatically in isolated work-machine staging workspace'
                except (ValueError, KeyError) as exc:
                    # The review is already durable; startup recovery can enqueue it.
                    result['revision_queue_error'] = str(exc)
            return result
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        except RuntimeError as exc:
            raise HTTPException(503, str(exc))

    class ApplyInput(BaseModel):
        confirmation: str = Field(min_length=1, max_length=200)

    @app.get('/api/implementations/{ident}/apply-preview')
    def implementation_apply_preview(ident: str):
        """Preview the diff that would be applied to the host, without applying it."""
        try:
            return implementer.apply_preview(ident)
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        except RuntimeError as exc:
            raise HTTPException(503, str(exc))

    @app.post('/api/implementations/{ident}/apply')
    def implementation_apply(ident: str, payload: ApplyInput):
        """Apply an accepted candidate to the registered host repository.

        Requires an accepted review, matching snapshot SHA-256, host at base commit
        with clean tree, and exact confirmation phrase.
        """
        try:
            return implementer.apply_to_host(ident, payload.confirmation)
        except KeyError as exc:
            raise HTTPException(404, str(exc))
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        except RuntimeError as exc:
            raise HTTPException(503, str(exc))

    @app.get('/api/implementations/{ident}')
    def implementation(ident: str):
        value=implementer.get(ident)
        if not value: raise HTTPException(404,'Implementation not found')
        return value

    @app.post('/api/implementations/from-plan/{plan_id}', status_code=201)
    def start_implementation(plan_id: str, payload: ImplementationInput):
        try: return implementer.start(plan_id,payload.project)
        except KeyError as exc: raise HTTPException(404,str(exc))
        except (ValueError,RuntimeError) as exc: raise HTTPException(409,str(exc))

    # ---------------------------------------------------------------- HL-VERIFY-001
    @app.get('/api/investigation-plans/{plan_id}/criteria')
    def plan_criteria(plan_id: str):
        """Compiled checks for each acceptance criterion (what will be verified)."""
        if not planner.get(plan_id):
            raise HTTPException(404, 'Plan not found')
        return verifier.criteria(plan_id)

    @app.post('/api/investigation-plans/{plan_id}/compile-criteria', status_code=201)
    def compile_plan_criteria(plan_id: str):
        try: return verifier.compile_criteria(plan_id)
        except KeyError as exc: raise HTTPException(404, str(exc))
        except (ValueError, RuntimeError) as exc: raise HTTPException(409, str(exc))

    @app.get('/api/verification/settings')
    def verification_settings():
        return verifier.settings()

    @app.put('/api/verification/settings')
    def set_verification_settings(payload: VerificationSettingsInput):
        return verifier.set_auto_revision(payload.auto_revision)

    @app.get('/api/implementations/{ident}/verification')
    def implementation_verification(ident: str):
        """Latest verification report with per-criterion verdicts and raw evidence."""
        try: return verifier.report(ident) or {}
        except KeyError as exc: raise HTTPException(404, str(exc))

    @app.post('/api/implementations/{ident}/verify', status_code=201)
    def verify_implementation(ident: str):
        """Re-verify an existing candidate. Never invokes the coding agent."""
        try: return verifier.run(ident, trigger='manual')
        except KeyError as exc: raise HTTPException(404, str(exc))
        except (ValueError, RuntimeError) as exc: raise HTTPException(409, str(exc))

    @app.get("/api/goals")
    def list_goals():
        return workflow.annotate('goals', autonomy.list())

    @app.get('/api/workflow/status')
    def workflow_status():
        """One snapshot every tab can agree on (HL-UI-STATE-001 criterion 8)."""
        return workflow.snapshot()

    @app.post("/api/goals", status_code=201)
    def add_goal(payload:GoalInput):
        return autonomy.add(payload.title,payload.prompt,payload.priority)

    @app.post("/api/goals/{goal_id}/cancel")
    def cancel_goal(goal_id:str):
        try: value=autonomy.cancel(goal_id)
        except ValueError as exc: raise HTTPException(409,str(exc))
        if not value:raise HTTPException(404,"Goal not found")
        return value

    @app.post("/api/goals/{goal_id}/retry")
    def retry_goal(goal_id:str):
        try: value=autonomy.retry(goal_id)
        except ValueError as exc: raise HTTPException(409,str(exc))
        if not value:raise HTTPException(404,"Goal not found")
        return value

    @app.get('/health')
    def health():
        """Liveness only — gate-exempt by design (entrance_gate.py exempts this path).

        HA-019: worker topology used to live here and leaked through the gate;
        it is now the gated /api/health/detail. The service manager
        (hermes-life.sh) only checks this endpoint's HTTP code.
        """
        return {'status':'ok'}

    @app.get('/api/health/detail')
    def health_detail():
        """Readiness plus the coding worker this backend is actually driving.

        HL-WORKER: after the VM -> Lenovo migration an operator must be able to see *which* machine
        autonomous coding runs on, without reading the environment.
        HA-019: gated like every /api/* route — this is operator information, not liveness.
        """
        worker = runtime.worker()
        return {'status':'ok','hermes_available':runtime.adapter.available(),'worker':worker}

    @app.get('/api/world/state')
    def world_state():
        return sync_world(runtime.store)

    @app.get('/api/agent/state')
    def state():
        return runtime.store.agent()

    @app.get('/api/conversations')
    def conversations():
        return {'conversations':runtime.conversations.list()}

    @app.get('/api/conversations/{conversation_id}')
    def conversation(conversation_id: str):
        return {'conversation_id':conversation_id,'turns':runtime.conversations.turns(conversation_id)}

    @app.delete('/api/conversations/{conversation_id}')
    def delete_conversation(conversation_id: str):
        """Delete one conversation from the host's own store.

        Irreversible by design: the chat list is the user's own surface, and a
        delete that leaves a restorable copy somewhere would be a lie about what
        happened. Tasks are untouched (see ConversationMemory.delete). 404 when
        the id is unknown, so the client can tell "gone" from "never existed"
        and stop showing a row that is already removed.
        """
        if not runtime.conversations.delete(conversation_id):
            raise HTTPException(404, 'Conversation not found')
        return {'deleted': conversation_id}

    @app.get('/api/conversations/{conversation_id}/revisions')
    def conversation_revisions(conversation_id: str):
        return {'revisions':runtime.recall.revisions(conversation_id)}

    @app.get('/api/memory-reviews')
    def memory_reviews():
        with runtime.store.lock:
            rows=runtime.store.connection.execute('SELECT * FROM hl_memory_reviews ORDER BY id DESC LIMIT 100').fetchall()
        return {'reviews':[dict(r) for r in rows]}

    @app.post('/api/memory-reviews/{review_id}/resolve')
    def resolve_memory_review(review_id: int, payload: dict):
        """Resolve a pending memory review.

        - accept: the candidate replaces the conflicting memory (or becomes a new one)
        - reject: the candidate is discarded
        - merge: the candidate adds nothing the active memory does not already state, so the memory
          is kept unchanged and the candidate is retired — HL-PERS-001 §3 Consolidation. Because a
          merge silently drops a candidate, it is the one decision that must be justified.
        """
        decision=payload.get('decision')
        if decision not in ('accept','reject','merge'):
            raise HTTPException(422,'decision must be accept, reject or merge')
        actor=(payload.get('actor') or 'user')
        rationale=(payload.get('rationale') or '').strip()
        with runtime.store.lock:
            db=runtime.store.connection
            review=db.execute('SELECT * FROM hl_memory_reviews WHERE id=?',(review_id,)).fetchone()
            if review is None:raise HTTPException(404,'Review not found')
            if review['status']!='pending':raise HTTPException(409,'Review already resolved')
            old=db.execute('SELECT * FROM hl_memories WHERE id=? AND status="active"',
                           (review['existing_memory_id'],)).fetchone() if review['existing_memory_id'] else None
            if decision in ('accept','merge') and review['existing_memory_id'] and old is None:
                raise HTTPException(409,'Original memory is no longer active')
            if decision=='merge' and not review['existing_memory_id']:
                raise HTTPException(409,'Nothing to merge into: the candidate conflicts with no memory')
        if decision=='merge' and not rationale:
            raise HTTPException(422,'merge requires a rationale')
        if decision=='accept':
            if old:
                entry=runtime.recall.remember(review['candidate'],old['kind'],supersedes=old['id'],
                                              origin='explicit',rationale=rationale or None,decided_by=actor)
            else:
                kind=payload.get('kind')
                if kind not in ('decision','preference','project','correction','workflow'):
                    raise HTTPException(422,'New lesson requires a valid kind')
                entry=runtime.recall.remember(review['candidate'],kind,origin='explicit',
                                              rationale=rationale or None,decided_by=actor)
            runtime.vault_memory.mirror_memory(entry)
            # The memory this candidate replaced is no longer current either (§5G).
            if old:
                runtime.vault_memory.retire_memory(old['id'], old['kind'], 'superseded', entry['id'],
                                                   rationale, actor)
        if decision=='merge':
            runtime.recall.record_correction(review['existing_memory_id'],'merge',actor,rationale)
        with runtime.store.lock:
            runtime.store.connection.execute(
                'UPDATE hl_memory_reviews SET status=?, resolution_rationale=?, resolved_by=? WHERE id=?',
                (decision,rationale or None,actor,review_id))
            runtime.store.connection.commit()
        runtime.store.emit('memory.review_resolved',
            {'review_id':review_id,'decision':decision,'memory_id':review['existing_memory_id'],
             'actor':actor,'rationale':rationale or None})
        return {'id':review_id,'status':decision,'rationale':rationale or None,'actor':actor}

    # Study routes (HL-STUDY-001..004)
    class StudySourceInput(BaseModel):
        uri: str = Field(min_length=1, max_length=500)
        title: str = Field(min_length=1, max_length=200)
        sha256: str = Field(min_length=1, max_length=128)
        pages_total: int = Field(ge=1)
        pages_indexed: int = Field(ge=0)
        kind: str = Field(default='pdf', pattern='^(pdf|epub|html|text)$')

    class StudyUnitCreateInput(BaseModel):
        ordinal: int = Field(ge=1)
        title: str = Field(min_length=1, max_length=200)
        kind: str = Field(min_length=1, max_length=50)
        start_page: int = Field(ge=1)
        end_page: int = Field(ge=1)

    @app.get('/api/study/sources')
    def list_study_sources():
        return {'sources': [s.__dict__ for s in runtime.study.list_sources()]}

    @app.post('/api/study/sources', status_code=201)
    def register_study_source(payload: StudySourceInput):
        source = runtime.study.register_source(
            payload.uri, payload.title, payload.sha256,
            payload.pages_total, payload.pages_indexed, payload.kind
        )
        return source.__dict__

    @app.get('/api/study/sources/{source_id}')
    def get_study_source(source_id: int):
        source = runtime.study.get_source(source_id)
        if not source:
            raise HTTPException(404, 'Study source not found')
        return source.__dict__

    @app.get('/api/study/sources/{source_id}/units')
    def list_study_units(source_id: int):
        units = runtime.study.list_units(source_id)
        return {'units': [u.__dict__ for u in units]}

    @app.post('/api/study/sources/{source_id}/units', status_code=201)
    def create_study_units(source_id: int, payload: List[StudyUnitCreateInput]):
        if not runtime.study.get_source(source_id):
            raise HTTPException(404, 'Study source not found')
        units_data = [u.__dict__ for u in payload]
        units = runtime.study.create_units(source_id, units_data)
        return {'units': [u.__dict__ for u in units]}

    @app.get('/api/study/sources/{source_id}/next')
    def get_next_study_unit(source_id: int):
        unit = runtime.study.get_next_queuable_unit(source_id)
        if not unit:
            return {'unit': None, 'message': 'No queuable unit available (blocked, completed, or failed)'}
        return {'unit': unit.__dict__}

    @app.get('/api/study/sources/{source_id}/progress')
    def get_study_progress(source_id: int):
        """Get overall progress for a study source (HL-STUDY-004)."""
        source = runtime.study.get_source(source_id)
        if not source:
            raise HTTPException(404, 'Study source not found')
        units = runtime.study.list_units(source_id)
        total = len(units)
        completed = sum(1 for u in units if u.state == 'completed')
        queued = sum(1 for u in units if u.state == 'queued')
        running = sum(1 for u in units if u.state == 'running')
        failed = sum(1 for u in units if u.state == 'failed')
        blocked = sum(1 for u in units if u.state == 'blocked')
        not_queued = sum(1 for u in units if u.state == 'not_queued')
        return {
            'source_id': source_id,
            'title': source.title,
            'pages_total': source.pages_total,
            'pages_indexed': source.pages_indexed,
            'total_units': total,
            'completed': completed,
            'queued': queued,
            'running': running,
            'failed': failed,
            'blocked': blocked,
            'not_queued': not_queued,
            'progress_pct': round((completed / total * 100) if total else 0, 1),
        }

    @app.get('/api/memories')
    def memories(limit: int = 100):
        return {'memories':runtime.recall.list(limit)}

    @app.post('/api/memories', status_code=201)
    def remember(payload: dict):
        # A human saving a memory is an explicit statement unless they say otherwise; an unknown
        # provenance is refused by Recall.remember rather than guessed (HL-PERS-001 §5D).
        try:
            entry = runtime.recall.remember(payload.get('content',''), payload.get('kind','decision'),
                payload.get('conversation_id'), payload.get('turn_id'), payload.get('supersedes'),
                evidence_excerpt=payload.get('evidence_excerpt'),
                origin=payload.get('origin','explicit'),
                rationale=payload.get('rationale'), decided_by=payload.get('decided_by'))
        except (TypeError, ValueError) as exc:
            raise HTTPException(422,str(exc))
        # §5G: the mirror follows the record, including a memory a human saved directly.
        runtime.vault_memory.mirror_memory(entry)
        if payload.get('supersedes'):
            runtime.vault_memory.retire_memory(payload['supersedes'], payload.get('kind','decision'),
                'superseded', entry['id'], payload.get('rationale'), payload.get('decided_by'))
        return entry

    # Personality / Learned Behavioral Profile endpoints (HL-PERS-001)
    @app.get('/api/personality/profile')
    def personality_profile():
        """Get the current learned behavioral profile (preferences, corrections, decisions, workflows)."""
        return {'profile': runtime.personality.learned_profile()}

    @app.get('/api/personality/profile/relevant')
    def personality_profile_relevant(prompt: str, conversation_id: str | None = None, limit: int = 5):
        """Get relevant learned memories for a specific task prompt."""
        context = runtime.personality.relevant_learned_context(prompt, conversation_id, limit)
        return {'context': context}

    class ProfileCorrectionInput(BaseModel):
        # The memory is identified by the path; the body carried a second, unread `memory_id` that
        # made every correction 422 when omitted, so the path is the only identity.
        # supersede=replace with new content, delete=invalidate with no replacement,
        # merge=this memory duplicates merge_into, so retire it in favour of that one.
        action: str = Field(pattern='^(supersede|delete|merge)$')
        new_content: str | None = Field(default=None, max_length=1600)
        new_kind: str | None = Field(default=None, pattern='^(preference|correction|decision|workflow|project)$')
        merge_into: str | None = Field(default=None, max_length=64)
        # HL-PERS-001 §5F / §7 #8: a correction must say who made it and why, or the profile cannot
        # be audited. `rationale` is therefore required, not optional.
        rationale: str = Field(min_length=4, max_length=500)
        actor: str | None = Field(default=None, max_length=120)

    @app.post('/api/personality/profile/{memory_id}/correct')
    def correct_profile_memory(memory_id: str, payload: ProfileCorrectionInput):
        """Correct, invalidate or merge a learned behavioral memory.

        - supersede: replaces the memory with new_content (and optional new_kind)
        - delete: marks the memory superseded (inactive) without replacement
        - merge: retires the memory in favour of merge_into, which it duplicates

        Every action records actor, rationale and timestamp in hl_memory_corrections.
        """
        with runtime.store.lock:
            db = runtime.store.connection
            existing = db.execute('SELECT * FROM hl_memories WHERE id=?', (memory_id,)).fetchone()
            if not existing:
                raise HTTPException(404, 'Memory not found')
            if existing['status'] != 'active':
                raise HTTPException(409, 'Memory is not active')
            if payload.action == 'merge':
                if not payload.merge_into:
                    raise HTTPException(422, 'merge requires merge_into')
                if payload.merge_into == memory_id:
                    raise HTTPException(422, 'A memory cannot be merged into itself')
                target = db.execute('SELECT id FROM hl_memories WHERE id=? AND status="active"',
                                    (payload.merge_into,)).fetchone()
                if target is None:
                    raise HTTPException(409, 'Merge target is not an active memory')

        if payload.action == 'supersede':
            if not payload.new_content or len(payload.new_content.strip()) < 4:
                raise HTTPException(422, 'New content must be at least 4 characters')
            kind = payload.new_kind or existing['kind']
            result = runtime.recall.remember(payload.new_content.strip(), kind,
                existing['source_conversation_id'], existing['source_turn_id'], supersedes=memory_id,
                origin='explicit', rationale=payload.rationale, decided_by=payload.actor)
            correction = runtime.recall.record_correction(memory_id, 'supersede',
                payload.actor, payload.rationale, result['id'])
            action, new_memory, new_memory_id, merged_into = 'superseded', result, result['id'], None
        elif payload.action == 'delete':
            with runtime.store.lock:
                db = runtime.store.connection
                db.execute('UPDATE hl_memories SET status="superseded", superseded_by=NULL, rationale=?,'
                           ' decided_by=?, updated_at=? WHERE id=?',
                    (payload.rationale.strip()[:500], (payload.actor or 'user')[:120], now(), memory_id))
                db.commit()
            correction = runtime.recall.record_correction(memory_id, 'delete', payload.actor, payload.rationale)
            action, new_memory, new_memory_id, merged_into = 'deleted', None, None, None
        else:
            with runtime.store.lock:
                db = runtime.store.connection
                db.execute('UPDATE hl_memories SET status="superseded", superseded_by=?, rationale=?,'
                           ' decided_by=?, updated_at=? WHERE id=?',
                    (payload.merge_into, payload.rationale.strip()[:500], (payload.actor or 'user')[:120],
                     now(), memory_id))
                db.commit()
            correction = runtime.recall.record_correction(memory_id, 'merge', payload.actor,
                                                          payload.rationale, payload.merge_into)
            action, new_memory, new_memory_id, merged_into = 'merged', None, None, payload.merge_into
        # HL-PERS-001 §5G: the vault mirrors the record, so a retired memory is marked there and a
        # correction's replacement gets its own note. The vault is secondary — mirror_memory and
        # retire_memory report failure instead of raising, so a bad vault never fails a correction.
        if new_memory is not None:
            runtime.vault_memory.mirror_memory(new_memory)
        # The vault note records what the memory *is* now, not which button was pressed: an invalidated
        # memory reads as invalidated, not as "deleted".
        status = {'superseded': 'superseded', 'deleted': 'invalidated', 'merged': 'merged'}[action]
        runtime.vault_memory.retire_memory(memory_id, existing['kind'], status,
            new_memory_id or merged_into, payload.rationale, payload.actor)
        runtime.store.emit('personality.profile_corrected',
            {'memory_id': memory_id, 'action': action, 'actor': correction['actor'],
             'rationale': correction['rationale'], 'new_memory_id': new_memory_id,
             'merged_into': merged_into}, memory_id)
        return {'action': action, 'memory_id': memory_id, 'correction': correction,
                'new_memory_id': new_memory_id, 'merged_into': merged_into, 'new': new_memory}

    @app.get('/api/memory-corrections')
    def memory_corrections(memory_id: str | None = None, limit: int = 20):
        """Why the learned profile changed: actor + rationale + timestamp per correction."""
        return {'corrections': runtime.recall.corrections(memory_id, limit)}

    @app.get('/api/tasks')
    def tasks():
        # Decorate every task with conversation_id so the Frontend can
        # follow up on the same conversation thread without first loading
        # the conversations list.
        rows = runtime.store.tasks()
        for t in rows:
            cid = runtime.conversations.conversation_for_task(t['id'])
            if cid:
                t['conversation_id'] = cid
        # §11/§13: one workflow annotation per task — outcome class and the
        # linked chain, derived by the same read-only resolver every other
        # tab trusts. No frontend-side second derivation.
        return workflow.annotate('tasks', rows)

    @app.get('/api/tasks/{task_id}')
    def get_task(task_id: str):
        task = runtime.store.task(task_id)
        if not task:
            raise HTTPException(404, 'Task not found')
        cid = runtime.conversations.conversation_for_task(task_id)
        if cid:
            task['conversation_id'] = cid
        # §13: the outcome document view renders the task's linked lifecycle.
        return workflow.annotate('tasks', [task])[0]

    @app.get('/api/chat/models')
    def chat_models():
        catalog = runtime.chat_models.catalog()
        # Resolve the worker's configured default model from the first live catalogue entry
        # or from the configured list. This is shown when "Worker default" is selected.
        default_model = None
        default_provider = None
        if catalog:
            # Prefer a configured default (first pinned entry), else first live
            default_model = catalog[0]['model']
            default_provider = catalog[0]['provider']
        return {'models': catalog,
                'default': {'provider': default_provider, 'model': default_model}}

    @app.get('/api/chat/usage/{task_id}')
    def chat_usage(task_id: str):
        if not runtime.store.task(task_id):
            raise HTTPException(404, 'Task not found')
        record = runtime.chat_models.for_task(task_id) or {'task_id': task_id,
                                                          'model': None, 'provider': None,
                                                          'input_tokens': None, 'context_window': None}
        # MEM-AT-04: the reported limitations travel with the usage record so
        # the chat surface can show them instead of leaving the user to
        # discover a provider's limits by hitting them.
        record['limitations'] = runtime.chat_models.limitations_for(task_id)
        return record

    @app.get('/api/chat/trace/{task_id}')
    def chat_trace(task_id: str):
        """Durable reasoning/tool trace for a turn, read from the CLI session store.

        The trace the chat renders live is transient; this endpoint reconstructs
        the same interleaved steps from the CLI's own transcript so a reloaded
        thread still shows reasoning between the tool calls. [] when the task
        never ran a CLI session — honest absence, not a fabricated trace.
        """
        task = runtime.store.task(task_id)
        if not task:
            raise HTTPException(404, 'Task not found')
        session_id = task.get('session_id')
        if not session_id:
            return {'task_id': task_id, 'session_id': None, 'steps': []}
        try:
            steps = runtime.delegates['interactive'].session_trace(session_id)
        except Exception:  # noqa: BLE001
            steps = []
        return {'task_id': task_id, 'session_id': session_id, 'steps': steps}

    @app.get('/api/chat/balance')
    def chat_balance(provider: str):
        if not any(r['provider'] == provider for r in runtime.chat_models.catalog()):
            raise HTTPException(422, 'Provider is not configured')
        return runtime.chat_models.balance(provider)

    @app.post('/api/tasks', status_code=202)
    def create_task(payload: TaskInput):
        try:
            selected_chat_model = runtime.chat_models.validate(payload.provider, payload.model)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if payload.revision_of is not None:
            if not payload.conversation_id or not payload.revision_text:
                raise HTTPException(422, 'Revision requires conversation_id and revision_text')
            if not runtime.recall.revisable(payload.conversation_id, payload.revision_of):
                raise HTTPException(409, 'Original turn not found or already revised')
        if not runtime.adapter.available():
            raise HTTPException(503, 'Hermes CLI unavailable')
        if not runtime.active.acquire(blocking=False):
            raise HTTPException(409, 'Agent is busy')
        try:
            task = runtime.store.create_task(payload.prompt)
            runtime.chat_models.save(task['id'], selected_chat_model)
            if payload.resume_session_id and task:
                # §10: explicit continuation target for this one task. Consumed
                # by run_task and never persisted — the task row keeps the
                # session the CLI reports on exit.
                runtime.resume_overrides[task['id']] = payload.resume_session_id
            cid = runtime.conversations.add_user_turn(payload.prompt,payload.conversation_id,task['id'])
            if payload.revision_of is not None:
                runtime.recall.assert_revision(cid, payload.revision_of, payload.revision_text, task['id'])
            task['conversation_id'] = cid
            runtime.store.emit('task.queued', {'task_id':task['id']},task['id'])
            threading.Thread(target=runtime.run_task,args=(task['id'],),daemon=True).start()
            return task
        except Exception:
            runtime.active.release()
            raise

    @app.post('/api/tasks/{task_id}/cancel')
    def cancel_task(task_id: str):
        """Cancel a running task. Returns the cancelled task state."""
        task = runtime.store.task(task_id)
        if not task:
            raise HTTPException(404, 'Task not found')
        if task['state'] not in ('queued', 'running', 'pending'):
            raise HTTPException(409, f'Task cannot be cancelled in state: {task["state"]}')
        # Try to cancel via the active adapter
        scope = runtime.task_scope(task_id)
        adapter = runtime.adapters[scope]
        if adapter.cancel(task_id):
            runtime.store.update_task(task_id, 'cancelled', error='Cancelled by user')
            runtime.record_experience(task_id, 'cancelled', 'Cancelled by user')
            runtime.store.emit('task.cancelled', {'task_id': task_id}, task_id)
            # HA-022: the global task slot is NOT released here. It is owned by
            # the run (create_task acquired it; run_task's finally releases it
            # exactly once) — releasing it from this stale-state path raced that
            # release (RuntimeError('release unlocked lock')) or handed the slot
            # to a second task while this one was still running. run_task sees
            # the 'cancelled' state and skips its own completion bookkeeping.
            return runtime.store.task(task_id)
        else:
            raise HTTPException(409, 'Task not found in active process registry')

    # Maintenance routes (HL-MAINT-001/002, HL-ENV-004)
    class PruneInput(BaseModel):
        older_than_days: float = Field(default=30, ge=1, le=3650)
        confirm: bool = False

    @app.post('/api/maintenance/prune-experiments')
    def prune_experiments(payload: PruneInput):
        """Preview or execute experiment pruning.

        With confirm=false (default): dry-run preview only.
        With confirm=true: actually delete eligible entries and emit audit events.
        """
        try:
            if payload.confirm:
                return runtime.maintenance.prune(payload.older_than_days, confirm=True)
            else:
                return runtime.maintenance.preview(payload.older_than_days)
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        except RuntimeError as exc:
            raise HTTPException(503, str(exc))
        except Exception as exc:
            raise HTTPException(500, f'Maintenance error: {exc}')

    @app.get('/api/events')
    def events(after: int=0, limit: int=200, tail: int | None = None,
               task_id: str | None = None,
               goal_id: str | None = None, run_id: str | None = None,
               plan_id: str | None = None, project_id: str | None = None,
               correlation_id: str | None = None):
        """Get events with optional filtering by linking fields (HL-EVENT-002).

        `tail=N` (UI-VIS-002) returns the newest N events so a client can show recent activity
        and then stream live, instead of replaying the whole log from sequence 0.
        """
        filters = {}
        if task_id: filters['task_id'] = task_id
        if goal_id: filters['goal_id'] = goal_id
        if run_id: filters['run_id'] = run_id
        if plan_id: filters['plan_id'] = plan_id
        if project_id: filters['project_id'] = project_id
        if correlation_id: filters['correlation_id'] = correlation_id
        return runtime.store.events(after, limit, tail=tail, **filters)

    @app.get('/api/events/{sequence}')
    def event_by_sequence(sequence: int):
        """Get a single event by sequence number."""
        events = runtime.store.events(sequence - 1, 1)
        if not events:
            raise HTTPException(404, 'Event not found')
        return events[0]

    # HA-024: one shared poller feeds every /ws/events connection.
    event_stream = EventStream(runtime.store)

    @app.websocket('/ws/events')
    async def ws_events(websocket: WebSocket):
        await websocket.accept()
        # HA-024: a bad ?after= used to raise ValueError out of this handler and
        # kill the socket; it now degrades to the 0 watermark (full replay).
        event_stream.join(websocket, parse_after(websocket.query_params.get('after')))
        try:
            while True:
                # Clients send nothing here; receiving is how a disconnect is
                # noticed so the socket is taken out of the fan-out.
                await websocket.receive_text()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            event_stream.leave(websocket)

    # HA-028: cap concurrent PTY shells per server process.
    terminal_sessions = TerminalSessions()

    @app.websocket('/ws/terminal')
    async def ws_terminal(websocket: WebSocket):
        """PTY-backed shell over WebSocket — one shell per connection.

        HA-002: this is a full server shell. It is opt-in per deployment
        (HERMES_LIFE_ENABLE_TERMINAL=1) and its environment is an allowlist —
        the server process must never hand its secrets to a shell.
        """
        import os as _os, pty as _pty, signal as _signal, threading as _threading
        await websocket.accept()
        if os.getenv('HERMES_LIFE_ENABLE_TERMINAL', '').strip() != '1':
            await websocket.close(code=4403)
            return
        # HA-028: refuse excess sessions with the disabled-path close code,
        # before anything is forked.
        if not terminal_sessions.acquire():
            await websocket.close(code=4403)
            return
        try:
            master_fd, slave_fd = _os.openpty()
            pid = _os.fork()
            if pid == 0:
                _os.close(master_fd)
                _os.setsid()
                for fd in (0, 1, 2):
                    if fd != slave_fd:
                        _os.dup2(slave_fd, fd)
                if slave_fd not in (0, 1, 2):
                    _os.close(slave_fd)
                environ = terminal_environ()
                try:
                    _os.execve('/bin/bash', ['/bin/bash', '--norc'], environ)
                except FileNotFoundError:
                    _os.execve('/bin/sh', ['/bin/sh'], environ)
            _os.close(slave_fd)
            loop = asyncio.get_running_loop()
            queue = asyncio.Queue()
            def _reader():
                try:
                    while True:
                        raw = _os.read(master_fd, 8192)
                        if not raw:
                            break
                        asyncio.run_coroutine_threadsafe(queue.put(raw), loop)
                except OSError:
                    pass
                finally:
                    asyncio.run_coroutine_threadsafe(queue.put(None), loop)
            thread = _threading.Thread(target=_reader, daemon=True)
            thread.start()
            async def _writer():
                try:
                    while True:
                        raw = await websocket.receive_text()
                        _os.write(master_fd, raw.encode('utf-8', errors='replace'))
                except (WebSocketDisconnect, RuntimeError):
                    pass
            writer_task = asyncio.create_task(_writer())
            # Client-side end of session (disconnect/error) must tear the shell down
            # too: the main loop waits on the reader's EOF, which only arrives when
            # the SHELL exits — a closed tab used to leak a live shell. The writer
            # finishing is the client-gone signal; feed the same None sentinel.
            writer_task.add_done_callback(lambda _t: queue.put_nowait(None))
            try:
                while True:
                    raw = await queue.get()
                    if raw is None:
                        break
                    await websocket.send_text(raw.decode('utf-8', errors='replace'))
            except (WebSocketDisconnect, RuntimeError):
                pass
            finally:
                writer_task.cancel()
                try:
                    # Bounded await, not .result() (raised InvalidStateError on a
                    # pending task and skipped the SIGTERM below — HA-002) and not an
                    # unbounded await (a wedged writer stalls teardown forever): if
                    # cancellation does not land within 2s we move on and kill the
                    # child, which unblocks any stuck read/write.
                    await asyncio.wait_for(writer_task, timeout=2)
                except (asyncio.CancelledError, RuntimeError, TimeoutError, OSError):
                    pass
                try:
                    _os.close(master_fd)
                except OSError:
                    pass
                try:
                    _os.kill(pid, _signal.SIGTERM)
                except (ProcessLookupError, OSError):
                    pass
                # HA-028: reap the shell in the background — SIGTERM alone left a
                # zombie child of the uvicorn process behind per session.
                _threading.Thread(target=reap_child, args=(pid,), daemon=True,
                                  name='terminal-reap').start()
        finally:
            terminal_sessions.release()

    return app

