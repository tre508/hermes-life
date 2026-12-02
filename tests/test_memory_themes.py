"""MEM-AUD-10: recurring themes must be durable, linked knowledge — not noise.

Covers:
  * a single generic word shared by many memories is NOT a theme;
  * a recurring PHRASE across distinct memories IS a theme;
  * the theme is persisted (not just emitted as an event);
  * the theme is LINKED to the memories that produced it;
  * exactly ONE event fires per pass, and its payload matches the
    observations (the old pass fired once per kind while the observation
    list kept accumulating across kinds);
  * the theme record carries a concise summary with provenance.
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


def _episodic(store, title, summary, triggers=None):
    from hermes_life.extended_memory import EpisodicMemory
    episodic = EpisodicMemory(store)
    return episodic.record(
        title=title,
        summary=summary,
        kind='significant_conversation',
        retrieval_triggers=triggers or [])['id']


def test_generic_vocabulary_is_not_a_theme():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    for index in range(4):
        _episodic(store, f'Project update {index}',
                  'The project testing worker project update arrived today.',
                  triggers=['project'])
    consolidation = MemoryConsolidation(store)
    result = consolidation._identify_recurring_themes()
    themes = [o['theme'] for o in result['observations']]
    assert 'project' not in themes
    assert 'testing' not in themes


def test_recurring_phrase_is_detected_persisted_and_linked():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    from hermes_life.memory_evidence import MemoryEvidence
    ids = []
    for index in range(3):
        ids.append(_episodic(
            store, f'Farewell method session {index}',
            'During the farewell method session the candidate workspace was rebuilt from scratch.',
            triggers=['farewell', 'method']))
    consolidation = MemoryConsolidation(store)
    result = consolidation._identify_recurring_themes()
    assert result['themes_found'] >= 1
    themes = [o['theme'] for o in result['observations']]
    assert any('farewell method' in theme for theme in themes)

    # persisted
    with store.lock:
        rows = [dict(r) for r in store.connection.execute(
            'SELECT * FROM hl_memory_themes')]
    assert rows
    stored = [r for r in rows if 'farewell method' in r['theme']]
    assert stored
    assert stored[0]['occurrences'] >= 3
    assert 'farewell method' in stored[0]['summary']
    assert 'observed in' in stored[0]['summary']

    # linked to the memories that produced it
    relations = MemoryEvidence(store).relations(ident=stored[0]['id'])
    linked = {r['to_id'] for r in relations if r['relation'] == 'recurring_reference'}
    assert linked
    assert linked.issubset(set(ids))

    # the persisted memory ids are the provenance
    import json
    assert set(json.loads(stored[0]['memory_ids'])).issubset(set(ids))


def test_only_one_event_fires_per_pass():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    for index in range(3):
        _episodic(store, f'Farewell method {index}',
                  'The farewell method was applied to the candidate workspace again.',
                  triggers=['farewell', 'method'])
    consolidation = MemoryConsolidation(store)
    events = []
    original_emit = store.emit

    def capture(kind, payload, **kwargs):
        if kind == 'consolidation.themes_found':
            events.append(payload)
        return original_emit(kind, payload, **kwargs)

    setattr(store, 'emit', capture)
    try:
        result = consolidation._identify_recurring_themes()
    finally:
        setattr(store, 'emit', original_emit)
    assert len(events) == 1
    # the payload matches the observations of THIS pass
    assert events[0]['theme_count'] == result['themes_found']
    assert len(events[0]['themes']) <= 5


def test_themes_api_lists_persisted_themes():
    from fastapi.testclient import TestClient
    from hermes_life.app import create_app
    app = create_app()
    with TestClient(app) as client:
        response = client.get('/api/memory/themes')
    assert response.status_code == 200
    assert 'themes' in response.json()
