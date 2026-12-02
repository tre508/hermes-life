"""MEM-AUD-04 (memory-and-identity.md §2/§5.3.5/§7): every memory record
carries a user scope and an optional project scope, and retrieval enforces
those scopes before anything reaches the model context.

Covered:
- semantic/episodic/relational records store scope columns;
- a project-scoped memory is visible inside its project and invisible outside;
- a user-global memory is visible in every context;
- another user's memory is never visible;
- the retrieval pipeline (all layers) honours the scope;
- scope is resolved from the real work graph (goal -> milestone -> project);
- the memory-control search is scope-aware.
"""
import json

from hermes_life.conversation_recall import Recall
from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
from hermes_life.memory_controls import MemoryControls
from hermes_life.memory_scope import project_for_task, scope_clause, user_scope
from hermes_life.schema import migrate
from hermes_life.store import Store


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def test_scope_columns_exist_on_every_memory_family(tmp_path):
    store = seeded(tmp_path / 'life.db')
    for table in ('hl_memories', 'hl_episodic_memories', 'hl_relational_memories'):
        columns = {r[1] for r in store.connection.execute(f'PRAGMA table_info({table})')}
        assert 'user_scope' in columns, table
        assert 'project_scope' in columns, table


def test_semantic_memory_is_scoped_and_respects_the_scope(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    global_row = recall.remember('The user prefers dark mode everywhere.',
                                 kind='preference', origin='explicit')
    project_row = recall.remember('The worker project requires isolated builds.',
                                  kind='workflow', origin='explicit',
                                  project_scope='worker-project')
    with store.lock:
        rows = {r['id']: r for r in store.connection.execute(
            'SELECT id,user_scope,project_scope FROM hl_memories')}
    assert rows[global_row['id']]['user_scope'] == user_scope()
    assert rows[global_row['id']]['project_scope'] is None
    assert rows[project_row['id']]['project_scope'] == 'worker-project'

    # Inside the project: the project's memory is retrieved.
    inside = recall.relevant_context('worker project requires isolated builds',
                                      project_scope='worker-project')
    assert project_row['id'] in {e['memory_id'] for e in inside}

    # Outside it: the project-scoped memory is NOT retrieved.
    outside = recall.relevant_context('worker project requires isolated builds')
    assert project_row['id'] not in {e['memory_id'] for e in outside}

    # In another project: the other project's memory is invisible.
    other = recall.relevant_context('worker project requires isolated builds',
                                    project_scope='other-project')
    assert project_row['id'] not in {e['memory_id'] for e in other}

    # A user-global memory stays visible in every context (when it matches).
    assert global_row['id'] in {e['memory_id'] for e in
                                 recall.relevant_context('dark mode everywhere')}
    assert global_row['id'] in {e['memory_id'] for e in
                                 recall.relevant_context('dark mode everywhere',
                                                         project_scope='worker-project')}


def test_another_users_memory_is_never_visible(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    row = recall.remember('A memory belonging to somebody else.', kind='preference')
    with store.lock:
        store.connection.execute(
            "UPDATE hl_memories SET user_scope='other-user' WHERE id=?", (row['id'],))
        store.connection.commit()
    entries = recall.relevant_context('memory belonging to somebody else')
    assert row['id'] not in {e['memory_id'] for e in entries}


def test_episodic_and_relational_retrieval_respect_scope(tmp_path, monkeypatch):
    store = seeded(tmp_path / 'life.db')
    vault = tmp_path / 'vault'
    vault.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(vault))
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    ep_global = episodic.record(title='General greeting', summary='We talked about greetings in general.',
                                kind='significant_conversation')
    ep_project = episodic.record(title='Worker build', summary='The worker project build failed twice.',
                                 kind='significant_conversation', project_scope='worker-project')
    rel_global = relational.record(category='shared_reference', title='General shared reference',
                                    context='We keep referencing the same general pattern here.')
    rel_project = relational.record(category='shared_reference', title='Worker shared reference',
                                     context='We keep referencing the worker project pattern here.',
                                     project_scope='worker-project')

    inside_ep = {e[1]['id'] for e in episodic.relevant_context('worker project build failed',
                                                              project_scope='worker-project')}
    assert ep_project['id'] in inside_ep
    outside_ep = {e[1]['id'] for e in episodic.relevant_context('worker project build failed')}
    assert ep_project['id'] not in outside_ep
    # A user-global memory stays visible inside the project context.
    assert ep_global['id'] in {e[1]['id'] for e in
                                episodic.relevant_context('talked about greetings in general',
                                                          project_scope='worker-project')}

    inside_rel = {e[1]['id'] for e in relational.relevant_context('worker project pattern',
                                                                  project_scope='worker-project')}
    assert rel_project['id'] in inside_rel
    outside_rel = {e[1]['id'] for e in relational.relevant_context('worker project pattern')}
    assert rel_project['id'] not in outside_rel
    assert rel_global['id'] in {e[1]['id'] for e in
                                 relational.relevant_context('referencing the same general pattern',
                                                            project_scope='worker-project')}


def test_project_scope_resolves_through_the_work_graph(tmp_path):
    store = seeded(tmp_path / 'life.db')
    with store.lock:
        db = store.connection
        db.execute("INSERT INTO goals (id,title,prompt,state,priority,created_at,updated_at,task_id)"
                   " VALUES ('g1','Goal','p','active',50,'1','1','t1')")
        db.execute("INSERT INTO project_milestones (id,project_name,title,prompt,order_index,"
                   "state,created_at,updated_at) VALUES"
                   " ('m1','worker-project','Milestone','p',1,'ready','1','1')")
        db.execute("UPDATE project_milestones SET goal_id='g1' WHERE id='m1'")
        db.commit()
    assert project_for_task(store, 't1') == 'worker-project'
    assert project_for_task(store, 'unknown-task') is None


def test_retrieval_pipeline_honours_the_scope(tmp_path):
    from hermes_life.retrieval import RetrievalPipeline
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    episodic = EpisodicMemory(store)
    relational = RelationalMemory(store)
    row = recall.remember('The worker project keeps failing its isolated build.',
                           kind='workflow', project_scope='worker-project')
    pipeline = RetrievalPipeline(store, recall=recall, episodic_memory=episodic,
                                  relational_memory=relational)
    inside = pipeline.retrieve('worker project isolated build', project_scope='worker-project')
    assert row['id'] in inside.entry_ids
    outside = pipeline.retrieve('worker project isolated build')
    assert row['id'] not in outside.entry_ids


def test_control_search_is_scope_aware(tmp_path):
    store = seeded(tmp_path / 'life.db')
    recall = Recall(store)
    row = recall.remember('Worker project isolated build policy.', kind='workflow',
                           project_scope='worker-project')
    controls = MemoryControls(store)
    inside = controls.search('isolated build', project_scope='worker-project')
    assert any(r['id'] == row['id'] for r in inside)
    outside = controls.search('isolated build')
    assert not any(r['id'] == row['id'] for r in outside)


def test_scope_clause_shapes():
    sql, params = scope_clause(None)
    assert 'user_scope = ?' in sql and 'project_scope IS NULL' in sql
    assert params == [user_scope()]
    sql, params = scope_clause('p1')
    assert 'project_scope = ?' in sql and params == [user_scope(), 'p1']
