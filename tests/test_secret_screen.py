"""MEM-AUD-14: one credential screen on every formation path.

The spec (§9, data minimization): screen before context reaches an external
model, and never store credentials as memories.

Covers:
  * the screen detects the credential shapes that matter (assignments,
    vendor prefixes, bearer tokens, key blocks, credentialed URLs) and does
    NOT fire on ordinary prose that mentions a password;
  * redaction removes the value while keeping a hint of what was there;
  * the semantic `remember` path refuses a credential outright;
  * the vault extraction path screens both sides of the exchange and
    rejects a candidate that carries a credential;
  * the autonomous formation path screens both sides;
  * the mirror bodies are screened — a projection never carries a
    credential.
"""
import tempfile
import pathlib

import pytest

from hermes_life import secret_screen


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


def _vault(tmp_path, monkeypatch):
    root = tmp_path / 'vault'
    root.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(root))
    return root


def test_detects_credential_shapes():
    assert secret_screen.contains_secret('my password is hunter2')
    assert secret_screen.contains_secret('api_key = abcdef123456')
    assert secret_screen.contains_secret('Authorization: Bearer abcdefghijklmnop')
    assert secret_screen.contains_secret('sk-abcdefgh12345678')
    assert secret_screen.contains_secret('ghp_abcdefghijklmnopqrstuvwxyz0123')
    assert secret_screen.contains_secret('-----BEGIN RSA PRIVATE KEY-----')
    assert secret_screen.contains_secret('postgres://user:secret@localhost/db')
    assert secret_screen.contains_secret('export OPENAI_API_KEY=abcdef123456')


def test_does_not_fire_on_ordinary_prose():
    assert not secret_screen.contains_secret('the password policy page')
    assert not secret_screen.contains_secret('I prefer dark mode')
    assert not secret_screen.contains_secret('the token is invalid, ask me again')
    assert not secret_screen.contains_secret('https://example.com/path?x=1')
    assert not secret_screen.contains_secret('')


def test_redaction_removes_the_value():
    redacted = secret_screen.redact('my password is hunter2 and I like tea')
    assert 'hunter2' not in redacted
    assert '[redacted]' in redacted
    assert 'I like tea' in redacted


def test_semantic_remember_refuses_a_credential():
    store = _store()
    from hermes_life.conversation_recall import Recall
    recall = Recall(store)
    with pytest.raises(ValueError) as exc:
        recall.remember('my password is hunter2 and it works fine',
                        kind='workflow', origin='explicit')
    assert 'credential' in str(exc.value)
    with store.lock:
        rows = store.connection.execute('SELECT COUNT(*) FROM hl_memories').fetchone()[0]
    assert rows == 0


def test_vault_extraction_screens_both_sides(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.vault_memory import VaultMemory
    _vault(tmp_path, monkeypatch)
    recall = Recall(store)
    vault_memory = VaultMemory(store, recall)

    calls = []

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            calls.append(prompt)
            return {'result': '{"candidates":[]}'}

    vault_memory.adapter = _Adapter()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-secret','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (1,'conv-1','task-secret','user',
                       'the deploy key is sk-abcdefgh12345678',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (2,'conv-1','task-secret','assistant',
                       'sure, here it is: sk-abcdefgh12345678',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()

    vault_memory.extract_completed('conv-1', 'task-secret')
    # the extractor was never even asked
    assert calls == []
    with store.lock:
        rows = store.connection.execute('SELECT COUNT(*) FROM hl_memories').fetchone()[0]
    assert rows == 0


def test_vault_extraction_rejects_a_credential_candidate(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.vault_memory import VaultMemory
    _vault(tmp_path, monkeypatch)
    recall = Recall(store)
    vault_memory = VaultMemory(store, recall)

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            return {'result': ('{"candidates":[{"kind":"workflow",'
                               '"memory":"the deploy key is sk-abcdefgh12345678",'
                               '"evidence":"here is the deploy key",'
                               '"origin":"explicit","relation":"new",'
                               '"existing_id":""}]}')}

    vault_memory.adapter = _Adapter()
    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-candidate','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (1,'conv-2','task-candidate','user',
                       'please remember the deploy details for the release',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (2,'conv-2','task-candidate','assistant',
                       'the deploy key is sk-abcdefgh12345678',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()

    vault_memory.extract_completed('conv-2', 'task-candidate')
    with store.lock:
        rows = store.connection.execute('SELECT COUNT(*) FROM hl_memories').fetchone()[0]
    assert rows == 0


def test_autonomous_formation_screens_the_assistant_side(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.autonomous_memory import AutonomousMemory
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
    from hermes_life.vault_writer import VaultWriter
    vault = _vault(tmp_path, monkeypatch)
    episodic = EpisodicMemory(store, writer=VaultWriter(store, root=vault))
    relational = RelationalMemory(store, writer=VaultWriter(store, root=vault))
    autonomous = AutonomousMemory(store, episodic, relational)

    class _Adapter:
        def run(self, prompt, collect=None, task_id=None, **kwargs):
            raise AssertionError('the extractor must not be asked about a credential')

    autonomous.adapter = _Adapter()

    with store.lock:
        store.connection.execute(
            """INSERT INTO tasks (id, prompt, state, created_at, updated_at)
               VALUES ('task-auto','x','completed','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (1,'conv-3','task-auto','user',
                       'the deploy worked fine this morning and the release was smooth',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.execute(
            """INSERT INTO hl_conversation_turns
               (id, conversation_id, task_id, role, content, created_at)
               VALUES (2,'conv-3','task-auto','assistant',
                       'great, and remember sk-abcdefgh12345678 for later',
                       '2026-01-01T00:00:00+00:00')""")
        store.connection.commit()

    autonomous.extract_completed('conv-3', 'task-auto')
    with store.lock:
        state = store.connection.execute(
            'SELECT state FROM hl_autonomous_formation_runs WHERE task_id=?',
            ('task-auto',)).fetchone()
    assert state is not None
    assert state['state'] == 'skipped_private'


def test_mirror_bodies_are_screened(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.extended_memory import EpisodicMemory
    from hermes_life.vault_writer import VaultWriter
    vault = _vault(tmp_path, monkeypatch)
    episodic = EpisodicMemory(store, writer=VaultWriter(store, root=vault))
    memory = episodic.record(
        title='Deployment with a credential',
        summary='The deployment used the key sk-abcdefgh12345678 to publish the release.',
        kind='significant_conversation')
    # the record itself is refused at the mirror boundary
    assert episodic._mirror(memory['id']) == 'rejected_private'
    assert not list(vault.rglob(f"{memory['id']}.md"))
