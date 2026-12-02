"""Memory backup and restore (MEM-AT-18).

The acceptance check is: "Authoritative records restore, derived indexes
rebuild, and deletion controls are reapplied."

That distinction is the whole point of this module:

  * AUTHORITATIVE — the rows that ARE the memory: the three memory families,
    the relations between them, the source anchors, the identity revisions,
    the suppression ledger, the canonical conversation turns.
  * DERIVED — things that can be rebuilt from the authoritative rows: the
    FTS5 search index, the vault projection registry.
  * DELETION CONTROLS — the suppression ledger AND the per-row suppressed
    markers. A backup that restores content but loses the fact that the
    user deleted it would resurrect data the user asked to remove, so the
    controls are restored with the content and re-applied to the rows.

The export is plain JSON: readable, diffable, and not tied to SQLite's
binary format. Restore is idempotent — restoring the same backup twice
leaves the same state.
"""
import json
import time

#: Tables whose rows ARE the memory. Restored verbatim.
AUTHORITATIVE_TABLES = (
    'hl_memories',
    'hl_episodic_memories',
    'hl_relational_memories',
    'hl_memory_relations',
    'hl_memory_sources',
    'hl_memory_suppressions',
    'hl_identity_revisions',
    'hl_conversation_turns',
)

#: Tables that can be rebuilt from the authoritative rows. Not exported.
DERIVED_TABLES = (
    'hl_memory_fts',
    'hl_memory_fts_meta',
    'hl_memory_projections',
)

#: Columns that are identity-only bookkeeping and are not portable.
_SKIP_COLUMNS = ('rowid',)


def _rows(connection, table):
    """Every row of a table as plain dicts, or [] when the table is absent."""
    exists = connection.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
    if not exists:
        return []
    columns = [r[1] for r in connection.execute(f'PRAGMA table_info({table})')]
    selected = [c for c in columns if c not in _SKIP_COLUMNS]
    if not selected:
        return []
    select = ','.join(selected)
    out = []
    for row in connection.execute(f'SELECT {select} FROM {table}'):
        out.append(dict(zip(selected, row)))
    return out


