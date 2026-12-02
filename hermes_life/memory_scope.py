"""Memory scoping: user scope + optional project scope (MEM-AUD-04).

memory-and-identity.md §2 and §7 require every memory record to carry a user
scope and an optional project scope; §5.3.5 requires retrieval to enforce those
scopes BEFORE anything reaches the model context.

Before this module, memory rows had no scope at all and every retrieval path
scanned the whole table — so a project-scoped memory could enter an unrelated
conversation's prompt, and the project's own knowledge was indistinguishable
from the user's general knowledge.

Model:
  * user_scope     — who the memory belongs to ('default' for this single-user
                     install). Always present.
  * project_scope  — optional project name. NULL means "user-global" (the
                     memory belongs to the user, not to one project).

Visibility rules enforced here:
  * a memory in project P is visible when the request is scoped to P;
  * a user-global memory (project_scope NULL) is visible in every request of
    that user;
  * a memory of another project is NEVER visible;
  * a memory of another user is NEVER visible.
"""

DEFAULT_USER_SCOPE = 'default'


def user_scope() -> str:
    """The active user scope. Single-user install: 'default'."""
    return DEFAULT_USER_SCOPE


def scope_clause(project_scope=None, alias=''):
    """SQL fragment + params restricting a query to the visible scopes.

    Returns (sql, params). With no project scope, only user-global memories
    are visible — a project-scoped memory does not leak into general context.
    """
    prefix = f'{alias}.' if alias else ''
    if project_scope:
        sql = (f"({prefix}user_scope = ? AND ({prefix}project_scope IS NULL "
               f"OR {prefix}project_scope = ?))")
        params = [user_scope(), project_scope]
    else:
        sql = f"({prefix}user_scope = ? AND {prefix}project_scope IS NULL)"
        params = [user_scope()]
    return sql, params


def _tables_exist(store, *names):
    """Guard scope lookups against minimal/fixture databases."""
    with store.lock:
        found = {r[0] for r in store.connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
    return all(name in found for name in names)


def project_for_task(store, task_id):
    """The project a task belongs to, resolved through the work graph.

    goals.task_id -> project_milestones.goal_id -> project_name. Returns None
    when the task is not part of a project (a plain chat task), which means
    its memories are user-global.
    """
    if not task_id:
        return None
    if not _tables_exist(store, 'goals', 'project_milestones'):
        return None
    with store.lock:
        row = store.connection.execute(
            """SELECT pm.project_name FROM goals g
               JOIN project_milestones pm ON pm.goal_id = g.id
               WHERE g.task_id = ? LIMIT 1""", (task_id,)).fetchone()
    return row['project_name'] if row else None


def project_for_conversation(store, conversation_id):
    """The project a conversation's work belongs to (user-global when none)."""
    if not conversation_id:
        return None
    if not _tables_exist(store, 'hl_conversation_turns', 'goals', 'project_milestones'):
        return None
    with store.lock:
        row = store.connection.execute(
            """SELECT pm.project_name FROM hl_conversation_turns t
               JOIN goals g ON g.task_id = t.task_id
               JOIN project_milestones pm ON pm.goal_id = g.id
               WHERE t.conversation_id = ? LIMIT 1""", (conversation_id,)).fetchone()
    return row['project_name'] if row else None


def stamp_scope(store, table, ident, user_scope_value=None, project_scope=None):
    """Stamp scope columns on a stored memory row."""
    with store.lock:
        columns = {r[1] for r in store.connection.execute(f'PRAGMA table_info({table})')}
        sets = []
        params = []
        if 'user_scope' in columns:
            sets.append('user_scope=?')
            params.append(user_scope_value or user_scope())
        if 'project_scope' in columns:
            sets.append('project_scope=?')
            params.append(project_scope)
        if not sets:
            return False
        params.append(ident)
        store.connection.execute(
            f"UPDATE {table} SET {','.join(sets)} WHERE id=?", params)
        store.connection.commit()
    return True


def scope_columns(store, table):
    """The scope columns a table actually has.

    Older databases (and minimal fixtures) may not carry the scope columns
    yet; writes must degrade to the unscoped form rather than fail.
    """
    try:
        with store.lock:
            columns = {r[1] for r in store.connection.execute(f'PRAGMA table_info({table})')}
    except Exception:
        return {}
    return {name: ('user_scope' if name == 'user_scope' else 'project_scope')
            for name in ('user_scope', 'project_scope') if name in columns}


def scope_values(store, table, project_scope=None):
    """Values matching scope_columns(), or {} when the table has no scope."""
    names = scope_columns(store, table)
    values = {}
    if 'user_scope' in names:
        values['user_scope'] = user_scope()
    if 'project_scope' in names:
        values['project_scope'] = project_scope
    return values
