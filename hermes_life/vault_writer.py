"""Single vault writer for generated projections (MEM-AUD-06).

Before this module the vault had TWO writers:

  * `MemoryService` — atomic writes, read-only (human-locked) notes honoured,
    optimistic revision checks, derived index;
  * `EpisodicMemory._mirror` / `RelationalMemory._mirror` — raw tmp+replace,
    no read-only check, no revision bookkeeping, no knowledge that the note
    already existed.

So a human-locked mirror note could be silently overwritten, an external
Obsidian edit to a projection was invisible (the next mirror write clobbered
it), and the vault contradicted the authoritative DB (a superseded memory kept
saying `status: "active"`).

Now there is ONE writer for generated content. Both `MemoryService` and the
memory mirrors go through `VaultWriter`:

  * every write is atomic (tmp + rename);
  * a read-only note is never replaced — the write fails loudly;
  * the revision of each generated file is recorded (`hl_memory_projections`),
    so an EXTERNAL edit is detectable;
  * an external edit to a projection becomes a correction CANDIDATE
    (`hl_memory_projection_edits`) and the write is REFUSED — a generated
    projection edited by hand is never silently overwritten;
  * a projection's status follows its record (superseded / suppressed /
    deleted), so the vault cannot keep advertising dead knowledge.

The vault is never restructured: files are only written at the path the
caller asked for, inside the configured vault root.
"""

import hashlib
import os
import time
import uuid
from pathlib import Path

from .store import now

VAULT_ENV = 'HERMES_LIFE_OBSIDIAN_VAULT'
VAULT_DEFAULT = '/run/media/gayzer/black/obsidian/hermes'


def vault_root():
    return Path(os.environ.get(VAULT_ENV, VAULT_DEFAULT)).expanduser()


def revision_of(text):
    """Content revision used for conflict detection."""
    return hashlib.sha256(text.encode('utf-8')).hexdigest()[:12]


class VaultWriteConflict(Exception):
    """The target file changed since the projection was written.

    Raised instead of clobbering a human edit; the caller records a
    correction candidate and leaves the file alone.
    """


