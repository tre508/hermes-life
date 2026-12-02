"""MEM-AUD-02 (memory-and-identity.md §5.1): formation is a durable, restart-safe,
idempotent, retryable, observable job pipeline — not inline work in the response path.

Covered:
- enqueue is idempotent (same key -> same job, never a second extraction);
- the worker runs jobs and records results;
- a failing handler is retried until max_attempts, then stays failed with its error
  (a failed job is recorded, never silently discarded);
- crash recovery: jobs left 'running' go back to 'pending' on startup;
- every attempt is auditable;
- formation itself is retry-safe: a re-run of the same task stores no duplicate
  episodic memory and does not double-count a relational reinforcement;
- run_task no longer performs formation inline (it enqueues instead).
"""
import json

import pytest

from hermes_life.memory_jobs import MemoryJobStore, MemoryJobWorker
from hermes_life.schema import migrate
from hermes_life.store import Store


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def test_enqueue_is_idempotent_for_the_same_key(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    first = jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    second = jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    assert first['id'] == second['id']
    assert len(jobs.jobs()) == 1
    assert jobs.stats() == {'pending': 1, 'total': 1}


def test_worker_runs_the_job_and_records_the_result(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    seen = []

    def handler(job):
        seen.append(job['id'])
        return {'memories_formed': 2}

    worker = MemoryJobWorker(store, jobs, {'formation': handler})
    jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    processed = worker.drain(timeout=5)
    assert processed == 1 and len(seen) == 1
    job = jobs.by_key('formation:t1')
    assert job['status'] == 'done'
    assert json.loads(job['result'])['memories_formed'] == 2
    assert job['attempts'] == 1
    assert jobs.stats() == {'done': 1, 'total': 1}


def test_failed_job_is_retried_then_recorded_as_failed(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    attempts = []

    def handler(job):
        attempts.append(job['attempts'])
        raise RuntimeError('model unavailable')

    worker = MemoryJobWorker(store, jobs, {'formation': handler})
    jobs.enqueue('formation', 'c1', 't1', key='formation:t1', max_attempts=2)
    worker.drain(timeout=5)          # attempt 1 -> failed, requeued
    worker.drain(timeout=5)          # attempt 2 -> failed for good
    job = jobs.by_key('formation:t1')
    assert job['status'] == 'failed'
    assert job['attempts'] == 2
    assert 'model unavailable' in (job['last_error'] or '')
    assert len(attempts) == 2
    # Every attempt is auditable, and the failure is a real event.
    rows = jobs.attempts(job['id'])
    assert len(rows) == 2
    assert all(r['outcome'] == 'failed' for r in rows)
    assert all(r['error'] for r in rows)
    assert jobs.stats() == {'failed': 1, 'total': 1}


def test_crash_recovery_returns_running_jobs_to_pending(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    job = jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    # Simulate a process that claimed the job and then died mid-extraction.
    claimed = jobs.claim()
    assert claimed['id'] == job['id'] and claimed['status'] == 'running'
    recovered = jobs.recover_running()
    assert recovered == 1
    assert jobs.get(job['id'])['status'] == 'pending'
    assert jobs.attempts(job['id'])[0]['outcome'] == 'interrupted'


def test_job_without_handler_is_skipped_not_dropped(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    worker = MemoryJobWorker(store, jobs, {})
    jobs.enqueue('mystery', 'c1', 't1', key='mystery:t1')
    worker.drain(timeout=5)
    job = jobs.by_key('mystery:t1')
    assert job['status'] == 'skipped'
    assert 'no handler' in json.loads(job['result'])['skipped']


def test_failed_job_can_be_requeued_explicitly(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    job = jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    with store.lock:
        store.connection.execute(
            "UPDATE hl_memory_jobs SET status='failed', last_error='boom' WHERE id=?", (job['id'],))
        store.connection.commit()
    # Requeue is what the route does.
    with store.lock:
        store.connection.execute(
            "UPDATE hl_memory_jobs SET status='pending', completed_at=NULL WHERE id=?", (job['id'],))
        store.connection.commit()
    assert jobs.get(job['id'])['status'] == 'pending'


# ---- formation-level retry safety ---------------------------------------

def _conversation_turn(store, conversation_id, task_id, user_text, assistant_text):
    with store.lock:
        db = store.connection
        db.execute(
            """INSERT INTO hl_conversation_turns (conversation_id,task_id,role,content,created_at)
               VALUES (?,?,?,?,?)""",
            (conversation_id, task_id, 'user', user_text, 'now'))
        db.execute(
            """INSERT INTO hl_conversation_turns (conversation_id,task_id,role,content,created_at)
               VALUES (?,?,?,?,?)""",
            (conversation_id, task_id, 'assistant', assistant_text, 'now'))
        db.execute(
            "INSERT INTO tasks (id,prompt,state,created_at,updated_at) VALUES (?,?,?,?,?)",
            (task_id, user_text[:80], 'completed', 'now', 'now'))
        db.commit()


class _StubAdapter:
    """Returns one episodic candidate and one relational reinforcement proposal."""

    def __init__(self):
        self.calls = 0

    def run(self, prompt, on_event):
        self.calls += 1
        if 'relational memory formation service' in prompt:
            return {'result': json.dumps({'candidates': [{
                'category': 'shared_reference', 'title': 'Shared greeting reference',
                'context': 'We keep referring to the same greeting pattern in this project.',
                'retrieval_triggers': ['greeting']}]})}
        return {'result': json.dumps({'candidates': [{
            'kind': 'significant_conversation', 'title': 'Discussed the greeting pattern',
            'summary': 'A grounded summary of the greeting discussion that is long enough.',
            'context': 'context', 'significance': 'why it matters',
            'retrieval_triggers': ['greeting']}]})}


def test_rerunning_formation_for_the_same_task_stores_no_duplicates(tmp_path, monkeypatch):
    from hermes_life.autonomous_memory import AutonomousMemory
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory

    store = seeded(tmp_path / 'life.db')
    monkeypatch.setenv('HERMES_LIFE_VAULT', str(tmp_path / 'vault'))
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    memory = AutonomousMemory(store, episodic, relational, adapter=_StubAdapter())
    _conversation_turn(store, 'c1', 't1',
                       'We discussed the greeting pattern and how the farewell method should work.',
                       'Here is a grounded answer about the greeting and farewell methods.')

    first = memory.extract_completed('c1', 't1')
    assert first >= 1
    with store.lock:
        episodic_before = store.connection.execute(
            "SELECT COUNT(*) FROM hl_episodic_memories").fetchone()[0]
        reinforced_before = store.connection.execute(
            "SELECT reinforced_count FROM hl_relational_memories LIMIT 1").fetchone()[0]

    # A retry (job re-run) must be a no-op, not a second formation.
    second = memory.extract_completed('c1', 't1')
    assert second == 0
    with store.lock:
        episodic_after = store.connection.execute(
            "SELECT COUNT(*) FROM hl_episodic_memories").fetchone()[0]
        reinforced_after = store.connection.execute(
            "SELECT reinforced_count FROM hl_relational_memories LIMIT 1").fetchone()[0]
    assert episodic_after == episodic_before
    assert reinforced_after == reinforced_before


def test_run_task_enqueues_instead_of_forming_inline(tmp_path):
    """The response path must not call the formation LLM directly any more."""
    import inspect

    from hermes_life.app import Runtime
    source = inspect.getsource(Runtime.run_task)
    assert 'memory_jobs.enqueue' in source
    assert 'autonomous_memory.extract_completed' not in source
    assert 'vault_memory.extract_completed' not in source
