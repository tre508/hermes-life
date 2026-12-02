"""MEM-AUD-05 (memory-and-identity.md §5.1, §5.2, §7): evidence classes,
unresolved contradictions, memory relations, source anchors, and supersede
rationale that is actually persisted.

Covered:
- semantic memories classify themselves by how they are known (user_stated vs
  inference) and never guess a class they do not have;
- episodic/relational memories carry an evidence class;
- a contradiction is marked DISPUTED on both sides with a 'contradicts'
  relation — nothing is auto-resolved;
- a dispute can be resolved only with a reason;
- relations (supports / supersedes / contradicts / related) are recorded and
  inspectable;
- source anchors record the message a memory came from with its excerpt;
- superseding a memory REQUIRES a rationale and persists it (the old paths
  accepted a rationale and dropped it);
- retrieval injects the evidence class and a dispute marker, so a disputed
  claim never reaches the model as established fact.
"""
from hermes_life.conversation_recall import Recall
from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
from hermes_life.memory_evidence import MemoryEvidence, contradicts
from hermes_life.schema import migrate
from hermes_life.store import Store


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def test_evidence_columns_exist(tmp_path):
    store = seeded(tmp_path / 'life.db')
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in store.connection.execute(f'PRAGMA table_info({table})')}
        assert 'evidence_class' in columns, table
        assert 'dispute_state' in columns, table


