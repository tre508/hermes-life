"""FTS5 index over memory content + entity mining from real memory records
(MEM-AUD-08; memory-and-identity.md §5.3.4, §11).

Before this module, retrieval ranked memories by token-set overlap plus a
recency bonus, and "entities" came from a HARDCODED list of ~35 project
terms. Two consequences:

  * a memory that matched a query only through phrasing, inflection or a
    multi-word phrase could never be found — the keyword overlap floor
    (2-3 shared tokens) silently dropped it;
  * anything outside that hardcoded list ("that greeting bug", "the farewell
    method") got no entity boost, because the entity vocabulary was the code,
    not the memories.

Now:

  * `ensure_index()` maintains an FTS5 index over the content of every
    memory family (semantic, episodic, relational) and `search()` ranks with
    SQLite's bm25. The index is kept in sync by fingerprinting each source
    table (row count + newest update) — cheap, and it cannot drift into a
    stale index silently.
  * `mine_entities()` derives entity phrases FROM the stored memories
    themselves (phrases that appear across more than one record), so the
    vocabulary grows with the system's own memory rather than with a
    hand-written constant.

FTS5 is optional: if the SQLite build lacks it, `fts5_available()` returns
False and the pipeline falls back to the previous keyword ranking.
"""

import re
import sqlite3

#: Words that carry no entity signal when mined from memory text.
_STOPWORDS = frozenset({
    'about', 'after', 'again', 'against', 'because', 'been', 'before',
    'being', 'between', 'both', 'could', 'does', 'doing', 'done', 'down',
    'during', 'each', 'from', 'have', 'having', 'here', 'into', 'just',
    'like', 'made', 'make', 'many', 'more', 'most', 'much', 'must', 'only',
    'other', 'over', 'same', 'should', 'some', 'such', 'than', 'that',
    'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
    'through', 'under', 'until', 'very', 'were', 'what', 'when', 'where',
    'which', 'while', 'with', 'would', 'your', 'they', 'them', 'was', 'were',
    'are', 'been', 'being', 'will', 'shall', 'can', 'may', 'might', 'not',
    'and', 'for', 'but', 'you', 'our', 'its', 'his', 'her', 'him', 'she',
    'had', 'has', 'have', 'did', 'does', 'doing', 'get', 'got', 'use',
    'used', 'using', 'need', 'needs', 'new', 'now', 'one', 'two', 'way',
})

#: The three structured memory families, with their searchable columns.
SOURCES = {
    'semantic': ('hl_memories', 'content'),
    'episodic': ('hl_episodic_memories', 'summary'),
    'relational': ('hl_relational_memories', 'context'),
}

_TOKEN = re.compile(r"[a-z0-9][a-z0-9_\-']{2,}")


def fts5_available():
    """True when this SQLite build supports FTS5."""
    try:
        connection = sqlite3.connect(':memory:')
        connection.execute('CREATE VIRTUAL TABLE _probe USING fts5(x)')
        connection.close()
        return True
    except sqlite3.Error:
        return False


def _quote(term):
    return '"' + term.replace('"', '""') + '"'


def _match_expression(query, limit_terms=12):
    """Build a safe FTS5 MATCH expression from free text.

    Every term is quoted, so punctuation in a user prompt can never produce
    an FTS syntax error (and never becomes an operator).
    """
    terms = []
    for token in _TOKEN.findall(str(query or '').lower()):
        if token in _STOPWORDS or len(token) < 3:
            continue
        if token not in terms:
            terms.append(token)
        if len(terms) >= limit_terms:
            break
    if not terms:
        return None
    return ' OR '.join(f'{_quote(term)}*' for term in terms)


def ensure_index(store):
    """Create and sync the FTS5 index. Returns True when the index is usable.

    The index is rebuilt as a whole when any source table changed: FTS5
    tables do not support `DELETE ... WHERE <column>` (only rowid or a
    full-text match), so a partial delete would leave stale rows behind.
    """
    if not fts5_available():
        return False
    with store.lock:
        db = store.connection
        db.execute("""CREATE TABLE IF NOT EXISTS hl_memory_fts_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL)""")
        db.commit()
        fingerprints = {source: _fingerprint(db, table, column)
                        for source, (table, column) in SOURCES.items()}
        stored = {}
        for row in db.execute(
                "SELECT key,value FROM hl_memory_fts_meta WHERE key LIKE 'fingerprint:%'"):
            stored[row['key']] = row['value']
        current = {f'fingerprint:{source}': value
                   for source, value in fingerprints.items()}
        if stored == current and _index_exists(db):
            return True

        # Rebuild: drop and recreate, then re-insert every source.
        db.execute('DROP TABLE IF EXISTS hl_memory_fts')
        db.execute("""CREATE VIRTUAL TABLE hl_memory_fts USING fts5(
            body, memory_id UNINDEXED, source UNINDEXED,
            user_scope UNINDEXED, project_scope UNINDEXED,
            tokenize='porter unicode61')""")
        for source, (table, column) in SOURCES.items():
            columns = {r[1] for r in db.execute(f'PRAGMA table_info({table})')}
            title_column = 'title' if 'title' in columns else None
            select = f'id,{column}'
            if title_column:
                select += f',{title_column}'
            if 'user_scope' in columns and 'project_scope' in columns:
                select += ',user_scope,project_scope'
            extra = ''
            if 'status' in columns:
                extra = " AND status='active'"
            if 'suppressed_at' in columns:
                extra += ' AND suppressed_at IS NULL'
            try:
                rows = db.execute(
                    f'SELECT {select} FROM {table} WHERE 1=1{extra}').fetchall()
            except sqlite3.Error:
                continue
            for row in rows:
                body = row[column] or ''
                title = row[title_column] if title_column else ''
                user_scope = row['user_scope'] if 'user_scope' in columns else None
                project_scope = row['project_scope'] if 'project_scope' in columns else None
                db.execute(
                    'INSERT INTO hl_memory_fts (body, memory_id, source, user_scope,'
                    ' project_scope) VALUES (?,?,?,?,?)',
                    (f'{title} {body}'.strip(), row['id'], source,
                     user_scope, project_scope))
            db.execute(
                'INSERT OR REPLACE INTO hl_memory_fts_meta (key,value) VALUES (?,?)',
                (f'fingerprint:{source}', fingerprints[source]))
        db.commit()
    return True


