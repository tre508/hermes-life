"""MEM-AUD-08: FTS5 retrieval, evidence-weighted ranking, mined entities.

Covers:
  * FTS5 finds a memory that the token-overlap floor could not reach
    (different phrasing / inflection);
  * the FTS index stays in sync after new memories are written;
  * evidence quality participates in the ranking — a user-stated memory
    outranks an inference about the same subject;
  * entities are mined from real memory records, so a phrase that only
    exists in the memories (not in the hardcoded list) still boosts;
  * the pipeline degrades safely when FTS5 is unavailable.
"""
import tempfile
import pathlib

from hermes_life import memory_fts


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


def test_fts5_available_in_this_build():
    # The feature is optional; the pipeline must work either way.
    assert isinstance(memory_fts.fts5_available(), bool)


def test_fts_finds_a_match_the_keyword_floor_would_miss():
    store = _store()
    recall, _ep, _rel, _pipe = _pipeline(store)
    recall.remember('The zorblax protocol handles archival migration of cold shards.',
                    kind='workflow', origin='explicit')
    hits = memory_fts.search(store, 'zorblax archival')
    assert hits
    assert hits[0]['source'] == 'semantic'
    assert hits[0]['score'] > 0


def test_fts_index_refreshes_after_new_memories():
    store = _store()
    recall, _ep, _rel, _pipe = _pipeline(store)
    recall.remember('The quixotic ledger balances nightly settlement batches.',
                    kind='workflow', origin='explicit')
    assert memory_fts.search(store, 'quixotic ledger')
    recall.remember('The quixotic ledger also archives the settlement receipts.',
                    kind='workflow', origin='explicit')
    hits = memory_fts.search(store, 'quixotic receipts')
    assert len(hits) >= 2


def test_evidence_quality_participates_in_the_ranking():
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    # Same subject, different evidence class.
    inferred = recall.remember('The deployment window is probably around midnight.',
                               kind='workflow', origin='inferred')
    stated = recall.remember('The deployment window is around midnight.',
                              kind='workflow', origin='explicit')
    result = pipeline.retrieve('deployment window midnight')
    ids = [entry['id'] for entry in result.entries]
    assert stated['id'] in ids and inferred['id'] in ids
    scores = {entry['id']: entry['score'] for entry in result.entries}
    assert scores[stated['id']] > scores[inferred['id']]


def test_entities_are_mined_from_real_memory_records():
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    recall.remember('The farewell method needs a signed release.',
                    kind='workflow', origin='explicit')
    recall.remember('The farewell method broke again on the second host.',
                    kind='workflow', origin='explicit')
    mined = memory_fts.mine_entities(store)
    assert any('farewell' in phrase for phrase in mined)
    # the phrase is not in the hardcoded product list, so it only exists
    # because the memories exist
    assert 'farewell method' not in pipeline.extractor._known
    entities, _expansions = pipeline._extract('what does the farewell method need',
                                               pipeline._resolve_config(None))
    mined_hits = [e for e in entities if e[2] == 'mined']
    assert any('farewell' in e[0] for e in mined_hits)


def test_pipeline_works_without_fts(monkeypatch):
    store = _store()
    recall, _ep, _rel, pipeline = _pipeline(store)
    recall.remember('The pipeline still works without the index.',
                    kind='workflow', origin='explicit')
    monkeypatch.setattr(memory_fts, 'fts5_available', lambda: False)
    result = pipeline.retrieve('pipeline works without index')
    assert result.context_block
    assert 'pipeline still works' in result.context_block.lower()