class VaultWriter:
    """The only writer for generated vault content."""

    def __init__(self, store, root=None):
        self.store = store
        self.root = Path(root) if root else vault_root()
        # MEM-AUD-12: the paths this process wrote itself. The vault watcher
        # compares disk against the index and would otherwise report the
        # system's own writes back as external activity ("self-echo").
        self._self_writes: dict[str, float] = {}

    # ------------------------------------------------------------- helpers

    def _resolve(self, relative):
        """Resolve a vault-relative path, refusing to escape the vault."""
        path = (self.root / str(relative).lstrip('/')).resolve()
        root = self.root.resolve()
        if root != path and root not in path.parents:
            raise ValueError('path escapes the vault root')
        return path

    def _record(self, memory_id, family, relative, revision, status='active'):
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_memory_projections
                   (id,memory_id,family,path,revision,status,updated_at)
                   VALUES (?,?,?,?,?,?,?)
                   ON CONFLICT(memory_id) DO UPDATE SET
                       path=excluded.path, revision=excluded.revision,
                       status=excluded.status, updated_at=excluded.updated_at""",
                (str(uuid.uuid4()), memory_id, family, str(relative), revision,
                 status, now()))
            self.store.connection.commit()

    # ------------------------------------------------------- self-write ledger

    def note_self_write(self, path):
        """Record that THIS process wrote a path (so the watcher can tell
        our own writes apart from a human editing the vault).

        Both the absolute path and the vault-relative path are recorded: the
        writer knows absolute paths, the watcher compares relative ones.
        """
        try:
            stamp = time.time()
            resolved = Path(path).resolve()
            self._self_writes[str(resolved)] = stamp
            try:
                root = self.root.resolve()
                if root == resolved or root in resolved.parents:
                    self._self_writes[resolved.relative_to(root).as_posix()] = stamp
            except (ValueError, OSError):
                pass
        except Exception:
            pass

    def is_self_write(self, path, max_age_seconds=300):
        """True when the path was written by this process recently."""
        stamp = self._self_writes.get(str(path))
        if stamp is None:
            try:
                stamp = self._self_writes.get(
                    str(Path(self.root / str(path)).resolve()))
            except Exception:
                stamp = None
        if stamp is None:
            return False
        if time.time() - stamp > max_age_seconds:
            self._self_writes.pop(str(path), None)
            return False
        return True

    def prune_self_writes(self, max_age_seconds=900):
        cutoff = time.time() - max_age_seconds
        for path, stamp in list(self._self_writes.items()):
            if stamp < cutoff:
                self._self_writes.pop(path, None)

    def projection(self, memory_id):
        with self.store.lock:
            row = self.store.connection.execute(
                'SELECT * FROM hl_memory_projections WHERE memory_id=?',
                (memory_id,)).fetchone()
        return dict(row) if row else None

    def projections(self, limit=500):
        with self.store.lock:
            rows = self.store.connection.execute(
                'SELECT * FROM hl_memory_projections ORDER BY updated_at DESC LIMIT ?',
                (min(max(int(limit), 1), 2000),)).fetchall()
        return [dict(r) for r in rows]

    # --------------------------------------------------------------- writes

    def write(self, memory_id, family, relative, text, overwrite=True):
        """Write a generated file, recording its revision.

        Returns a dict: {'status': 'written'|'unchanged'|'external_edit',
        'revision': ..., 'path': ...}.

        With `overwrite=False` an existing file is left alone (the old mirror
        behaviour: one write per memory, never clobbered).
        """
        path = self._resolve(relative)
        current = None
        if path.exists():
            try:
                current = path.read_text(encoding='utf-8', errors='replace')
            except OSError:
                current = None
            if not os.access(path, os.W_OK):
                raise PermissionError('note is read-only (human-locked)')
            if not overwrite:
                existing = self.projection(memory_id)
                return {'status': 'unchanged', 'path': str(relative),
                        'revision': existing['revision'] if existing else None}
            # An external edit to a generated projection is a correction
            # candidate — never an automatic overwrite.
            existing = self.projection(memory_id)
            if existing:
                observed = revision_of(current)
                if observed != existing['revision']:
                    self.record_external_edit(memory_id, str(relative),
                                              existing['revision'], observed)
                    return {'status': 'external_edit', 'path': str(relative),
                            'revision': observed}

        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f'.tmp-{os.getpid()}')
        with tmp.open('w', encoding='utf-8') as handle:
            handle.write(text)
        tmp.replace(path)
        revision = revision_of(text)
        self.note_self_write(path)
        self._record(memory_id, family, str(relative), revision)
        self.store.emit('memory.projection_written', {
            'memory_id': memory_id, 'family': family, 'path': str(relative),
            'revision': revision}, origin='vault_writer')
        return {'status': 'written', 'path': str(relative), 'revision': revision}

    def write_raw(self, path, text, expect_missing=False):
        """Atomic write with the human-locked check — no projection row.

        This is the shared primitive behind `MemoryService`'s note writes, so
        there is exactly ONE implementation of "write a file in the vault
        without clobbering a human-locked note".
        """
        path = Path(path)
        if path.exists():
            if not os.access(path, os.W_OK):
                raise PermissionError('note is read-only (human-locked)')
            if expect_missing:
                raise ValueError('note already exists')
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + f'.tmp-{os.getpid()}')
        with tmp.open('w', encoding='utf-8') as handle:
            handle.write(text)
        tmp.replace(path)
        self.note_self_write(path)
        return revision_of(text)

    def set_status(self, memory_id, status, reason=None, family='projection'):
        """Make a projection's recorded status follow its record."""
        projection = self.projection(memory_id)
        if not projection:
            return {'status': 'absent', 'memory_id': memory_id}
        relative = projection['path']
        path = self._resolve(relative)
        if not path.exists():
            with self.store.lock:
                self.store.connection.execute(
                    'UPDATE hl_memory_projections SET status=?, updated_at=? WHERE memory_id=?',
                    (status, now(), memory_id))
                self.store.connection.commit()
            return {'status': 'absent_file', 'memory_id': memory_id, 'path': relative}
        try:
            text = path.read_text(encoding='utf-8', errors='replace')
        except OSError:
            return {'status': 'unreadable', 'memory_id': memory_id, 'path': relative}
        if not os.access(path, os.W_OK):
            raise PermissionError('note is read-only (human-locked)')
        lines = text.split('\n')
        out = []
        for line in lines:
            if line.startswith('status:'):
                out.append(f'status: "{status}"')
            elif line.startswith('suppressed_at:') or line.startswith('suppression_reason:'):
                continue
            else:
                out.append(line)
        if status != 'active':
            for index, line in enumerate(out):
                if line.startswith('status:'):
                    out.insert(index + 1, f'suppressed_at: "{status}"')
                    if reason:
                        out.insert(index + 2, f'suppression_reason: "{reason}"')
                    break
        new_text = '\n'.join(out)
        tmp = path.with_name(path.name + f'.tmp-{os.getpid()}')
        with tmp.open('w', encoding='utf-8') as handle:
            handle.write(new_text)
        tmp.replace(path)
        self.note_self_write(path)
        revision = revision_of(new_text)
        with self.store.lock:
            self.store.connection.execute(
                'UPDATE hl_memory_projections SET status=?, revision=?, updated_at=?'
                ' WHERE memory_id=?',
                (status, revision, now(), memory_id))
            self.store.connection.commit()
        self.store.emit('memory.projection_status', {
            'memory_id': memory_id, 'status': status, 'reason': reason,
            'path': relative}, origin='vault_writer')
        return {'status': 'updated', 'memory_id': memory_id, 'path': relative,
                'revision': revision}

    # -------------------------------------------------- external edit track

    def record_external_edit(self, memory_id, path, previous_revision,
                             observed_revision, actor='external'):
        """Record an external edit to a projection as a correction candidate."""
        ident = str(uuid.uuid4())
        with self.store.lock:
            self.store.connection.execute(
                """INSERT INTO hl_memory_projection_edits
                   (id,memory_id,path,previous_revision,observed_revision,actor,status,created_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (ident, memory_id, path, previous_revision, observed_revision,
                 actor, 'candidate', now()))
            self.store.connection.commit()
        self.store.emit('memory.projection_external_edit', {
            'memory_id': memory_id, 'path': path,
            'previous_revision': previous_revision,
            'observed_revision': observed_revision}, origin='vault_writer')
        return {'id': ident, 'memory_id': memory_id, 'path': path,
                'status': 'candidate'}

    def external_edits(self, memory_id=None, limit=100):
        with self.store.lock:
            if memory_id:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_memory_projection_edits WHERE memory_id=?'
                    ' ORDER BY created_at DESC LIMIT ?',
                    (memory_id, min(max(int(limit), 1), 500))).fetchall()
            else:
                rows = self.store.connection.execute(
                    'SELECT * FROM hl_memory_projection_edits ORDER BY created_at DESC LIMIT ?',
                    (min(max(int(limit), 1), 500))).fetchall()
        return [dict(r) for r in rows]

    def backfill_projections(self):
        """Register existing vault notes that carry `hermes_memory_id`.

        Older mirrors were written before the projection table existed, so
        they were invisible to the writer. This READS the vault (it never
        restructures or rewrites it) and records each generated note with its
        current revision, so an external edit to an existing mirror is
        detected from now on.
        """
        if not self.root.is_dir():
            return []
        registered = []
        for path in self.root.rglob('*.md'):
            try:
                text = path.read_text(encoding='utf-8', errors='replace')
            except OSError:
                continue
            if 'hermes_memory_id:' not in text:
                continue
            memory_id = None
            family = 'projection'
            for line in text.split('\n')[:20]:
                if line.startswith('hermes_memory_id:'):
                    memory_id = line.split(':', 1)[1].strip().strip('"').strip("'")
                elif line.startswith('kind:') and 'episodic_memory' in line:
                    family = 'episodic'
                elif line.startswith('kind:') and 'relational_memory' in line:
                    family = 'relational'
            if not memory_id:
                continue
            if self.projection(memory_id):
                continue
            relative = path.relative_to(self.root).as_posix()
            self._record(memory_id, family, relative, revision_of(text))
            registered.append({'memory_id': memory_id, 'path': relative,
                               'family': family})
        return registered

    def scan_for_external_edits(self):
        """Compare every recorded projection with the file on disk.

        A mismatch is an external edit and becomes a correction candidate.
        The file is NEVER rewritten here.
        """
        found = []
        for projection in self.projections():
            path = self._resolve(projection['path'])
            if not path.exists():
                continue
            try:
                text = path.read_text(encoding='utf-8', errors='replace')
            except OSError:
                continue
            observed = revision_of(text)
            if observed != projection['revision']:
                found.append(self.record_external_edit(
                    projection['memory_id'], projection['path'],
                    projection['revision'], observed))
        return found


def add_vault_writer_routes(app, runtime):
    """Projection + external-edit inspection (MEM-AUD-06)."""
    writer: VaultWriter = runtime.vault_writer

    @app.get('/api/memory/projections')
    def memory_projections(limit: int = 200):
        return {'projections': writer.projections(limit=limit)}

    @app.get('/api/memory/projection-edits')
    def memory_projection_edits(memory_id: str | None = None, limit: int = 100):
        return {'edits': writer.external_edits(memory_id=memory_id, limit=limit)}

    @app.post('/api/memory/projection-edits/scan')
    def memory_projection_edits_scan():
        """Re-check every projection against the file on disk."""
        registered = writer.backfill_projections()
        found = writer.scan_for_external_edits()
        return {'detected': len(found), 'edits': found,
                'registered': len(registered)}

    @app.post('/api/memory/projection-edits/{edit_id}')
    def memory_projection_edit_resolve(edit_id: str, payload: dict):
        """Accept or dismiss an external edit candidate."""
        action = str(payload.get('action') or 'dismiss')
        status = 'accepted' if action == 'accept' else 'dismissed'
        with writer.store.lock:
            row = writer.store.connection.execute(
                'SELECT id FROM hl_memory_projection_edits WHERE id=?',
                (edit_id,)).fetchone()
            if row is None:
                from fastapi import HTTPException
                raise HTTPException(404, 'edit candidate not found')
            writer.store.connection.execute(
                'UPDATE hl_memory_projection_edits SET status=? WHERE id=?',
                (status, edit_id))
            writer.store.connection.commit()
        writer.store.emit('memory.projection_edit_resolved',
                          {'edit_id': edit_id, 'status': status},
                          origin='vault_writer')
        return {'id': edit_id, 'status': status}