def _index_exists(db):
    row = db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='hl_memory_fts'"
    ).fetchone()
    return row is not None


def _fingerprint(db, table, column):
    """Cheap change detector for a source table.

    Row count + newest update + total content length: a status change, an
    edit, a suppression or a scope change all move one of those, so the
    index cannot silently drift.
    """
    try:
        row = db.execute(
            f'SELECT COUNT(*) AS n, MAX(COALESCE(updated_at,created_at)) AS newest,'
            f" SUM(LENGTH(COALESCE({column}, ''))) AS size FROM {table}").fetchone()
    except sqlite3.Error:
        return 'unknown'
    return f'{row["n"]}:{row["newest"] or ""}:{row["size"] or 0}'


def search(store, query, limit=40, project_scope=None):
    """Rank memories by FTS5 bm25 relevance, WITHIN the visible scopes.

    The scope rule (MEM-AUD-04) is applied here, not after the fact: a
    project-scoped memory only matches when the request is scoped to that
    project, and a user-global memory matches everywhere.

    Returns a list of dicts: {source, id, score} where a HIGHER score means
    a better match (bm25 returns negative numbers; they are inverted here).
    """
    if not ensure_index(store):
        return []
    expression = _match_expression(query)
    if not expression:
        return []
    from . import memory_scope as scope
    scope_sql, scope_params = scope.scope_clause(project_scope)
    with store.lock:
        try:
            rows = store.connection.execute(
                f"""SELECT memory_id, source, bm25(hl_memory_fts) AS rank
                    FROM hl_memory_fts
                    WHERE hl_memory_fts MATCH ? AND {scope_sql}
                    ORDER BY rank LIMIT ?""",
                (expression, *scope_params,
                 min(max(int(limit), 1), 200))).fetchall()
        except sqlite3.Error:
            return []
    if not rows:
        return []
    # bm25 magnitudes depend on corpus size (a tiny corpus yields values
    # around 1e-6), so the hits are NORMALISED: the best match scores 1.0 and
    # the rest are relative to it. Ranking is what matters, not the unit.
    best = min(abs(float(row['rank'])) for row in rows) or 1.0
    return [{'id': row['memory_id'], 'source': row['source'],
             'score': round(abs(float(row['rank'])) / best, 4)} for row in rows]


def mine_entities(store, min_documents=2, limit=120):
    """Derive entity phrases FROM the stored memories.

    A phrase is an entity when it appears in at least `min_documents`
    different records — that is what makes it a name for something in this
    system's world rather than an incidental word. The mined vocabulary
    replaces the hardcoded list as the source of entity boosts; the hardcoded
    list stays as a floor for the system's own product terms.
    """
    if not fts5_available():
        return []
    ensure_index(store)
    counts = {}
    with store.lock:
        db = store.connection
        for source, (table, column) in SOURCES.items():
            columns = {r[1] for r in db.execute(f'PRAGMA table_info({table})')}
            if 'status' in columns:
                where = " WHERE status='active'"
            else:
                where = ''
            if 'suppressed_at' in columns:
                where += (' AND suppressed_at IS NULL' if where else
                          ' WHERE suppressed_at IS NULL')
            try:
                rows = db.execute(
                    f'SELECT id,{column} FROM {table}{where} LIMIT 1000').fetchall()
            except sqlite3.Error:
                continue
            for row in rows:
                text = (row[column] or '').lower()
                phrases = set()
                words = _TOKEN.findall(text)
                phrases.update(w for w in words
                               if len(w) >= 4 and w not in _STOPWORDS)
                # adjacent word pairs are the real names ("farewell method")
                for i in range(len(words) - 1):
                    first, second = words[i], words[i + 1]
                    if (len(first) >= 4 and len(second) >= 4
                            and first not in _STOPWORDS and second not in _STOPWORDS):
                        phrases.add(f'{first} {second}')
                for phrase in phrases:
                    entry = counts.setdefault(phrase, set())
                    entry.add(row['id'])
    entities = [(phrase, len(docs)) for phrase, docs in counts.items()
                if len(docs) >= min_documents]
    entities.sort(key=lambda item: (-item[1], item[0]))
    return [phrase for phrase, _count in entities[:limit]]
