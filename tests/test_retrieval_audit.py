"""MEM-AUD-07: provenance inside the context package + a request-level
retrieval audit.

Covers:
  * the injected block carries evidence class, memory id, source anchor and
    timestamp — not just the layer name;
  * the retrieval audit records request id, identity revision, selected ids
    AND their revisions, status, timing and budget usage;
  * a dispute marker survives into the injected context;
  * the audit is readable through the API.
"""
import tempfile
import pathlib

from hermes_life.retrieval_audit import RetrievalAudit, provenance_label


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def _pipeline(store):
    from hermes_life.conversation_recall import Recall
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
    from hermes_life.retrieval import RetrievalPipeline
    recall = Recall(store)
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    return recall, episodic, relational, RetrievalPipeline(
        store, recall, episodic, relational)


def test_context_block_carries_provenance_not_just_the_layer():
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    recall.remember('The user prefers dark mode in every application they own.',
                    kind='preference', origin='explicit')
    result = pipeline.retrieve('application dark mode preference')
    assert result.context_block
    assert 'Semantic' in result.context_block
    # provenance: evidence class + memory id + source anchor
    assert 'user_stated' in result.context_block
    assert 'id=' in result.context_block
    # the selected entry carries the provenance fields
    entry = result.entries[0]
    assert entry['evidence_class'] == 'user_stated'
    assert entry['id']
    assert entry['revision']


def test_provenance_label_helper():
    label = provenance_label({'source': 'semantic', 'evidence_class': 'inference',
                               'id': 'abcdef123456', 'source_anchor': 'message:42',
                               'timestamp': '2026-01-02T03:04:05'})
    assert 'semantic:inference' in label
    assert 'id=abcdef12' in label
    assert 'source=message:42' in label
    assert 'at=2026-01-02' in label


def test_disputed_memory_is_marked_in_the_injected_context():
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    recall.remember('The release pipeline runs on the isolated candidate worker.',
                    kind='workflow', origin='explicit')
    recall.remember('The release pipeline does not run on the isolated candidate worker.',
                    kind='workflow', origin='explicit')
    result = pipeline.retrieve('release pipeline isolated candidate worker')
    assert 'DISPUTED' in result.context_block


def test_retrieval_audit_records_the_request():
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    recall.remember('The user prefers concise answers in every conversation.',
                    kind='preference', origin='explicit')
    result = pipeline.retrieve('concise answers conversation')
    audit = RetrievalAudit(store)
    record = audit.record(
        request_id='req-1', task_id='task-1', audience='chat',
        identity_revision='rev-7', prompt='concise answers conversation',
        entries=result.entries, status='ok', duration_ms=12,
        context_tokens=100, budget_total_tokens=8000)
    assert record['selected_ids']
    audits = audit.recent(task_id='task-1')
    assert len(audits) == 1
    entry = audits[0]
    assert entry['request_id'] == 'req-1'
    assert entry['identity_revision'] == 'rev-7'
    assert entry['status'] == 'ok'
    assert entry['duration_ms'] == 12
    assert entry['context_tokens'] == 100
    assert entry['budget_total_tokens'] == 8000
    assert entry['layers']
    # the selected ids AND their revisions are persisted together
    first = entry['selected_ids'][0]
    revision = entry['selected_revisions'][first]
    assert revision['revision']
    assert revision['evidence_class'] == 'user_stated'
    assert revision['source'] == 'semantic'


def test_audit_prompt_is_hashed_not_stored():
    store = _store()
    audit = RetrievalAudit(store)
    audit.record(request_id='r', prompt='a very private thought', entries=[])
    row = audit.recent()[0]
    assert row['prompt_digest']
    assert 'private' not in str(row['prompt_digest'])


def test_audit_api_exposes_records(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from hermes_life.app import create_app
    monkeypatch.setenv('HERMES_LIFE_DB', str(tmp_path / 'audit-api.db'))
    app = create_app()
    with TestClient(app) as client:
        response = client.get('/api/memory/retrieval-audit')
        assert response.status_code == 200
        body = response.json()
        assert 'audits' in body
        assert 'count' in body
