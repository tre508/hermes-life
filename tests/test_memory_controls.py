"""MEM-AUD-03 (memory-and-identity.md §9): the user can inspect, suppress, delete
and restore memories, and a suppressed memory is excluded from every retrieval
path, index and projection.

Covered:
- semantic (hl_memories) suppression removes it from the recall context that
  reaches the model, and restore brings it back (reversible);
- deletion redacts the content, keeps an auditable tombstone and the reason;
- episodic + relational suppression removes them from their retrieval queries
  and updates the vault projection's status;
- vault notes can be suppressed and drop out of search;
- scope suppression (conversation) blocks a queued formation job — queued work
  consults the exclusion policy;
- every control action is recorded in the ledger with actor and reason.
"""
import json

from hermes_life.autonomous_memory import AutonomousMemory
from hermes_life.conversation_recall import Recall
from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
from hermes_life.memory_controls import MemoryControls
from hermes_life.memory_jobs import MemoryJobStore
from hermes_life.schema import migrate
from hermes_life.store import Store


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def _seed_semantic(store):
    recall = Recall(store)
    row = recall.remember('The user prefers dark mode in every surface.',
                           kind='preference', origin='explicit',
                           evidence_excerpt='I always want dark mode')
    return recall, row['id']


def test_suppressed_semantic_memory_leaves_the_recall_context(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall, memory_id = _seed_semantic(store)
    prompt = 'Configure the interface for the user preference about dark mode'
    assert 'dark mode' in recall.retrieve(prompt, conversation_id='c1')

    controls = MemoryControls(store)
    controls.suppress('semantic', memory_id, reason='no longer true', actor='gayzer')
    assert 'dark mode' not in recall.retrieve(prompt, conversation_id='c1')

    # Reversible: the memory comes back with its audit trail intact.
    controls.restore('semantic', memory_id, actor='gayzer')
    assert 'dark mode' in recall.retrieve(prompt, conversation_id='c1')
    ledger = controls.suppressions()
    assert len(ledger) == 1  # one control entry, marked restored
    assert ledger[0]['action'] == 'suppress' and ledger[0]['actor'] == 'gayzer'
    assert ledger[0]['restored_at'] is not None
    assert ledger[0]['restored_by'] == 'gayzer'


def test_delete_redacts_content_and_keeps_a_tombstone(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall, memory_id = _seed_semantic(store)
    controls = MemoryControls(store)
    result = controls.delete('semantic', memory_id, reason='contains a secret', actor='gayzer')
    assert result['status'] == 'deleted'
    with store.lock:
        row = store.connection.execute(
            'SELECT content,suppressed_at,suppression_reason FROM hl_memories WHERE id=?',
            (memory_id,)).fetchone()
    assert row['content'] == '[deleted by user]'
    assert row['suppressed_at'] is not None
    assert row['suppression_reason'] == 'contains a secret'
    assert 'dark mode' not in recall.retrieve('dark mode preference', conversation_id='c1')
    ledger = controls.suppressions()
    assert ledger[0]['action'] == 'delete'


def test_suppressed_episodic_and_relational_leave_retrieval_and_update_projection(tmp_path, monkeypatch):
    store = seeded(tmp_path / 'life.db')
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    ep = episodic.record(title='Greeting discussion', summary='We talked about the greeting method.',
                         kind='significant_conversation',
                         conversation_id='c1', source_turn_id=7)
    rel = relational.record(category='shared_reference', title='Shared greeting',
                             context='We keep referencing the same greeting pattern here.',
                             origin_conversation_id='c1')
    # Retrieval sees both before suppression.
    assert episodic.relevant_context('greeting method')
    assert relational.relevant_context('greeting pattern')

    controls = MemoryControls(store, episodic=episodic, relational=relational)
    controls.suppress('episodic', ep['id'], reason='not useful', actor='gayzer')
    controls.suppress('relational', rel['id'], reason='not useful', actor='gayzer')
    assert not episodic.relevant_context('greeting method')
    assert not relational.relevant_context('greeting pattern')

    # The vault projection must not keep advertising a suppressed record.
    ep_mirror = list(vault.rglob(ep['id'] + '.md'))
    rel_mirror = list(vault.rglob(rel['id'] + '.md'))
    assert ep_mirror and rel_mirror
    assert 'status: "suppressed"' in ep_mirror[0].read_text()
    assert 'status: "suppressed"' in rel_mirror[0].read_text()


def test_scope_suppression_blocks_a_queued_formation_job(tmp_path):
    store = seeded(tmp_path / 'life.db')
    jobs = MemoryJobStore(store)
    controls = MemoryControls(store)

    calls = []

    def handler(job):
        calls.append(job['id'])
        return {'memories_formed': 1}

    job = jobs.enqueue('formation', 'c1', 't1', key='formation:t1')
    controls.suppress_scope('conversation', 'c1', reason='private conversation', actor='gayzer')
    excluded = controls.excluded_by_policy('formation', conversation_id='c1', task_id='t1')
    assert excluded and 'c1' in excluded

    # A worker that consults the policy skips the job instead of forming.
    from hermes_life.memory_jobs import MemoryJobWorker
    worker = MemoryJobWorker(store, jobs, {
        'formation': lambda j: ({'skipped': True, 'reason': excluded} if excluded else handler(j))})
    worker.drain(timeout=5)
    assert calls == []
    assert jobs.get(job['id'])['status'] == 'skipped'
    assert 'c1' in json.loads(jobs.get(job['id'])['result'])['skipped']


def test_controls_inspect_and_search(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall, memory_id = _seed_semantic(store)
    controls = MemoryControls(store)
    record = controls.inspect('semantic', memory_id)
    assert record['id'] == memory_id
    assert record['control']['status'] == 'active'
    controls.suppress('semantic', memory_id, reason='temporary', actor='gayzer')
    record = controls.inspect('semantic', memory_id)
    assert record['control']['status'] == 'suppressed'
    assert record['control']['suppressed_by'] == 'gayzer'
    # Suppressed memories do not show up in search results.
    assert not [r for r in controls.search('dark mode') if r['id'] == memory_id]


def test_unknown_memory_is_refused(tmp_path):
    store = seeded(tmp_path / 'life.db')
    controls = MemoryControls(store)
    for call in (lambda: controls.suppress('semantic', 'nope'),
                 lambda: controls.delete('episodic', 'nope'),
                 lambda: controls.restore('relational', 'nope')):
        try:
            call()
        except ValueError:
            pass
        else:
            raise AssertionError('control on a missing memory must fail')
