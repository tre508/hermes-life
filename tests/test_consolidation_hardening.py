"""MEM-AUD-09: consolidation must not merge distinct memories.

Covers:
  * a brand-new memory is not eligible for consolidation (MIN_AGE_DAYS was
    declared and never referenced);
  * similarity alone is a CANDIDATE match, not proof — without corroboration
    (time proximity or shared triggers) nothing is merged;
  * an explicit correction wins over the older record;
  * the thresholds are configurable settings, not constants;
  * the supersede rationale is persisted (MEM-AUD-05 invariant kept).
"""
import tempfile
import pathlib
from datetime import datetime, timedelta, timezone


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def _days_ago(days):
    stamp = datetime.now(timezone.utc) - timedelta(days=days)
    return stamp.isoformat()


def _episodic(store, summary, created_at, triggers=None, title='Event'):
    from hermes_life.extended_memory import EpisodicMemory
    episodic = EpisodicMemory(store)
    ident = episodic.record(
        title=title,
        summary=summary,
        kind='significant_conversation',
        retrieval_triggers=triggers or ['shared', 'topic'],
        significant_at=created_at)['id']
    with store.lock:
        store.connection.execute(
            'UPDATE hl_episodic_memories SET created_at=? WHERE id=?',
            (created_at, ident))
        store.connection.commit()
    return ident


def test_new_memories_are_not_eligible_for_consolidation():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    now_stamp = _days_ago(0)
    _episodic(store, 'The deployment pipeline rebuilds the candidate workspace.', now_stamp)
    _episodic(store, 'The deployment pipeline rebuilds the candidate workspace.', now_stamp)
    consolidation = MemoryConsolidation(store)
    result = consolidation._consolidate_episodic()
    assert result['actioned'] == 0


def test_similarity_without_corroboration_does_not_merge():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    # Same vocabulary, but 400 days apart and no shared triggers: two
    # different events that happen to share words.
    _episodic(store, 'The greeting method failed during the release window.',
              _days_ago(400), triggers=['greeting'])
    _episodic(store, 'The greeting method failed during the release window.',
              _days_ago(5), triggers=['greeting'])
    consolidation = MemoryConsolidation(store)
    result = consolidation._consolidate_episodic()
    assert result['actioned'] == 0
    assert any(d['action'] == 'candidate_only' for d in result['details'])


def test_corroborated_duplicates_are_merged():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    _episodic(store, 'The candidate workspace rebuild takes eleven minutes.',
              _days_ago(30), triggers=['candidate', 'workspace'])
    _episodic(store, 'The candidate workspace rebuild takes eleven minutes.',
              _days_ago(29), triggers=['candidate', 'workspace'])
    consolidation = MemoryConsolidation(store)
    result = consolidation._consolidate_episodic()
    assert result['actioned'] == 1
    detail = result['details'][0]
    assert detail['action'] == 'superseded'
    assert detail['kept'] != detail['removed']


def test_explicit_correction_wins_over_the_older_record():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    older = _episodic(store, 'The worker deploys on Fridays during the release window.',
                      _days_ago(30), triggers=['worker', 'friday'])
    newer = _episodic(store, 'The worker deploys on Fridays during the release window.',
                      _days_ago(29), triggers=['worker', 'friday'])
    # the user corrected the OLDER record — it must survive
    with store.lock:
        store.connection.execute(
            "INSERT INTO hl_memory_corrections"
            "(memory_id,action,actor,rationale,new_memory_id,created_at)"
            " VALUES (?,'supersede','user','the corrected version',?,?)",
            (older, newer, datetime.now(timezone.utc).isoformat()))
        store.connection.commit()
    consolidation = MemoryConsolidation(store)
    result = consolidation._consolidate_episodic()
    assert result['actioned'] == 1
    detail = result['details'][0]
    assert detail['kept'] == older
    assert detail['removed'] == newer


def test_thresholds_are_configurable_settings():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    consolidation = MemoryConsolidation(store)
    settings = consolidation.settings()
    assert settings['episodic_similarity_threshold'] >= 0.55
    assert settings['min_age_days'] >= 1
    updated = consolidation.configure(
        True, episodic_similarity_threshold=0.95, min_age_days=7,
        require_corroboration=0)
    assert updated['episodic_similarity_threshold'] == 0.95
    assert updated['min_age_days'] == 7
    assert updated['require_corroboration'] is False
    with pytest.raises(ValueError):
        consolidation.configure(True, episodic_similarity_threshold=5.0)


def test_merge_persists_the_rationale():
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    from hermes_life.memory_evidence import MemoryEvidence
    _episodic(store, 'The candidate workspace rebuild takes eleven minutes.',
              _days_ago(30), triggers=['candidate', 'workspace'])
    _episodic(store, 'The candidate workspace rebuild takes eleven minutes.',
              _days_ago(29), triggers=['candidate', 'workspace'])
    consolidation = MemoryConsolidation(store)
    result = consolidation._consolidate_episodic()
    detail = result['details'][0]
    relations = MemoryEvidence(store).relations(ident=detail['removed'])
    assert any(r['relation'] == 'supersedes' for r in relations)


import pytest  # noqa: E402  (used by test_thresholds_are_configurable_settings)
