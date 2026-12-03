"""P4 backend change tracking: distinct change sources (host git / work-machine)
exposed by ProjectApprovals.changes without touching a real worker host.
Direct-manager tests — no app factory needed (see app.py refactor note)."""
import subprocess
import tempfile
from pathlib import Path

from hermes_life.project_approvals import ProjectApprovals, RejectFile
from hermes_life.project_workspaces import WorkspaceError


def git(cwd, *args):
    return subprocess.run(['git', *args], cwd=cwd, text=True,
                          capture_output=True, check=True).stdout


class MockManager:
    """Manager-shaped double: real host git, scripted worker SSH."""

    def __init__(self, host_path, remote_path='/work/demo',
                 commit_hash='deadbeef', ssh_result=None, ssh_raises=None):
        self.host_path = str(host_path)
        self.remote_path = remote_path
        self.commit_hash = commit_hash
        self.ssh_result = ssh_result
        self.ssh_raises = ssh_raises
        self.last_script = None

    def _read(self, name):
        return {'name': name, 'host_path': self.host_path,
                'remote_path': self.remote_path, 'commit_hash': self.commit_hash}

    def _git(self, args, cwd):
        return git(cwd, *args)

    def _ssh(self, script):
        self.last_script = script
        if self.ssh_raises:
            raise self.ssh_raises
        assert self.ssh_result is not None, 'worker scripted, not real'
        return self.ssh_result


