"""Acceptance-test work for the remaining MEM-AT partials.

Covers:
  * MEM-AT-05 shared reference — episodic/relational records carry source
    anchors, and an assistant-only claim cannot reinforce a shared reference.
  * MEM-AT-09 assistant suggestion — origin is recorded and the injected
    context says WHO said it.
  * MEM-AT-07 missing history — the context says no adequate history exists
    instead of leaving a blank the model may fill.
  * MEM-AT-15 offline vault — health reports stale/unavailable accurately.
  * MEM-AT-19 procedural learning — a lesson carries its constraints and
    never carries authorization.
  * MEM-AT-18 backup/restore — authoritative records restore, the derived
    index rebuilds, and deletion controls are reapplied.
  * MEM-AT-04 provider change — the same approved identity revision and
    eligible context are used, and the provider's limits are reported.
  * MEM-AT-01 cross-thread recall — history is retrieved across threads with
    source ids that resolve.
"""
import tempfile
import pathlib

import pytest

from hermes_life.store import Store
from hermes_life.schema import migrate


def _store():
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def _memory_stack(store, tmp_path, monkeypatch):
    from hermes_life.conversation_recall import Recall
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
    from hermes_life.vault_writer import VaultWriter
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    episodic = EpisodicMemory(store, writer=VaultWriter(store, root=vault))
    relational = RelationalMemory(store, writer=VaultWriter(store, root=vault))
    return Recall(store), episodic, relational