def test_semantic_memory_classifies_its_evidence(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    explicit = recall.remember('The user always wants the root cause first.',
                                kind='preference', origin='explicit',
                                evidence_excerpt='always want the root cause first')
    inferred = recall.remember('The user might prefer shorter answers.',
                               kind='preference', origin='inferred')
    evidence = MemoryEvidence(store)
    assert evidence.evidence_class('semantic', explicit['id']) == 'user_stated'
    assert evidence.evidence_class('semantic', inferred['id']) == 'inference'


def test_episodic_and_relational_carry_an_evidence_class(tmp_path, monkeypatch):
    store = seeded(tmp_path / 'life.db')
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    ep = episodic.record(title='Greeting', summary='We discussed the greeting method.',
                         kind='significant_conversation')
    rel = relational.record(category='shared_reference', title='Shared greeting',
                             context='We keep referencing the same greeting pattern.')
    evidence = MemoryEvidence(store)
    assert evidence.evidence_class('episodic', ep['id']) == 'observed'
    assert evidence.evidence_class('relational', rel['id']) == 'observed'


def test_contradiction_marks_both_sides_disputed(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    first = recall.remember('The build pipeline uses isolated candidate workspaces.',
                             kind='workflow', origin='explicit')
    second = recall.remember('The build pipeline does not use isolated candidate workspaces.',
                              kind='workflow', origin='explicit')
    evidence = MemoryEvidence(store)
    assert evidence.dispute_state('semantic', first['id'])['dispute_state'] == 'disputed'
    assert evidence.dispute_state('semantic', second['id'])['dispute_state'] == 'disputed'
    relations = evidence.relations(ident=first['id'])
    assert any(r['relation'] == 'contradicts' for r in relations)
    # Both memories remain — a dispute never deletes or resolves.
    with store.lock:
        rows = {r['id']: r['status'] for r in store.connection.execute(
            'SELECT id,status FROM hl_memories')}
    assert rows[first['id']] == 'active'
    assert rows[second['id']] == 'active'


def test_contradiction_signal_is_conservative():
    assert contradicts('the pipeline uses isolated workspaces',
                       'the pipeline does not use isolated workspaces')
    assert not contradicts('the pipeline uses isolated workspaces',
                           'the pipeline uses isolated workspaces')
    assert not contradicts('completely different subject matter here',
                           'nothing alike at all')


def test_dispute_resolution_requires_a_reason(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    row = recall.remember('The deployment runs on the worker host.',
                           kind='workflow', origin='explicit')
    evidence = MemoryEvidence(store)
    evidence.mark_disputed('semantic', row['id'], 'conflicting report')
    try:
        evidence.resolve_dispute('semantic', row['id'], reason='')
    except ValueError:
        pass
    else:
        raise AssertionError('resolving a dispute without a reason must fail')
    resolved = evidence.resolve_dispute('semantic', row['id'], reason='checked the host')
    assert resolved['dispute_state'] == 'resolved'


def test_relations_are_recorded_and_inspectable(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    a = recall.remember('The worker uses a dedicated environment.', kind='workflow',
                         origin='explicit')
    b = recall.remember('The worker reports its verification results.', kind='workflow',
                         origin='explicit')
    evidence = MemoryEvidence(store)
    evidence.link('semantic', a['id'], 'semantic', b['id'], relation='supports',
                  note='the report backs the environment claim')
    relations = evidence.relations(ident=a['id'])
    assert any(r['relation'] == 'supports' and r['to_id'] == b['id'] for r in relations)


def test_source_anchors_record_the_message_and_excerpt(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    row = recall.remember('The user prefers dark mode.', kind='preference',
                           origin='explicit', turn_id=42,
                           evidence_excerpt='I prefer dark mode')
    evidence = MemoryEvidence(store)
    sources = evidence.sources('semantic', row['id'])
    assert any(s['source_kind'] == 'message' and s['source_id'] == '42'
               and s['excerpt'] == 'I prefer dark mode' for s in sources)


def test_supersede_requires_and_persists_the_rationale(tmp_path, monkeypatch):
    store = seeded(tmp_path / 'life.db')
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    episodic = EpisodicMemory(store)
    old = episodic.record(title='Old note', summary='We decided the old approach was fine.',
                          kind='significant_conversation')
    new = episodic.record(title='New note', summary='We decided the new approach is better.',
                          kind='significant_conversation')
    try:
        episodic.supersede(old['id'], new['id'])
    except ValueError:
        pass
    else:
        raise AssertionError('superseding without a rationale must fail')
    result = episodic.supersede(old['id'], new['id'], rationale='same event, newer wording')
    assert result['status'] == 'superseded'
    evidence = MemoryEvidence(store)
    relations = evidence.relations(ident=new['id'])
    supersedes = [r for r in relations if r['relation'] == 'supersedes']
    assert supersedes and 'same event, newer wording' in (supersedes[0]['note'] or '')


def test_consolidation_supersede_persists_the_rationale(tmp_path):
    from hermes_life.consolidation import MemoryConsolidation
    store = seeded(tmp_path / 'life.db')
    consolidation = MemoryConsolidation(store)
    old_id = 'old-mem'
    new_id = 'new-mem'
    with store.lock:
        store.connection.execute(
            """INSERT INTO hl_episodic_memories
               (id,conversation_id,title,summary,context,significance,kind,
                retrieval_triggers,emotional_context,source_turn_id,status,
                created_at,significant_at,updated_at,user_scope,project_scope,
                evidence_class,dispute_state)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (old_id, 'c1', 'Old', 'The old memory text about greetings here.',
             None, None, 'significant_conversation', '[]', None, None, 'active',
             '1', '1', '1', 'default', None, 'observed', 'none'))
        store.connection.commit()
    consolidation._supersede_episodic(old_id, new_id, 'Consolidation: merged duplicate')
    evidence = MemoryEvidence(store)
    relations = evidence.relations(ident=old_id)
    assert any(r['relation'] == 'supersedes' and 'merged duplicate' in (r['note'] or '')
               for r in relations)


def test_retrieval_marks_disputed_memories(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    row = recall.remember('The worker uses a dedicated environment.', kind='workflow',
                           origin='explicit')
    evidence = MemoryEvidence(store)
    evidence.mark_disputed('semantic', row['id'], 'conflicting report')
    context = recall.retrieve('worker dedicated environment')
    assert 'DISPUTED' in context
    assert 'do not treat as established' in context