def _make_repo(tmp):
    repo = tmp / 'repo'
    repo.mkdir(parents=True)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 't@t')
    git(repo, 'config', 'user.name', 't')
    (repo / 'a.txt').write_text('hello\n')
    (repo / 'b.txt').write_text('bye\n')
    (repo / 'c.txt').write_text('clean\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'c1')
    return repo, git(repo, 'rev-parse', 'HEAD').strip()


def _worker_stream(repo, commit):
    """The exact bytes the worker script emits for a dirty tree (add -N first)."""
    git(repo, 'add', '-N', '--', '.')
    names = git(repo, 'diff', '--name-status', '-z', 'HEAD')
    diff = git(repo, 'diff', '--binary', 'HEAD')
    return names + '__HERMES_DIFF_MARKER__' + diff


def test_parse_namestatus_plain_and_rename():
    p = ProjectApprovals._parse_namestatus
    assert p('M\x00a.txt\x00') == [{'path': 'a.txt', 'status': 'modified'}]
    assert p('R100\x00old.py\x00new.py\x00D\x00gone.txt\x00') == [
        {'path': 'new.py', 'status': 'renamed'},
        {'path': 'gone.txt', 'status': 'deleted'},
    ]
    assert p('A\x00fresh.cpp\x00') == [{'path': 'fresh.cpp', 'status': 'added'}]
    assert p('') == []


def test_parse_porcelain_mixed_states():
    raw = ' M src/a.py\nD  src/b.py\n?? untracked.txt\nR  old -> new\n'
    files = ProjectApprovals._parse_porcelain(raw)
    assert files == [
        {'path': 'src/a.py', 'status': ' M'},
        {'path': 'src/b.py', 'status': 'D '},
        {'path': 'untracked.txt', 'status': '??'},
        {'path': 'new', 'status': 'R '},
    ]


def test_changes_reports_distinct_sources():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        repo, commit = _make_repo(tmp)
        (repo / 'a.txt').write_text('hello changed\n')
        (repo / 'new.txt').write_text('untracked\n')
        (repo / 'b.txt').unlink()
        mgr = MockManager(repo, commit_hash=commit,
                          ssh_result=_worker_stream(repo, commit))
        out = ProjectApprovals(mgr).changes('demo')
    assert out['synced'] is True
    # host git modification list (local, real)
    git_paths = {f['path'] for f in out['git']['files']}
    assert git_paths == {'a.txt', 'b.txt', 'new.txt'}
    assert out['git']['dirty'] is True
    # work-machine list (scripted worker, distinct from host list)
    assert out['work_machine']['files'] == [
        {'path': 'a.txt', 'status': 'modified'},
        {'path': 'b.txt', 'status': 'deleted'},
        {'path': 'new.txt', 'status': 'added'},
    ]
    assert out['work_machine']['dirty'] is True
    assert '+hello changed' in out['diff']


def test_changes_degrades_when_worker_unreachable():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        repo, commit = _make_repo(tmp)
        (repo / 'a.txt').write_text('changed\n')
        mgr = MockManager(repo, commit_hash=commit,
                          ssh_raises=WorkspaceError('Work machine: timed out'))
        out = ProjectApprovals(mgr).changes('demo')
    assert out['synced'] is False
    assert 'error' in out
    assert out['work_machine']['files'] == []
    # host git source still reported
    assert out['git']['dirty'] is True


def test_changes_without_synced_base_reports_host_only():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        repo, _ = _make_repo(tmp)
        (repo / 'a.txt').write_text('changed\n')
        mgr = MockManager(repo, remote_path='', commit_hash='')
        out = ProjectApprovals(mgr).changes('demo')
    assert out['base_commit'] is None
    assert out['synced'] is False
    assert out['git']['dirty'] is True
    assert out['diff'] == ''


class _LocalExecManager(MockManager):
    """Mock whose _ssh actually runs the generated worker script via bash
    against a real local 'worker' repo, so the compare extraction + parsing run
    against true git/base64 output."""

    def __init__(self, host_path, worker_path, commit_hash):
        super().__init__(host_path, remote_path=worker_path,
                         commit_hash=commit_hash)
        self.worker = worker_path

    def _ssh(self, script):
        p = subprocess.run(['bash', '-c', script], text=True,
                           capture_output=True)
        if p.returncode:
            raise WorkspaceError(p.stderr[-300:])
        return p.stdout


def test_changes_compare_per_file_content():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        host, c1 = _make_repo(tmp / 'h')
        # a real second repo stands in for the worker: same base commit, then dirty
        work = tmp / 'w'
        import shutil
        shutil.copytree(str(host), str(work))
        (work / 'a.txt').write_text('hello changed\n')
        (work / 'new.txt').write_text('untracked content\n')
        (work / 'b.txt').unlink()
        (work / 'b.bin').write_bytes(b'\x00\x01\x02BIN')
        git(work, 'add', '-N', '--', '.')
        assert git(work, 'rev-parse', 'HEAD').strip() == c1
        out = ProjectApprovals(_LocalExecManager(host, work, c1)).changes('demo')
    bypath = {c['path']: c for c in out['compare']}
    assert out['synced'] is True
    assert bypath['a.txt']['original'] == 'hello\n'
    assert bypath['a.txt']['modified'] == 'hello changed\n'
    assert bypath['new.txt']['original'] == ''          # added: no HEAD version
    assert bypath['new.txt']['modified'] == 'untracked content\n'
    assert bypath['b.txt']['original'] == 'bye\n'
    assert bypath['b.txt']['modified'] == ''            # deleted: no working copy
    assert bypath['b.bin']['modified_binary'] is True   # NUL content flagged


def _dirty_worker(work):
    """Apply the standard dirty set to a worker repo and mark intent-to-add."""
    (work / 'a.txt').write_text('hello changed\n')
    (work / 'new.txt').write_text('untracked content\n')
    (work / 'b.txt').unlink()
    git(work, 'add', '-N', '--', '.')


def _rejecter(host, work, c1):
    return ProjectApprovals(_LocalExecManager(host, work, c1))


def test_reject_modified_restores_base():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        host, c1 = _make_repo(tmp / 'h')
        import shutil
        work = tmp / 'w'
        shutil.copytree(str(host), str(work))
        _dirty_worker(work)
        ap = _rejecter(host, work, c1)
        out = ap.reject('demo', RejectFile(path='a.txt'))
        assert out['status'] == 'rejected'
        assert (work / 'a.txt').read_text() == 'hello\n'
        after = ap.changes('demo')
        assert all(f['path'] != 'a.txt' for f in after['work_machine']['files'])


def test_reject_added_removes_file():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        host, c1 = _make_repo(tmp / 'h')
        import shutil
        work = tmp / 'w'
        shutil.copytree(str(host), str(work))
        _dirty_worker(work)
        ap = _rejecter(host, work, c1)
        ap.reject('demo', RejectFile(path='new.txt'))
        assert not (work / 'new.txt').exists()
        after = ap.changes('demo')
        assert all(f['path'] != 'new.txt' for f in after['work_machine']['files'])


def test_reject_deleted_restores_file():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        host, c1 = _make_repo(tmp / 'h')
        import shutil
        work = tmp / 'w'
        shutil.copytree(str(host), str(work))
        _dirty_worker(work)
        ap = _rejecter(host, work, c1)
        ap.reject('demo', RejectFile(path='b.txt'))
        assert (work / 'b.txt').read_text() == 'bye\n'
        after = ap.changes('demo')
        assert all(f['path'] != 'b.txt' for f in after['work_machine']['files'])


def test_reject_validates_path():
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        host, c1 = _make_repo(tmp / 'h')
        import shutil
        work = tmp / 'w'
        shutil.copytree(str(host), str(work))
        _dirty_worker(work)
        ap = _rejecter(host, work, c1)
        for bad in ('../etc/passwd', '/abs/path', 'a/../b', '..'):
            try:
                ap.reject('demo', RejectFile(path=bad))
                raise AssertionError('should have raised for ' + bad)
            except WorkspaceError:
                pass
        # a clean file (committed, untouched — not in the worker diff) is refused
        try:
            ap.reject('demo', RejectFile(path='c.txt'))
            raise AssertionError('should have refused a clean path')
        except WorkspaceError:
            pass