class MemoryBackup:
    """Export and restore the authoritative memory records."""

    def __init__(self, store):
        self.store = store

    # ---------------------------------------------------------------- export

    def export(self):
        """The whole authoritative memory state as one JSON-able dict."""
        with self.store.lock:
            tables = {}
            for table in AUTHORITATIVE_TABLES:
                tables[table] = _rows(self.store.connection, table)
        return {
            'format': 'hermes-life-memory-backup',
            'version': 1,
            'exported_at': time.time(),
            'tables': tables,
            'counts': {name: len(rows) for name, rows in tables.items()},
        }

    def export_json(self, indent=2):
        return json.dumps(self.export(), indent=indent, default=str)

    # --------------------------------------------------------------- restore

    def restore(self, backup, rebuild_index=True):
        """Restore an exported backup into this store.

        `rebuild_index=True` rebuilds the derived FTS5 index from the
        restored rows (a derived index is never restored from a backup — it
        is rebuilt, so it cannot disagree with the records).

        The deletion controls are restored with the content AND re-applied:
        every memory the user suppressed or deleted comes back suppressed,
        even if the exported row somehow carried a stale marker.
        """
        if not isinstance(backup, dict):
            raise ValueError('Backup must be a dict')
        if backup.get('format') != 'hermes-life-memory-backup':
            raise ValueError('Not a Hermes Life memory backup')
        tables = backup.get('tables') or {}
        if not isinstance(tables, dict):
            raise ValueError('Backup has no tables')

        restored = {}
        with self.store.lock:
            db = self.store.connection
            # Children before parents so foreign keys stay satisfied.
            for table in ('hl_memory_sources', 'hl_memory_relations',
                          'hl_memory_suppressions', 'hl_identity_revisions',
                          'hl_memories', 'hl_episodic_memories',
                          'hl_relational_memories', 'hl_conversation_turns'):
                rows = tables.get(table) or []
                if not rows:
                    restored[table] = 0
                    continue
                existing = {r[1] for r in db.execute(f'PRAGMA table_info({table})')}
                if not existing:
                    restored[table] = 0
                    continue
                columns = [c for c in rows[0].keys() if c in existing]
                if not columns:
                    restored[table] = 0
                    continue
                placeholders = ','.join('?' for _ in columns)
                statement = (f'INSERT OR REPLACE INTO {table} ({",".join(columns)}) '
                             f'VALUES ({placeholders})')
                for row in rows:
                    db.execute(statement, [row.get(c) for c in columns])
                restored[table] = len(rows)
            db.commit()

        reapplied = self._reapply_deletion_controls()
        index_rows = 0
        if rebuild_index:
            index_rows = self._rebuild_derived_index()
        return {'restored': restored, 'deletion_controls_reapplied': reapplied,
                'derived_index_rows': index_rows}

    def _reapply_deletion_controls(self):
        """Re-apply the suppression ledger to the restored rows.

        A memory the user suppressed or deleted must not come back alive
        just because the backup was taken before the row marker was written.
        The ledger is the authority; the per-row marker is refreshed from it.
        """
        applied = 0
        with self.store.lock:
            db = self.store.connection
            rows = db.execute(
                """SELECT kind, target_id, action, reason, actor, created_at
                   FROM hl_memory_suppressions
                   WHERE restored_at IS NULL AND target_id IS NOT NULL""").fetchall()
            # The same shape the live control path uses: the row keeps its
            # `status` value ('active'/'superseded') and the CONTROL is the
            # suppressed_at marker — writing status='suppressed' would break
            # the table's CHECK constraint and is not how deletion is
            # represented here.
            tables = {'semantic': ('hl_memories', 'content'),
                      'episodic': ('hl_episodic_memories', 'summary'),
                      'relational': ('hl_relational_memories', 'context')}
            for row in rows:
                target = tables.get(row['kind'])
                if not target:
                    continue
                table, content_column = target
                if row['action'] == 'delete':
                    # A deletion redacts the content and leaves the tombstone.
                    db.execute(
                        f"""UPDATE {table}
                            SET {content_column}=?, suppressed_at=?, suppressed_by=?,
                                suppression_reason=?
                            WHERE id=?""",
                        ('[deleted by user]', row['created_at'], row['actor'],
                         row['reason'], row['target_id']))
                else:
                    db.execute(
                        f"""UPDATE {table}
                            SET suppressed_at=?, suppressed_by=?, suppression_reason=?
                            WHERE id=?""",
                        (row['created_at'], row['actor'], row['reason'],
                         row['target_id']))
                applied += 1
            db.commit()
        return applied

    def _rebuild_derived_index(self):
        """Rebuild the derived FTS5 index from the restored records."""
        try:
            from . import memory_fts
        except ImportError:
            return 0
        if not memory_fts.fts5_available():
            return 0
        with self.store.lock:
            self.store.connection.execute('DELETE FROM hl_memory_fts')
            self.store.connection.execute('DELETE FROM hl_memory_fts_meta')
            self.store.connection.commit()
        memory_fts.ensure_index(self.store)
        with self.store.lock:
            return self.store.connection.execute(
                'SELECT COUNT(*) FROM hl_memory_fts').fetchone()[0]


def add_backup_routes(app, runtime):
    """Expose backup and restore over the API (MEM-AT-18).

    Restore is destructive to the target store, so it takes an explicit
    confirm flag — a POST without it is refused rather than half-applied.
    """
    backup = MemoryBackup(runtime.store)

    @app.get('/api/memory/backup')
    def memory_backup():
        return backup.export()

    # NOTE: '/api/memory/restore' already belongs to memory_controls (it
    # restores ONE suppressed memory). The backup restore is a whole-store
    # operation, so it gets its own path — a duplicate path would shadow one
    # of them, exactly like the '/api/memory/search' collision did.
    @app.post('/api/memory/backup/restore')
    def memory_backup_restore(payload: dict):
        if not payload.get('confirm'):
            from fastapi import HTTPException
            raise HTTPException(422, 'Restore requires confirm=true')
        data = payload.get('backup')
        try:
            return backup.restore(data)
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(422, str(exc))
