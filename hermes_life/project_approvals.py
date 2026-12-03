"""Review/apply immutable work-machine workspace diffs to registered host Git repositories."""
from __future__ import annotations
import hashlib
import base64
import os
import secrets
import shlex
import subprocess
import threading
import time
from pathlib import Path
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from .project_workspaces import WorkspaceError

class Approve(BaseModel):
    review_id: str
    confirmation: str

class RejectFile(BaseModel):
    path: str

class ProjectApprovals:
    def __init__(self, manager):
        self.manager = manager
        self.lock = threading.RLock()
        self.reviews = {}  # ephemeral: restart requires a fresh review

    # P4 backend change tracking: report a project's change sources as DISTINCT
    # lists so the Source Control activity can render "Git modifications" (the
    # host repository's dirty working tree) separately from "Work-machine
    # changes" (the worker tree vs the synchronized immutable base). The client
    # adds its third source — unsaved editor buffers — from its own dirtyDocs.
    @staticmethod
    def _parse_namestatus(zdata: str):
        """Parse `git diff --name-status -z` output → [{path,status}]. The -z
        stream interleaves a status token and path(s): `XY\\0<path>\\0` for a
        normal change, `R/CXY\\0<old>\\0<new>\\0` for a rename/copy."""
        toks = [t for t in zdata.split('\0') if t != '']
        out, i = [], 0
        names = {'M': 'modified', 'A': 'added', 'D': 'deleted',
                 'T': 'typechange', 'U': 'unmerged'}
        while i < len(toks):
            st = toks[i]
            letter = st[0] if st else ''
            if letter in 'RC':
                new = toks[i + 2] if i + 2 < len(toks) else \
                      (toks[i + 1] if i + 1 < len(toks) else '')
                out.append({'path': new, 'status': 'renamed' if letter == 'R' else 'copied'})
                i += 3
            else:
                path = toks[i + 1] if i + 1 < len(toks) else ''
                out.append({'path': path, 'status': names.get(letter, 'changed')})
                i += 2
        return out

    @staticmethod
    def _parse_porcelain(raw: str):
        """Parse `git status --porcelain --untracked-files=all` local output.
        The leading two status columns carry the change code; the path may use
        quotes and (for renames) an `old -> new` suffix."""
        files = []
        for line in raw.splitlines():
            if not line:
                continue
            status = line[:2]
            path = line[3:]
            if status.startswith('R') or status.startswith('C'):
                if ' -> ' in path:
                    path = path.split(' -> ', 1)[1]
            files.append({'path': path, 'status': status})
        return files

    @staticmethod
    def _b64_text(b64s: str):
        """Decode a base64 token to text; flag binary/NUL content. Empty or
        unreadable tokens (e.g. an added file has no original) return '' cleanly."""
        b64s = b64s.strip()
        try:
            data = base64.b64decode(b64s) if b64s else b''
        except Exception:
            data = b''
        return {'text': data.decode('utf-8', errors='replace'),
                'binary': b'\x00' in data}

    @staticmethod
    def _parse_compare(raw: str, files):
        """Parse the compare stream (one `F\\t<path>` line followed by the
        original and modified base64 tokens, one per line) → list of
        {path, status, original, modified, original_binary, modified_binary}."""
        bypath = {f['path']: f['status'] for f in files}
        out = []
        lines = raw.split('\n')
        i = 0
        while i < len(lines):
            line = lines[i].rstrip('\r')
            if line.startswith('F\t'):
                path = line[2:]
                orig = ProjectApprovals._b64_text(
                    lines[i + 1] if i + 1 < len(lines) else '')
                mod = ProjectApprovals._b64_text(
                    lines[i + 2] if i + 2 < len(lines) else '')
                out.append({'path': path, 'status': bypath.get(path, 'changed'),
                            'original': orig['text'], 'modified': mod['text'],
                            'original_binary': orig['binary'],
                            'modified_binary': mod['binary']})
                i += 3
            else:
                i += 1
        return out

    def _compare_contents(self, name, files):
        """Per-file Original (git HEAD:$f) | Modified (worker working tree $f)
        text for the split-diff view. One worker shell; paths with control
        characters are skipped because the stream is line/format-delimited."""
        p = self.manager._read(name)
        root = shlex.quote(str(p['remote_path']))
        paths = ' '.join(shlex.quote(f['path']) for f in files
                         if not any(c in f['path'] for c in '\n\r\t'))
        if not paths:
            return []
        script = f'''set -eu
cd {root}
for f in {paths}; do
  printf 'F\\t%s\\n' "$f"
  printf '%s\\n' "$( {{ git show "HEAD:$f" 2>/dev/null || :; }} | base64 -w0 2>/dev/null | head -c 400000 )"
  printf '%s\\n' "$( {{ cat "$f" 2>/dev/null || :; }} | base64 -w0 2>/dev/null | head -c 400000 )"
done
'''
        raw = self.manager._ssh(script)
        return self._parse_compare(raw, files)

    def _host_git(self, name):
        """Git modifications on the host repository (LOCAL, real): dirty file
        list in host_path plus current host commit."""
        p = self.manager._read(name)
        host = Path(p['host_path'])
        if not (host / '.git').exists():
            return {'available': False, 'repo': str(host), 'commit': None, 'files': []}
        commit = None
        try:
            commit = self.manager._git(['rev-parse', 'HEAD'], host).strip()
        except WorkspaceError:
            pass
        try:
            raw = self.manager._git(['status', '--porcelain', '--untracked-files=all'], host)
        except WorkspaceError:
            return {'available': False, 'repo': str(host), 'commit': commit, 'files': []}
        files = self._parse_porcelain(raw)
        return {'available': True, 'repo': str(host), 'commit': commit,
                'dirty': bool(files), 'files': files}

    def changes(self, name):
        """Distinct change sources for a project. Never raises on worker drift —
        degrades to an unsynced (and host-only) report instead of a 409."""
        with self.lock:
            p = self.manager._read(name)
            hostinfo = self._host_git(name)
            if not p.get('remote_path') or not p.get('commit_hash'):
                return {'project': name, 'base_commit': None, 'synced': False,
                        'git': hostinfo,
                        'work_machine': {'synced': False, 'dirty': False, 'files': []},
                        'diff': ''}
            root = shlex.quote(str(p['remote_path']))
            base = shlex.quote(str(p['commit_hash']))
            try:
                out = self.manager._ssh(f'''set -eu
cd {root}
test "$(git rev-parse HEAD)" = {base}
git add -N -- .
git diff --name-status -z HEAD
printf '__HERMES_DIFF_MARKER__'
git diff --binary HEAD
''')
                synced = True
            except (WorkspaceError, OSError) as exc:
                # Worker unreachable or drifted from the synchronized base — the
                # report stays useful (host git is authoritative), the work-machine
                # source degrades, and the caller sees why.
                return {'project': name, 'base_commit': p['commit_hash'], 'synced': False,
                        'git': hostinfo,
                        'work_machine': {'synced': False, 'dirty': False, 'files': []},
                        'diff': '', 'error': str(exc)}
            if '__HERMES_DIFF_MARKER__' in out:
                names, diff = out.split('__HERMES_DIFF_MARKER__', 1)
            else:
                names, diff = out, ''
            files = self._parse_namestatus(names)
            compare: list = []
            if files:
                try:
                    compare = self._compare_contents(name, files)
                except Exception:
                    compare = []  # compare is best-effort; the report survives
            return {'project': name, 'base_commit': p['commit_hash'], 'synced': synced,
                    'git': hostinfo,
                    'work_machine': {'synced': True, 'dirty': bool(files), 'files': files},
                    'diff': diff.strip(), 'compare': compare}

    def reject(self, name, data: RejectFile):
        """Discard ONE work-machine change: revert the working-tree file to the
        synchronized base (or remove a file that did not exist in the base).
        The path must be a CURRENT change in the worker diff — the list is
        recomputed inside this call, so a stale client can never name a file
        that is not actually changed. Rejecting invalidates any outstanding
        review (its digest will no longer match)."""
        with self.lock:
            path = data.path or ''
            if (not path or path.startswith('/') or '\\' in path
                    or any(c in path for c in '\x00\n\r\t')
                    or any(seg in ('..', '.') for seg in path.split('/'))):
                raise WorkspaceError('Invalid path for rejection')
            p = self.manager._read(name)
            if not p.get('remote_path') or not p.get('commit_hash'):
                raise WorkspaceError('Synchronize this project before rejecting changes')
            root = shlex.quote(str(p['remote_path']))
            base = shlex.quote(str(p['commit_hash']))
            out = self.manager._ssh(f'''set -eu
cd {root}
test "$(git rev-parse HEAD)" = {base}
git add -N -- .
git diff --name-status -z HEAD
''')
            entry = next((f for f in self._parse_namestatus(out)
                          if f['path'] == path), None)
            if entry is None:
                raise WorkspaceError('Path is not among the current work-machine changes')
            status = entry['status']
            fq = shlex.quote(path)
            if status in ('modified', 'typechange', 'deleted'):
                action = f'git checkout HEAD -- {fq}'
            elif status in ('added', 'renamed', 'copied'):
                action = f'rm -f -- {fq}'
            else:
                raise WorkspaceError('Unsupported change state for rejection: ' + status)
            self.manager._ssh(f'''set -eu
cd {root}
{action}
''')
            return {'status': 'rejected', 'project': name, 'path': path,
                    'state': status,
                    'note': f'Reverted {path} to the synchronized base on the work machine'}

    def _snapshot(self, name):
        p = self.manager._read(name)
        if not p.get('remote_path') or not p.get('commit_hash'):
            raise WorkspaceError('Synchronize this project before reviewing changes')
        # Verify the current work-machine HEAD equals the synchronized immutable base.
        root = shlex.quote(p['remote_path'])
        output = self.manager._ssh(f'''set -eu
cd {root}
test "$(git rev-parse HEAD)" = {shlex.quote(p['commit_hash'])}
git add -N -- .
printf '%s\\n' __HERMES_PATCH_BEGIN__
git diff --binary HEAD
printf '%s\\n' __HERMES_PATCH_END__
''')
        marker = '__HERMES_PATCH_BEGIN__\n'
        if marker not in output:
            raise WorkspaceError('Could not extract work-machine Git changes')
        diff = output.split(marker, 1)[1].rsplit('__HERMES_PATCH_END__',1)[0]
        if not diff.strip():
            raise WorkspaceError('No source changes to review')
        if len(diff.encode()) > 1_500_000:
            raise WorkspaceError('Diff is too large for in-app review')
        # Detect symlinks/submodules; only regular files can be applied from the UI.
        if any(x in diff for x in ('new file mode 120000', 'new file mode 160000', 'old mode 120000', 'old mode 160000', 'new mode 160000')):
            raise WorkspaceError('Symlink or submodule changes need manual Git review')
        return p, diff

    def review(self, name):
        with self.lock:
            p, diff = self._snapshot(name)
            digest = hashlib.sha256(diff.encode()).hexdigest()
            review_id = secrets.token_urlsafe(24)
            self.reviews[review_id] = dict(name=name, digest=digest, base=p['commit_hash'], issued=time.monotonic())
            # Bound in-memory token table.
            for key, rec in list(self.reviews.items()):
                if time.monotonic()-rec['issued'] > 900:
                    self.reviews.pop(key, None)
            return {'review_id': review_id, 'project': name, 'base_commit': p['commit_hash'],
                    'sha256': digest, 'diff': diff, 'confirmation_required': f'APPLY {name}',
                    'expires_in_seconds': 900}

    def apply(self, name, data: Approve):
        with self.lock:
            rec = self.reviews.pop(data.review_id, None)
            if not rec or rec['name'] != name or time.monotonic()-rec['issued'] > 900:
                raise WorkspaceError('Review has expired. Request a new review')
            if data.confirmation != f'APPLY {name}':
                raise WorkspaceError('Confirmation phrase does not match')
            p, diff = self._snapshot(name)
            if p['commit_hash'] != rec['base'] or hashlib.sha256(diff.encode()).hexdigest() != rec['digest']:
                raise WorkspaceError('Work-machine content or synchronized base changed. Review again')
            host = Path(p['host_path']).resolve(strict=True)
            # HA-026 residual: accept ANY configured root (primary + extras),
            # matching _contained()/register() — primary-only re-validation
            # wrongly refused every extra-root project at apply time.
            if not any(host.is_relative_to(a) for a in self.manager.allowed_roots):
                raise WorkspaceError('Registered host path is no longer permitted')
            if self.manager._git(['rev-parse','HEAD'],host).strip() != rec['base']:
                raise WorkspaceError('Host commit has changed. Synchronize and review again')
            if self.manager._git(['status','--porcelain','--untracked-files=all'],host).strip():
                raise WorkspaceError('Host working tree is not clean. Commit or resolve changes before applying')
            payload = diff.encode()
            for args in (['git','apply','--check'], ['git','apply']):
                proc = subprocess.run(args, cwd=host, input=payload, capture_output=True, timeout=40)
                if proc.returncode:
                    raise WorkspaceError('Could not apply reviewed changes: '+proc.stderr.decode(errors='replace')[-700:])
            # HA-006: the host tree just changed — shared file-change events so
            # Projects/Chat see the applied files without a reload (ex-build-spec
            # §4.4 — doc removed; apply contract HL-BUILD-005, engineering-contracts.md
            # §10.6).
            self.manager.emit_applied_changes(name, host)
            return {'status':'applied', 'project':name, 'base_commit':rec['base'],
                    'sha256':rec['digest'], 'host_path':str(host),
                    'note':'Files changed in host working tree; changes were not committed or deployed'}


def add_approval_routes(app, manager):
    approval=ProjectApprovals(manager)
    router=APIRouter(prefix='/api/projects',tags=['projects'])
    def handle(fn, *args):
        try:
            return fn(*args)
        except (WorkspaceError, OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(status_code=409,detail=str(exc)) from exc
    @router.post('/{name}/review')
    def review(name: str): return handle(approval.review,name)
    @router.get('/{name}/changes')
    def changes(name: str): return handle(approval.changes,name)
    @router.post('/{name}/reject')
    def reject(name: str, payload: RejectFile): return handle(approval.reject,name,payload)
    @router.post('/{name}/apply')
    def apply(name: str, payload: Approve): return handle(approval.apply,name,payload)
    app.include_router(router)
