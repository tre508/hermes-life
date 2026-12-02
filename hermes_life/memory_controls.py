"""User-facing memory controls: inspect, suppress, delete, restore (MEM-AUD-03).

memory-and-identity.md §9 requires that the user can inspect what is remembered,
correct it, suppress it, delete it and export it — and §5.3.5 requires that a
suppressed memory is excluded from every retrieval path, index, summary and
projection. Before this module there was no suppression or deletion control at
all: only supersede existed, and only for semantic memories.

Design:
  * A suppression is a COLUMN (suppressed_at / suppressed_by / suppression_reason)
    on the memory rows themselves, so it survives restarts, is reversible, and
    cannot be forgotten by a query that forgets to filter.
  * hl_memory_suppressions is the audit ledger: every control action records
    who did it, why, and what it applies to.
  * Scope controls ('conversation', 'project', 'user') are policy: queued
    formation jobs consult them, so a suppressed conversation cannot have new
    memories formed from it.
  * Deletion is redaction + tombstone: the content is removed, the row stays
    as an auditable shell, and the reason survives.
"""
import json
import uuid

from . import memory_scope as scope
from .store import now

#: Memory families the controls understand.
KINDS = ('semantic', 'episodic', 'relational', 'note')

#: Table per family, for row-level suppression.
_TABLES = {
    'semantic': ('hl_memories', 'content'),
    'episodic': ('hl_episodic_memories', 'summary'),
    'relational': ('hl_relational_memories', 'context'),
}