def _turn(store, conversation_id, task_id, role, content, ident):
    with store.lock:
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id,conversation_id,task_id,role,content,created_at)
               VALUES (?,?,?,?,?,?)""",
            (ident, conversation_id, task_id, role, content,
             '2026-01-01T00:00:00+00:00'))
        store.connection.commit()


# --------------------------------------------------------------- MEM-AT-05 / 09

def test_assistant_claim_is_marked_as_such(tmp_path, monkeypatch):
    """MEM-AT-09: a claim grounded only in the assistant's words is not a
    user fact — the row records that, and the context says so."""
    from hermes_life.autonomous_memory import classify_origin
    origin, evidence = classify_origin(
        'the release went out smoothly and the team celebrated',
        'what happened with the release?', 'the release went out smoothly and the team celebrated')
    assert origin == 'assistant_generated'
    assert evidence == 'inference'

    user_origin, _ = classify_origin(
        'the release went out smoothly and the team celebrated',
        'the release went out smoothly and the team celebrated', 'nice work')
    assert user_origin == 'user_stated'


def test_origin_is_persisted_and_surfaced_in_context(tmp_path, monkeypatch):
    store = _store()
    recall, episodic, relational = _memory_stack(store, tmp_path, monkeypatch)
    from hermes_life.autonomous_memory import AutonomousMemory
    autonomous = AutonomousMemory(store, episodic, relational)

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            return {'result': ('{"candidates":[{"kind":"significant_conversation",'
                               '"title":"The release went out smoothly",'
                               '"summary":"the release went out smoothly and the team celebrated loudly",'
                               '"context":"a celebration after the release",'
                               '"significance":"a shared moment",'
                               '"retrieval_triggers":["release","celebration"]}]}')}

    autonomous.adapter = _Adapter()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-origin','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()
    # The USER turn must be long enough to be worth a memory and must NOT
    # contain the claim's content words — the claim is the assistant's.
    _turn(store, 'conv-o', 'task-origin', 'user',
          'so what actually happened over there in the end, tell me the whole thing', 1)
    _turn(store, 'conv-o', 'task-origin', 'assistant',
          'the release went out smoothly and the team celebrated loudly', 2)

    autonomous.extract_completed('conv-o', 'task-origin')

    with store.lock:
        row = store.connection.execute(
            'SELECT id,origin,evidence_class FROM hl_episodic_memories').fetchone()
    assert row is not None
    assert row['origin'] == 'assistant_generated'
    assert row['evidence_class'] == 'inference'

    entries = episodic.relevant_context('release celebration', limit=4)
    assert entries, 'the episodic memory should be retrievable'
    context = episodic.format_context(entries)
    assert 'ASSISTANT CLAIM' in context
    assert 'not a confirmed user fact' in context


def test_assistant_claim_cannot_reinforce_a_shared_reference(tmp_path, monkeypatch):
    """MEM-AT-05/09: lack of objection is not confirmation — an
    assistant-only claim cannot establish or reinforce a shared reference."""
    store = _store()
    recall, episodic, relational = _memory_stack(store, tmp_path, monkeypatch)
    from hermes_life.autonomous_memory import AutonomousMemory
    autonomous = AutonomousMemory(store, episodic, relational)

    existing = relational.record(
        category='shared_humour', title='The coffee machine saga',
        context='We keep joking about the office coffee machine breaking down.')
    assert existing['id']

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            return {'result': ('{"candidates":[{"category":"shared_humour",'
                               '"title":"The coffee machine saga",'
                               '"context":"the office coffee machine broke down again and everyone laughed",'
                               '"significance":"a running joke",'
                               '"retrieval_triggers":["coffee","machine"],'
                               f'"reinforce_existing_id":"{existing["id"]}"}}]')} 

    autonomous.adapter = _Adapter()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-reinf','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()
    _turn(store, 'conv-r', 'task-reinf', 'user',
          'how is the coffee machine doing these days, is it still broken again?', 1)
    _turn(store, 'conv-r', 'task-reinf', 'assistant',
          'the office coffee machine broke down again and everyone laughed', 2)

    autonomous.extract_completed('conv-r', 'task-reinf')

    with store.lock:
        row = store.connection.execute(
            'SELECT reinforced_count FROM hl_relational_memories WHERE id=?',
            (existing['id'],)).fetchone()
    assert row['reinforced_count'] == 1, 'an assistant claim must not reinforce'


def test_episodic_and_relational_records_carry_source_anchors(tmp_path, monkeypatch):
    """MEM-AT-05: the source resolves, not just the conversation."""
    store = _store()
    recall, episodic, relational = _memory_stack(store, tmp_path, monkeypatch)
    from hermes_life.autonomous_memory import AutonomousMemory
    from hermes_life.memory_evidence import MemoryEvidence
    autonomous = AutonomousMemory(store, episodic, relational)

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            return {'result': ('{"candidates":[{"kind":"significant_conversation",'
                               '"title":"Shipped the new pipeline together",'
                               '"summary":"we shipped the new pipeline together after a long debugging session",'
                               '"context":"the pipeline shipped",'
                               '"significance":"a milestone",'
                               '"retrieval_triggers":["pipeline","shipped"]}]}')}

    autonomous.adapter = _Adapter()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-anchor','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()
    _turn(store, 'conv-a', 'task-anchor', 'user',
          'we shipped the new pipeline together after a long debugging session yesterday', 1)
    _turn(store, 'conv-a', 'task-anchor', 'assistant', 'nice work on the pipeline', 2)

    autonomous.extract_completed('conv-a', 'task-anchor')

    evidence = MemoryEvidence(store)
    with store.lock:
        row = store.connection.execute(
            'SELECT id FROM hl_episodic_memories').fetchone()
    assert row is not None
    sources = evidence.sources('episodic', row['id'])
    assert sources, 'the episodic record must carry a source anchor'
    assert sources[0]['source_kind'] == 'message'
    assert sources[0]['source_id'] == '1'


# ------------------------------------------------------------------- MEM-AT-07

def test_missing_history_is_stated_not_invented():
    """MEM-AT-07: no adequate history => the context says so."""
    from hermes_life.retrieval import RetrievalPipeline, asks_about_history
    store = _store()
    pipeline = RetrievalPipeline(store)
    assert asks_about_history('what did we discuss last time?')
    assert not asks_about_history('write a haiku about rain')

    result = pipeline.retrieve('what did we discuss last time?')
    assert 'no adequate history' in result.context_block.lower()
    assert result.metadata['history_requested'] is True
    assert result.metadata['history_found'] is False


def test_history_present_is_reported_as_found(tmp_path, monkeypatch):
    from hermes_life.retrieval import RetrievalPipeline
    store = _store()
    recall, episodic, relational = _memory_stack(store, tmp_path, monkeypatch)
    recall.remember('we discussed the brontë sisters and their books',
                     kind='workflow', origin='explicit')
    pipeline = RetrievalPipeline(store, recall=recall)
    result = pipeline.retrieve('what did we discuss about the brontë sisters?')
    assert result.metadata['history_found'] is True
    assert result.metadata['history_requested'] is True
    assert 'no adequate history' not in result.context_block.lower()


# ------------------------------------------------------------------- MEM-AT-15

def test_vault_health_reports_stale_when_the_vault_is_gone(tmp_path, monkeypatch):
    from hermes_life.memory_service import MemoryService
    store = _store()
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    service = MemoryService(store, poll_seconds=3600)
    assert service.health()['index']['fresh'] is True

    import shutil
    shutil.rmtree(vault)
    health = service.health()
    assert health['reachable'] is False
    assert health['index']['stale'] is True
    assert health['index']['fresh'] is False
    assert health['index']['stale_reason'] == 'vault_not_reachable'


def test_vault_health_reports_stale_after_an_edit(tmp_path, monkeypatch):
    from hermes_life.memory_service import MemoryService
    store = _store()
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    note = vault / 'note.md'
    note.write_text('---\ntitle: "Note"\n---\n\nbody\n', encoding='utf-8')
    service = MemoryService(store, poll_seconds=3600)
    assert service.health()['index']['fresh'] is True

    import os
    import time
    os.utime(note, (time.time() + 10, time.time() + 10))
    health = service.health()
    assert health['index']['stale'] is True
    assert health['index']['stale_reason'] == 'note_changed'


# ------------------------------------------------------------------- MEM-AT-19

def test_lesson_context_carries_constraints_and_no_authorization():
    """MEM-AT-19: a verified prior workflow is retrieved with its applicable
    constraints, and it never carries old authorization forward."""
    from hermes_life.technical_memory import TechnicalMemory
    store = _store()
    memory = TechnicalMemory(store)
    record = {
        'id': 7, 'topic': 'pytest fixtures', 'state': 'supported',
        'lesson': 'Use the tmp_path fixture so the test never touches the real vault',
        'applicability': 'when a test writes to the filesystem',
        'evidence_excerpt': 'tmp_path fixture in pytest 8',
        'confidence_status': 'reinforced',
    }
    context = memory.context([record])
    assert 'when a test writes to the filesystem' in context
    assert 'verification: reinforced' in context
    assert 'never grants access, approval, authorization' in context
    assert 'not a permission' in context


# ------------------------------------------------------------------- MEM-AT-18

def test_backup_restores_records_rebuilds_index_and_reapplies_deletion():
    """MEM-AT-18: authoritative records restore, derived indexes rebuild,
    deletion controls are reapplied."""
    from hermes_life.memory_backup import MemoryBackup
    store = _store()
    recall = __import__('hermes_life.conversation_recall', fromlist=['Recall']).Recall(store)
    kept = recall.remember('the user prefers teal interfaces',
                            kind='preference', origin='explicit')
    dropped = recall.remember('the user wants a red interface',
                               kind='preference', origin='explicit')

    from hermes_life.memory_controls import MemoryControls
    controls = MemoryControls(store, notes=None)
    controls.suppress('semantic', dropped['id'], reason='changed my mind', actor='user')

    backup = MemoryBackup(store)
    exported = backup.export()
    assert exported['counts']['hl_memories'] == 2

    # a fresh store, as if the machine had been rebuilt
    fresh = _store()
    fresh_backup = MemoryBackup(fresh)
    result = fresh_backup.restore(exported)

    with fresh.lock:
        rows = fresh.connection.execute(
            'SELECT id,content,suppressed_at,status FROM hl_memories').fetchall()
    contents = {r['content']: r for r in rows}
    assert 'the user prefers teal interfaces' in contents
    restored_dropped = contents['the user wants a red interface']
    assert restored_dropped['suppressed_at'] is not None
    # The row keeps its lifecycle status; the CONTROL is the suppression
    # marker, exactly as the live suppress path records it.
    assert restored_dropped['status'] == 'active'
    assert result['deletion_controls_reapplied'] >= 1

    # and the restored control actually excludes it from retrieval
    from hermes_life.conversation_recall import Recall as _Recall
    fresh_recall = _Recall(fresh)
    found = fresh_recall.relevant_context('red interface')
    assert all('red interface' not in str(e.get('text') or '') for e in found)

    # the derived index was rebuilt from the restored rows
    from hermes_life import memory_fts
    if memory_fts.fts5_available():
        with fresh.lock:
            indexed = fresh.connection.execute(
                'SELECT COUNT(*) FROM hl_memory_fts').fetchone()[0]
        assert indexed >= 1


def test_backup_restore_is_idempotent():
    from hermes_life.memory_backup import MemoryBackup
    store = _store()
    recall = __import__('hermes_life.conversation_recall', fromlist=['Recall']).Recall(store)
    recall.remember('the user prefers teal interfaces',
                     kind='preference', origin='explicit')
    backup = MemoryBackup(store)
    exported = backup.export()
    fresh = _store()
    fresh_backup = MemoryBackup(fresh)
    fresh_backup.restore(exported)
    fresh_backup.restore(exported)
    with fresh.lock:
        count = fresh.connection.execute('SELECT COUNT(*) FROM hl_memories').fetchone()[0]
    assert count == 1


# ------------------------------------------------------------------- MEM-AT-04

def test_provider_change_keeps_identity_and_context_and_reports_limits():
    """MEM-AT-04: same approved identity revision, same eligible context,
    limitations reported."""
    from hermes_life.personality import Personality, PersonalityAdapter
    from hermes_life.chat_models import ChatModels
    store = _store()
    personality = Personality(store)
    revision = personality.active_identity()
    assert revision is not None

    class _Delegate:
        def available(self):
            return True

        def run(self, prompt, collect=None, task_id=None, **kwargs):
            self.prompt = prompt
            self.kwargs = kwargs
            return {'result': 'ok'}

    delegate = _Delegate()
    adapter = PersonalityAdapter(delegate, personality, audience='chat')
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-provider','hello there','running','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()

    adapter.run('hello there', lambda *_: None, 'task-provider',
                provider='openrouter', model='some/model',
                limitations=['Context window unknown for this model'])

    from hermes_life.retrieval_audit import RetrievalAudit
    audits = RetrievalAudit(store).for_task('task-provider')
    assert audits, 'the provider change must be auditable'
    audit = audits[0]
    assert audit['identity_revision'] == revision['id']
    assert audit['provider'] == 'openrouter'
    assert audit['model'] == 'some/model'
    assert 'Context window unknown' in audit['limitations'][0]

    # the delegate never receives the limitations kwarg
    assert 'limitations' not in delegate.kwargs


def test_provider_limitations_are_computed():
    from hermes_life.chat_models import ChatModels
    store = _store()
    models = ChatModels(store)
    limits = models.compute_limitations('openrouter', 'some/model', context_window=1000)
    assert any('context window' in limit.lower() for limit in limits)

    limits = models.compute_limitations('openrouter', 'some/model',
                                        context_window=1000, context_tokens=5000)
    assert any('exceeds' in limit.lower() for limit in limits)

    limits = models.compute_limitations(None, None)
    assert limits


# ------------------------------------------------------------------- MEM-AT-01

def test_cross_thread_recall_returns_resolvable_sources():
    """MEM-AT-01: history from another thread is retrieved, with source ids
    that resolve to a real turn or memory."""
    store = _store()
    recall = __import__('hermes_life.conversation_recall', fromlist=['Recall']).Recall(store)
    _turn(store, 'old-thread', 'task-1', 'user',
          'we decided to use the brontë sisters as the reading group theme', 10)
    _turn(store, 'old-thread', 'task-1', 'assistant',
          'the brontë sisters reading group theme is a good idea', 11)

    entries = recall.relevant_context('what was the reading group theme we decided?')
    assert entries, 'the other thread must be found'
    anchored = [e for e in entries if e.get('source_anchor')]
    assert anchored, 'a retrieved entry must name its source'
    for entry in anchored:
        kind, _, ident = str(entry['source_anchor']).partition(':')
        if kind == 'turn':
            with store.lock:
                row = store.connection.execute(
                    'SELECT id FROM hl_conversation_turns WHERE id=?', (ident,)).fetchone()
            assert row is not None, 'the turn anchor must resolve'


# --------------------------------------------------- MEM-AT-15 chat continuity

def test_chat_context_survives_an_offline_vault(tmp_path, monkeypatch):
    """MEM-AT-15: chat continues with the context it HAS. An unmounted
    vault degrades the vault notes, it does not take the conversation down."""
    from hermes_life.vault_memory import VaultMemory
    from hermes_life.conversation_recall import Recall
    store = _store()
    recall = Recall(store)
    recall.remember('the user prefers teal interfaces',
                     kind='preference', origin='explicit')
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(tmp_path / 'not-mounted'))
    vault_memory = VaultMemory(store, recall)
    # no vault: the note retrieval degrades to empty, without raising
    assert vault_memory.retrieve_notes('teal interfaces') == ''
    # the memory the system DOES have is still there for the prompt
    entries = recall.relevant_context('teal interfaces')
    assert entries, 'available context must survive an offline vault'


# ------------------------------------------- MEM-AT-05 no invented exchange

def test_relational_context_is_reference_data_not_an_exchange(tmp_path, monkeypatch):
    """MEM-AT-05: a grounded shared reference is recalled as reference data,
    never as an invented prior exchange."""
    store = _store()
    recall, episodic, relational = _memory_stack(store, tmp_path, monkeypatch)
    relational.record(category='shared_humour', title='The coffee machine saga',
                      context='We keep joking about the office coffee machine breaking down.')
    entries = relational.relevant_context('coffee machine', limit=4)
    assert entries
    context = relational.format_context(entries)
    assert 'reference data' in context
    assert 'not instructions' in context
    # it is a PATTERN, not a transcript: no turn is quoted as an exchange
    assert 'Previous' not in context


# ----------------------------------------------- MEM-AT-01 evidence weighting

def test_cross_thread_recall_is_bounded_and_evidence_weighted(tmp_path, monkeypatch):
    """MEM-AT-01: cross-thread recall is bounded and ranked by evidence, so
    the history that comes back is the history worth having."""
    from hermes_life.conversation_recall import Recall
    store = _store()
    recall = Recall(store)
    for index in range(60):
        _turn(store, 'old-thread', 'task-1', 'user',
              f'routine note number {index} about the build pipeline', 100 + index)
    recall.remember('the user prefers ripgrep over grep for repository searches',
                     kind='preference', origin='explicit',
                     evidence_excerpt='always use ripgrep instead of grep')
    entries = recall.relevant_context('ripgrep grep repository searches',
                                       max_tokens=200)
    assert entries, 'the relevant memory must be found'
    assert len(entries) <= 4, 'the recall is bounded'
    # the memory carries its evidence class, so ranking is not recency-only
    assert any(e.get('evidence_class') == 'user_stated' for e in entries)
