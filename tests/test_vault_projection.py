"""MEM-AUD-06: one vault writer, projection lifecycle, external-edit tracking.

Covers:
  * the episodic/relational mirror goes through the single writer and its
    revision is recorded;
  * a read-only (human-locked) mirror note is never overwritten;
  * superseding a memory moves the projection — the vault cannot keep
    advertising `status: "active"` for a dead record;
  * consolidation's supersede moves the projection too;
  * an EXTERNAL edit to a projection becomes a correction candidate and the
    file is NOT clobbered;
  * MemoryService's own writes use the same writer.
"""
import os
import tempfile
import pathlib
import time

import pytest


def _store():
    from hermes_life.store import Store
    from hermes_life.schema import migrate
    tmp = tempfile.mkdtemp()
    store = Store(pathlib.Path(tmp) / 'life.db')
    migrate(store.connection)
    return store


@pytest.fixture()
def vault(tmp_path, monkeypatch):
    root = tmp_path / 'vault'
    root.mkdir()
    monkeypatch.setenv('HERMES_LIFE_OBSIDIAN_VAULT', str(root))
    return root


def _memories(store, vault):
    from hermes_life.extended_memory import EpisodicMemory, RelationalMemory
    from hermes_life.vault_writer import VaultWriter
    writer = VaultWriter(store, root=vault)
    return EpisodicMemory(store, writer=writer), RelationalMemory(store, writer=writer), writer


def test_mirror_is_written_through_the_writer_and_recorded(vault):
    store = _store()
    episodic, _relational, writer = _memories(store, vault)
    memory = episodic.record(
        title='Greeting method debugged',
        summary='The greeting method was debugged and now returns a stable answer.',
        kind='significant_conversation',
        retrieval_triggers=['greeting', 'method'])
    # record() mirrors the memory as part of the write
    projection = writer.projection(memory['id'])
    assert projection
    assert projection
    assert projection['family'] == 'episodic'
    assert projection['revision']
    note = vault / projection['path']
    assert note.is_file()
    assert 'hermes_memory_id' in note.read_text()
    # a second mirror attempt leaves the projection alone
    assert episodic._mirror(memory['id']) == 'unchanged'


def test_read_only_mirror_note_is_never_overwritten(vault):
    store = _store()
    episodic, _relational, _writer = _memories(store, vault)
    memory = episodic.record(
        title='Hand locked memory',
        summary='A memory whose projection the human locked read-only in Obsidian.',
        kind='significant_conversation')
    # the human locks the generated projection read-only in Obsidian
    note = next(vault.rglob(f"{memory['id']}.md"))
    os.chmod(note, 0o444)
    try:
        result = episodic._mirror(memory['id'])
        assert result == 'read_only'
        assert 'locked' in note.read_text()
    finally:
        os.chmod(note, 0o644)


def test_superseding_a_memory_moves_its_projection(vault):
    store = _store()
    episodic, _relational, _writer = _memories(store, vault)
    old = episodic.record(
        title='Old observation',
        summary='The old observation said the worker rebuilt everything each run.',
        kind='significant_conversation')
    new = episodic.record(
        title='New observation',
        summary='The new observation says the worker reuses its candidate workspace.',
        kind='significant_conversation')
    episodic._mirror(old['id'])
    episodic._mirror(new['id'])
    result = episodic.supersede(old['id'], new['id'], 'the newer record replaces the older claim')
    assert result['status'] == 'superseded'
    note = next(vault.rglob(f"{old['id']}.md"))
    assert 'status: "superseded"' in note.read_text()


def test_consolidation_supersede_moves_the_projection(vault):
    store = _store()
    from hermes_life.consolidation import MemoryConsolidation
    from hermes_life.vault_writer import VaultWriter
    writer = VaultWriter(store, root=vault)
    episodic, _relational, _w = _memories(store, vault)
    old = episodic.record(
        title='Consolidated old',
        summary='The consolidated old record described the pre-migration behaviour.',
        kind='significant_conversation')
    new = episodic.record(
        title='Consolidated new',
        summary='The consolidated new record described the post-migration behaviour.',
        kind='significant_conversation')
    episodic._mirror(old['id'])
    consolidation = MemoryConsolidation(store, writer=writer)
    consolidation._supersede_episodic(old['id'], new['id'], 'consolidation merged the duplicate')
    note = next(vault.rglob(f"{old['id']}.md"))
    assert 'status: "superseded"' in note.read_text()


def test_external_edit_becomes_a_correction_candidate(vault):
    store = _store()
    episodic, _relational, writer = _memories(store, vault)
    memory = episodic.record(
        title='Hand edited projection',
        summary='The projection note was edited by hand in Obsidian afterwards.',
        kind='significant_conversation')
    episodic._mirror(memory['id'])
    note = next(vault.rglob(f"{memory['id']}.md"))
    note.write_text(note.read_text() + '\n\nhand written addition\n')
    time.sleep(0.01)

    found = writer.scan_for_external_edits()
    assert found
    edits = writer.external_edits(memory_id=memory['id'])
    assert edits
    assert edits[0]['status'] == 'candidate'
    # the human edit is still on disk — it was not clobbered
    assert 'hand written addition' in note.read_text()


def test_writer_refuses_to_clobber_an_external_edit(vault):
    store = _store()
    episodic, _relational, writer = _memories(store, vault)
    memory = episodic.record(
        title='Refuses clobber',
        summary='A projection that was edited by hand must not be overwritten.',
        kind='significant_conversation')
    episodic._mirror(memory['id'])
    note = next(vault.rglob(f"{memory['id']}.md"))
    note.write_text(note.read_text() + '\n\nhand written addition\n')
    projection = writer.projection(memory['id'])
    result = writer.write(memory['id'], 'episodic', projection['path'],
                           '---\nstatus: "active"\n---\n\ngenerated again\n')
    assert result['status'] == 'external_edit'
    assert 'hand written addition' in note.read_text()
    assert writer.external_edits(memory_id=memory['id'])


def test_memory_service_uses_the_same_writer(vault):
    store = _store()
    from hermes_life.memory_service import MemoryService
    from hermes_life.vault_writer import VaultWriter
    writer = VaultWriter(store, root=vault)
    service = MemoryService(store, writer=writer)
    assert service.writer is writer
    note = service.create_note('Notes', 'Service note', 'body text')
    path = vault / note['path']
    assert path.is_file()
    # a human-locked note is refused by the shared writer too
    os.chmod(path, 0o444)
    try:
        with pytest.raises(PermissionError):
            service.patch_note(note['note_id'], note['revision'], body='changed')
    finally:
        os.chmod(path, 0o644)