class MemoryControls:
    """Suppression/deletion/restoration for every memory family."""

    def __init__(self, store, episodic=None, relational=None, notes=None):
        self.store = store
        self.episodic = episodic
        self.relational = relational
        self.notes = notes

    # ---- ledger -------------------------------------------------------

    def _ledger(self, kind, target_id, scope_kind, scope_id, action, reason, actor):
        ident = str(uuid.uuid4())
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_memory_suppressions
                   (id,kind,target_id,scope_kind,scope_id,action,reason,actor,created_at)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (ident, kind, target_id, scope_kind, scope_id, action,
                 (reason or '').strip()[:500] or None,
                 (actor or 'user').strip()[:120] or 'user', now()))
            self.store.connection.commit()
        return ident

    def suppressions(self, limit=200):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_memory_suppressions ORDER BY created_at DESC LIMIT ?',
                (min(max(int(limit), 1), 500),)).fetchall()
        return [dict(r) for r in rows]

    def active_suppressions(self):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_memory_suppressions WHERE restored_at IS NULL').fetchall()
        return [dict(r) for r in rows]

    # ---- policy -------------------------------------------------------

    def excluded_by_policy(self, kind, conversation_id=None, task_id=None, project_id=None):
        """Is this work excluded by a scope-level suppression?

        MEM-AUD-03: queued jobs consult the exclusion policy before they do
        anything, so a suppressed conversation cannot have new memories formed
        from it, and a suppressed project cannot be written into.
        """
        for row in self.active_suppressions():
            scope_kind = row.get('scope_kind')
            scope_id = row.get('scope_id')
            if scope_kind == 'conversation' and conversation_id and scope_id == conversation_id:
                return f'conversation {conversation_id} is suppressed'
            if scope_kind == 'task' and task_id and scope_id == task_id:
                return f'task {task_id} is suppressed'
            if scope_kind == 'project' and project_id and scope_id == project_id:
                return f'project {project_id} is suppressed'
            if scope_kind == 'user':
                return 'all memory formation is suppressed for this user'
        return None

    def is_suppressed(self, kind, target_id):
        with self.store.lock:
            for row in self.active_suppressions():
                if row.get('kind') == kind and row.get('target_id') == target_id:
                    return row
        return None

    # ---- row-level control --------------------------------------------

    def suppress(self, kind, target_id, reason=None, actor='user'):
        """Suppress a memory: hidden from retrieval, indexes and projections.

        Reversible — `restore` brings it back with the audit trail intact.
        """
        if kind not in KINDS:
            raise ValueError(f'Unsupported memory kind: {kind}')
        if kind == 'note':
            return self._suppress_note(target_id, reason, actor)
        table, _content = _TABLES[kind]
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT id,suppressed_at FROM {table} WHERE id=?', (target_id,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            self.store.connection.execute(
                f"""UPDATE {table}
                    SET suppressed_at=?, suppressed_by=?, suppression_reason=?
                    WHERE id=?""",
                (now(), (actor or 'user')[:120], (reason or '').strip()[:500] or None, target_id))
            self.store.connection.commit()
        self._retract_projection(kind, target_id, 'suppressed', reason)
        ledger_id = self._ledger(kind, target_id, 'memory', target_id, 'suppress', reason, actor)
        self.store.emit('memory.suppressed', {
            'kind': kind, 'id': target_id, 'reason': reason, 'actor': actor}, origin='memory_controls')
        return {'kind': kind, 'id': target_id, 'status': 'suppressed', 'ledger_id': ledger_id}

    def delete(self, kind, target_id, reason=None, actor='user'):
        """Delete a memory: the content is redacted, the tombstone stays.

        The row, the ledger entry and the reason survive so the deletion itself
        is auditable — the spec's "delete" is not a silent disappearance.
        """
        if kind not in KINDS:
            raise ValueError(f'Unsupported memory kind: {kind}')
        if kind == 'note':
            return self._delete_note(target_id, reason, actor)
        table, content_column = _TABLES[kind]
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT id FROM {table} WHERE id=?', (target_id,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            self.store.connection.execute(
                f"""UPDATE {table}
                    SET {content_column}=?, suppressed_at=?, suppressed_by=?, suppression_reason=?
                    WHERE id=?""",
                ('[deleted by user]', now(), (actor or 'user')[:120],
                 (reason or '').strip()[:500] or None, target_id))
            self.store.connection.commit()
        self._retract_projection(kind, target_id, 'deleted', reason)
        ledger_id = self._ledger(kind, target_id, 'memory', target_id, 'delete', reason, actor)
        self.store.emit('memory.deleted', {
            'kind': kind, 'id': target_id, 'reason': reason, 'actor': actor}, origin='memory_controls')
        return {'kind': kind, 'id': target_id, 'status': 'deleted', 'ledger_id': ledger_id}

    def restore(self, kind, target_id, actor='user'):
        """Bring a suppressed (not deleted) memory back."""
        if kind not in KINDS:
            raise ValueError(f'Unsupported memory kind: {kind}')
        if kind == 'note':
            return self._restore_note(target_id, actor)
        table, _content = _TABLES[kind]
        with self.store.lock:
            row = self.store.connection.execute(
                f'SELECT id,suppressed_at FROM {table} WHERE id=?', (target_id,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            self.store.connection.execute(
                f"""UPDATE {table} SET suppressed_at=NULL, suppressed_by=NULL, suppression_reason=NULL
                    WHERE id=?""", (target_id,))
            self.store.connection.execute(
                """UPDATE hl_memory_suppressions SET restored_at=?, restored_by=?
                   WHERE kind=? AND target_id=? AND restored_at IS NULL""",
                (now(), (actor or 'user')[:120], kind, target_id))
            self.store.connection.commit()
        self._retract_projection(kind, target_id, 'active', None)
        self.store.emit('memory.restored', {
            'kind': kind, 'id': target_id, 'actor': actor}, origin='memory_controls')
        return {'kind': kind, 'id': target_id, 'status': 'active'}

    # ---- scope-level control ------------------------------------------

    def suppress_scope(self, scope_kind, scope_id, reason=None, actor='user'):
        """Suppress a whole conversation, task, project or the user's memory use."""
        if scope_kind not in ('conversation', 'task', 'project', 'user'):
            raise ValueError(f'Unsupported scope: {scope_kind}')
        ledger_id = self._ledger('scope', scope_id, scope_kind, scope_id, 'suppress', reason, actor)
        self.store.emit('memory.scope_suppressed', {
            'scope_kind': scope_kind, 'scope_id': scope_id, 'reason': reason,
            'actor': actor}, origin='memory_controls')
        return {'scope_kind': scope_kind, 'scope_id': scope_id, 'status': 'suppressed',
                'ledger_id': ledger_id}

    def restore_scope(self, scope_kind, scope_id, actor='user'):
        with self.store.lock:
            self.store.connection.execute(
                """UPDATE hl_memory_suppressions SET restored_at=?, restored_by=?
                   WHERE scope_kind=? AND scope_id=? AND restored_at IS NULL""",
                (now(), (actor or 'user')[:120], scope_kind, scope_id))
            self.store.connection.commit()
        self.store.emit('memory.scope_restored', {
            'scope_kind': scope_kind, 'scope_id': scope_id, 'actor': actor}, origin='memory_controls')
        return {'scope_kind': scope_kind, 'scope_id': scope_id, 'status': 'active'}

    # ---- inspection ----------------------------------------------------

    def inspect(self, kind, target_id):
        """What is remembered about this record, including its control state."""
        if kind not in KINDS:
            raise ValueError(f'Unsupported memory kind: {kind}')
        if kind == 'note':
            if self.notes is None:
                raise ValueError('vault notes are not available')
            entry = self.notes.note(target_id)
            record = dict(entry)
        else:
            table, _content = _TABLES[kind]
            with self.store.lock:
                row = self.store.connection.execute(
                    f'SELECT * FROM {table} WHERE id=?', (target_id,)).fetchone()
            if row is None:
                raise ValueError(f'{kind} memory not found')
            record = dict(row)
        record['kind'] = kind
        record['scope'] = {
            'user_scope': record.get('user_scope'),
            'project_scope': record.get('project_scope'),
        }
        record['control'] = {
            'suppressed_at': record.get('suppressed_at'),
            'suppressed_by': record.get('suppressed_by'),
            'suppression_reason': record.get('suppression_reason'),
            'status': 'suppressed' if record.get('suppressed_at') else 'active',
        }
        return record

    def search(self, query, limit=50, project_scope=None):
        """Search every memory family (structured rows only), within scope."""
        needle = (query or '').strip().lower()
        if len(needle) < 2:
            return []
        results = []
        with self.store.lock:
            for kind, (table, content_column) in _TABLES.items():
                columns = {r[1] for r in self.store.connection.execute(f'PRAGMA table_info({table})')}
                title_column = 'title' if 'title' in columns else None
                select = f"id,{content_column}"
                if title_column:
                    select += f",{title_column}"
                scope_sql, scope_params = scope.scope_clause(project_scope)
                rows = self.store.connection.execute(
                    f'SELECT {select} FROM {table} WHERE {content_column} LIKE ?'
                    + (' AND suppressed_at IS NULL' if 'suppressed_at' in columns else '')
                    + f' AND {scope_sql}'
                    + ' LIMIT 200', [f'%{needle}%', *scope_params]).fetchall()
                for row in rows:
                    record = dict(row)
                    results.append({
                        'kind': kind, 'id': record['id'],
                        'title': record.get('title') or (record.get(content_column) or '')[:80],
                        'preview': (record.get(content_column) or '')[:200],
                    })
        results.sort(key=lambda r: r['preview'].lower().find(needle))
        return results[:max(1, min(int(limit), 200))]

    # ---- projections (vault mirrors) -----------------------------------

    def _retract_projection(self, kind, target_id, status, reason):
        """Keep the vault projection in step with the record (MEM-AUD-03).

        The mirror is a projection of the record — if the record is suppressed
        or deleted, the projection must say so, not keep advertising it.
        """
        try:
            if kind == 'episodic' and self.episodic is not None:
                self.episodic.set_mirror_status(target_id, status, reason)
            elif kind == 'relational' and self.relational is not None:
                self.relational.set_mirror_status(target_id, status, reason)
        except Exception as exc:  # noqa: BLE001 — a projection failure must not lose the control
            self.store.emit('memory.projection_update_failed', {
                'kind': kind, 'id': target_id, 'error': str(exc)[:300]}, origin='memory_controls')

    # ---- vault notes ----------------------------------------------------

    def _suppress_note(self, note_id, reason, actor):
        if self.notes is None:
            raise ValueError('vault notes are not available')
        result = self.notes.set_note_status(note_id, 'suppressed', reason=reason, actor=actor)
        ledger_id = self._ledger('note', note_id, 'memory', note_id, 'suppress', reason, actor)
        self.store.emit('memory.suppressed', {
            'kind': 'note', 'id': note_id, 'reason': reason, 'actor': actor}, origin='memory_controls')
        return {'kind': 'note', 'id': note_id, 'status': 'suppressed', 'ledger_id': ledger_id,
                'note': result}

    def _delete_note(self, note_id, reason, actor):
        if self.notes is None:
            raise ValueError('vault notes are not available')
        result = self.notes.set_note_status(note_id, 'deleted', reason=reason, actor=actor)
        ledger_id = self._ledger('note', note_id, 'memory', note_id, 'delete', reason, actor)
        self.store.emit('memory.deleted', {
            'kind': 'note', 'id': note_id, 'reason': reason, 'actor': actor}, origin='memory_controls')
        return {'kind': 'note', 'id': note_id, 'status': 'deleted', 'ledger_id': ledger_id,
                'note': result}

    def _restore_note(self, note_id, actor):
        if self.notes is None:
            raise ValueError('vault notes are not available')
        result = self.notes.set_note_status(note_id, 'active', actor=actor)
        with self.store.lock:
            self.store.connection.execute(
                """UPDATE hl_memory_suppressions SET restored_at=?, restored_by=?
                   WHERE kind='note' AND target_id=? AND restored_at IS NULL""",
                (now(), (actor or 'user')[:120], note_id))
            self.store.connection.commit()
        self.store.emit('memory.restored', {
            'kind': 'note', 'id': note_id, 'actor': actor}, origin='memory_controls')
        return {'kind': 'note', 'id': note_id, 'status': 'active', 'note': result}


def add_memory_control_routes(app, runtime):
    """User-facing memory controls (MEM-AUD-03)."""
    controls: MemoryControls = runtime.memory_controls

    @app.get('/api/memory/suppressions')
    def memory_suppressions():
        return {'suppressions': controls.suppressions()}

    @app.get('/api/memory/inspect')
    def memory_inspect(kind: str, id: str):
        try:
            return controls.inspect(kind, id)
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))

    # MEM-AUD-03: the STRUCTURED memory search lives on its own path. It used
    # to share '/api/memory/search' with the vault-note search; FastAPI
    # resolves the first registered route, so the vault search silently won
    # and this endpoint was dead code — the memory-search UI was rendering
    # vault notes as memory rows.
    @app.get('/api/memory/records/search')
    def memory_records_search(q: str, limit: int = 50, project: str | None = None):
        return {'results': controls.search(q, limit, project_scope=project)}

    @app.post('/api/memory/suppress')
    def memory_suppress(payload: dict):
        kind = str(payload.get('kind') or '')
        target = payload.get('id')
        scope_kind = payload.get('scope_kind')
        if scope_kind:
            try:
                return controls.suppress_scope(str(scope_kind), str(payload.get('scope_id') or ''),
                                               reason=payload.get('reason'),
                                               actor=str(payload.get('actor') or 'user'))
            except ValueError as exc:
                from fastapi import HTTPException
                raise HTTPException(422, str(exc))
        if not target:
            from fastapi import HTTPException
            raise HTTPException(422, 'id is required')
        try:
            return controls.suppress(kind, str(target), reason=payload.get('reason'),
                                      actor=str(payload.get('actor') or 'user'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))

    @app.post('/api/memory/delete')
    def memory_delete(payload: dict):
        kind = str(payload.get('kind') or '')
        target = payload.get('id')
        if not target:
            from fastapi import HTTPException
            raise HTTPException(422, 'id is required')
        try:
            return controls.delete(kind, str(target), reason=payload.get('reason'),
                                   actor=str(payload.get('actor') or 'user'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))

    @app.post('/api/memory/restore')
    def memory_restore(payload: dict):
        kind = str(payload.get('kind') or '')
        target = payload.get('id')
        scope_kind = payload.get('scope_kind')
        if scope_kind:
            return controls.restore_scope(str(scope_kind), str(payload.get('scope_id') or ''),
                                           actor=str(payload.get('actor') or 'user'))
        if not target:
            from fastapi import HTTPException
            raise HTTPException(422, 'id is required')
        try:
            return controls.restore(kind, str(target), actor=str(payload.get('actor') or 'user'))
        except ValueError as exc:
            from fastapi import HTTPException
            raise HTTPException(404, str(exc))
