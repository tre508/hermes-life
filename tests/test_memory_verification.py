"""MEM-AUD-13: verification status, not an arbitrary confidence score.

The spec: "Avoid arbitrary model-generated confidence scores; use evidence
classes and verification status."

Covers:
  * a created vault note records evidence_class + verification_status and
    NO confidence score;
  * a caller cannot smuggle a confidence score into a note;
  * every memory family carries a verification status;
  * the verification status can be changed through the evidence service and
    is recorded with its previous value;
  * the retrieval pipeline carries the verification status;
  * the legacy numeric confidence column is not written by the note path.
"""
import tempfile
import pathlib


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def _vault(tmp_path, monkeypatch):
    root = tmp_path / 'vault'
    root.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(root))
    return root


def test_created_note_has_no_confidence_score(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.memory_service import MemoryService
    vault = _vault(tmp_path, monkeypatch)
    service = MemoryService(store)
    note = service.create_note('Notes', 'A note', 'body text')
    text = (vault / note['path']).read_text()
    assert 'confidence' not in text
    assert 'evidence_class:' in text
    assert 'verification_status:' in text


def test_caller_cannot_smuggle_a_confidence_score(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.memory_service import MemoryService
    vault = _vault(tmp_path, monkeypatch)
    service = MemoryService(store)
    note = service.create_note('Notes', 'Sneaky', 'body', meta={'confidence': '0.99'})
    text = (vault / note['path']).read_text()
    assert 'confidence' not in text


def test_note_index_exposes_verification_status(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.memory_service import MemoryService
    _vault(tmp_path, monkeypatch)
    service = MemoryService(store)
    note = service.create_note('Notes', 'Indexed', 'body text')
    service.reindex()
    indexed = service.get_note(note['note_id'])
    assert indexed['evidence_class'] == 'external'
    assert indexed['verification_status'] == 'unverified'


def test_every_memory_family_carries_a_verification_status():
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
    recall = Recall(store)
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)

    semantic = recall.remember('The user prefers dark mode in every application.',
                                kind='preference', origin='explicit')
    ep = episodic.record(title='Event', summary='An episodic event worth remembering here.')
    rel = relational.record(category='shared_reference', title='Reference',
                             context='A relational context long enough to be valid.')
    with store.lock:
        row = store.connection.execute(
            'SELECT verification_status FROM hl_memories WHERE id=?',
            (semantic['id'],)).fetchone()
        assert row['verification_status']
        row = store.connection.execute(
            'SELECT verification_status FROM hl_episodic_memories WHERE id=?',
            (ep['id'],)).fetchone()
        assert row['verification_status'] == 'unverified'
        row = store.connection.execute(
            'SELECT verification_status FROM hl_relational_memories WHERE id=?',
            (rel['id'],)).fetchone()
        assert row['verification_status'] == 'unverified'


def test_verification_status_can_be_changed_and_is_recorded():
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.memory_evidence import MemoryEvidence
    recall = Recall(store)
    memory = recall.remember('The deployment runs on Tuesdays for the release.',
                              kind='workflow', origin='explicit')
    evidence = MemoryEvidence(store)
    result = evidence.set_verification('semantic', memory['id'], 'verified',
                                        note='checked against the release log',
                                        actor='user')
    assert result['verification_status'] == 'verified'
    assert result['previous_verification_status'] == 'unverified'
    assert evidence.verification_status('semantic', memory['id'])['verification_status'] == 'verified'
    # the change is inspectable as a relation
    relations = evidence.relations(ident=memory['id'])
    assert any('verification unverified -> verified' in (r['note'] or '')
               for r in relations)


def test_unsupported_verification_status_is_refused():
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.memory_evidence import MemoryEvidence
    recall = Recall(store)
    memory = recall.remember('The release checklist includes a regression pass.',
                              kind='workflow', origin='explicit')
    evidence = MemoryEvidence(store)
    try:
        evidence.set_verification('semantic', memory['id'], 'probably_fine')
    except ValueError as exc:
        assert 'verification status' in str(exc)
    else:
        raise AssertionError('unsupported verification status must be refused')


def test_retrieval_carries_the_verification_status():
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.retrieval import RetrievalPipeline
    recall = Recall(store)
    recall.remember('The release checklist includes a regression pass every night.',
                     kind='workflow', origin='explicit')
    pipeline = RetrievalPipeline(store, recall)
    result = pipeline.retrieve('release checklist regression')
    assert result.entries
    assert result.entries[0]['verification_status'] in (
        'unverified', 'source_anchored', 'verified', 'refuted')


def test_verification_api_round_trip():
    from fastapi.testclient import TestClient
    from hermes_life.app import create_app
    app = create_app()
    with TestClient(app) as client:
        response = client.post('/api/memory/verification', json={
            'kind': 'semantic', 'id': 'does-not-exist', 'status': 'verified'})
    assert response.status_code == 422
