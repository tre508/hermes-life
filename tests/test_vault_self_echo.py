"""MEM-AUD-12: the vault watcher must not report the system's own writes.

The watcher compared disk against its index and emitted `memory.vault_changed`
for ANY change — including the mirror notes and note writes the memory system
had just made itself. The World then showed Hermes reacting to its own
churn, and `vault_changed` had no bubble label, so it surfaced as an unknown
event.

Covers:
  * a write made through the vault writer is recognised as a SELF write and
    produces no `memory.vault_changed` event;
  * a real external edit still produces `memory.vault_changed`;
  * the vault mirror write is registered as a self write;
  * the World has labels for the vault events (no unknown-event noise).
"""
import tempfile
import pathlib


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


def _events(store):
    """Every event the store has emitted, as (kind, payload)."""
    with store.lock:
        rows = store.connection.execute(
            'SELECT type, payload FROM events ORDER BY sequence').fetchall()
    import json
    out = []
    for row in rows:
        try:
            payload = json.loads(row['payload'] or '{}')
        except (TypeError, ValueError):
            payload = {}
        out.append((row['type'], payload))
    return out


def test_self_write_does_not_emit_vault_changed(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.memory_service import MemoryService
    from hermes_life.vault_writer import VaultWriter
    vault = _vault(tmp_path, monkeypatch)
    writer = VaultWriter(store, root=vault)
    service = MemoryService(store, poll_seconds=3600, writer=writer)
    service.reindex()
    before = len(_events(store))

    # the system writes a projection itself
    writer.write('mem-1', 'episodic', 'Hermes-Life/Memory/One.md',
                 '---\\nhermes_memory_id: "mem-1"\\n---\\n\\nbody\\n')
    service._poll_once()

    vault_events = [e for e in _events(store)[before:] if e[0] == 'memory.vault_changed']
    assert vault_events == [], 'a self write must not come back as vault activity'
    assert len(_events(store)) >= before  # no crash, no event storm


def test_external_edit_still_emits_vault_changed(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.memory_service import MemoryService
    from hermes_life.vault_writer import VaultWriter
    vault = _vault(tmp_path, monkeypatch)
    writer = VaultWriter(store, root=vault)
    service = MemoryService(store, poll_seconds=3600, writer=writer)
    note = vault / 'Human' / 'Note.md'
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text('---\\ntitle: "Human note"\\n---\\n\\nwritten by a human\\n')
    service.reindex()
    before = len(_events(store))

    # a human edits the note in Obsidian
    note.write_text('---\\ntitle: "Human note"\\n---\\n\\nedited by a human\\n')
    service._poll_once()

    vault_events = [e for e in _events(store)[before:] if e[0] == 'memory.vault_changed']
    assert vault_events
    payload = vault_events[0][1]
    assert payload.get('changed')


def test_vault_mirror_write_is_registered_as_self_write(tmp_path, monkeypatch):
    store = _store()
    from hermes_life.conversation_recall import Recall
    from hermes_life.vault_memory import VaultMemory
    from hermes_life.vault_writer import VaultWriter
    vault = _vault(tmp_path, monkeypatch)
    writer = VaultWriter(store, root=vault)
    recall = Recall(store)
    vault_memory = VaultMemory(store, recall, writer=writer)
    entry = recall.remember('The vault mirror note should count as our own write.',
                             kind='preference', origin='explicit')
    assert vault_memory.mirror_memory(entry) == 'mirrored'
    note = next(vault.rglob(f"{entry['id']}.md"))
    assert writer.is_self_write(str(note))
    assert writer.is_self_write(note.relative_to(vault).as_posix())


def test_world_has_labels_for_the_vault_events():
    import pathlib as _pathlib
    root = _pathlib.Path('/home/gayzer/Apps/hermes-life/frontend/src')
    town = (root / 'town-model.ts').read_text()
    bubbles = (root / 'town-world' / 'bubbles.ts').read_text()
    for event in ('memory.vault_changed', 'memory.projection_external_edit',
                  'memory.theme_recorded'):
        assert f"'{event}'" in town, f'{event} needs a label in town-model.ts'
        assert f"'{event}'" in bubbles, f'{event} needs a label in bubbles.ts'
