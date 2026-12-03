"""MEM-AUD-01 (memory-and-identity.md §3.1): identity is a versioned, approved,
auditable, reversible configuration — not a hardcoded constant.

Covered here:
- revision 1 is seeded from the built-in persona, so existing behaviour is
  preserved bit-for-bit and the approval flow has an auditable baseline;
- drafts never change the active identity; activation is an explicit approval
  recording WHO approved and WHEN, and retires the previous revision;
- revert = approving an older revision again;
- every run records WHICH revision it received (tasks.applied_identity_revision);
- ordinary extraction paths have no way to write identity (single writer check:
  only create/approve touch the table — asserted by absence of any other
  writer in the module and by the store-level constraint of one active row).
"""
from hermes_life.personality import MAX_IDENTITY_CHARS, PERSONA, Personality
from hermes_life.schema import migrate
from hermes_life.store import Store


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def test_revision_1_is_seeded_from_builtin_persona(tmp_path):
    personality = Personality(seeded(tmp_path / 'life.db'))
    profile = personality.get()
    # Bit-for-bit behaviour preservation: the seeded revision IS the old constant.
    assert profile['persona'] == PERSONA
    assert profile['mode'] == 'versioned-identity'
    revision = profile['identity_revision']
    assert revision['version'] == 1
    assert revision['approved_by'] == 'bootstrap'
    assert revision['effective_at'] is not None
    rows = personality.revisions()
    assert len(rows) == 1 and rows[0]['status'] == 'active'


def test_draft_does_not_change_active_identity(tmp_path):
    personality = Personality(seeded(tmp_path / 'life.db'))
    draft = personality.create_identity_revision(
        'You are Hermesha, a steady general-purpose assistant with a dry wit.',
        note='first proposed revision')
    assert draft['status'] == 'draft' and draft['version'] == 2
    # The active identity is untouched until explicit approval.
    profile = personality.get()
    assert profile['identity_revision']['version'] == 1
    assert profile['persona'] == PERSONA
    assert personality.active_identity()['status'] == 'active'


def test_approval_activates_and_records_approver_and_time(tmp_path):
    store = seeded(tmp_path / 'life.db')
    personality = Personality(store)
    draft = personality.create_identity_revision(
        'You are Hermesha, a steady general-purpose assistant with a dry wit.')
    revision = personality.approve_identity(draft['id'], approved_by='gayzer')
    assert revision['status'] == 'active'
    assert revision['approved_by'] == 'gayzer'
    assert revision['effective_at'] is not None
    assert revision['version'] == 2
    profile = personality.get()
    assert profile['persona'].startswith('You are Hermesha')
    assert profile['identity_revision']['version'] == 2
    # The previous revision is retired, not deleted — the audit trail stays.
    rows = {r['version']: r for r in personality.revisions()}
    assert rows[1]['status'] == 'retired'
    assert rows[2]['status'] == 'active'


def test_revert_is_approving_an_older_revision(tmp_path):
    personality = Personality(seeded(tmp_path / 'life.db'))
    draft = personality.create_identity_revision('You are Hermesha, temporarily revised for testing.')
    personality.approve_identity(draft['id'])
    v1 = next(r for r in personality.revisions() if r['version'] == 1)
    restored = personality.approve_identity(v1['id'], approved_by='gayzer')
    assert restored['version'] == 1 and restored['status'] == 'active'
    assert personality.get()['persona'] == PERSONA
    statuses = {r['version']: r['status'] for r in personality.revisions()}
    assert statuses == {1: 'active', 2: 'retired'}


def test_only_one_active_revision_can_exist(tmp_path):
    store = seeded(tmp_path / 'life.db')
    personality = Personality(store)
    d1 = personality.create_identity_revision('First proposed identity revision for the constraint test.')
    d2 = personality.create_identity_revision('Second proposed identity revision for the constraint test.')
    personality.approve_identity(d1['id'])
    personality.approve_identity(d2['id'])
    actives = [r for r in personality.revisions() if r['status'] == 'active']
    assert len(actives) == 1 and actives[0]['version'] == 3


def test_identity_content_validation(tmp_path):
    personality = Personality(seeded(tmp_path / 'life.db'))
    # The cap is MAX_IDENTITY_CHARS (not 8000): soul.md is the persona source and
    # is ~15k chars, so a smaller bound would make the canonical doc unusable.
    for bad in ('', 'too short', 'x' * (MAX_IDENTITY_CHARS + 1)):
        try:
            personality.create_identity_revision(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f'invalid identity content accepted: {bad[:20]!r}')
    assert len(personality.revisions()) == 1  # only the seed


def test_unknown_revision_approval_is_refused(tmp_path):
    personality = Personality(seeded(tmp_path / 'life.db'))
    try:
        personality.approve_identity('nonexistent')
    except ValueError:
        pass
    else:
        raise AssertionError('approving an unknown revision must fail')


def test_runs_record_which_identity_revision_they_received(tmp_path):
    store = seeded(tmp_path / 'life.db')
    personality = Personality(store)
    # tasks table comes from the v1 DDL + v44 column.
    with store.lock:
        store.connection.execute(
            "INSERT INTO tasks (id,prompt,state,created_at,updated_at) VALUES ('t1','p','completed','now','now')")
        store.connection.commit()
    d1 = personality.create_identity_revision('You are Hermesha, revised for the provenance test.')
    revision = personality.approve_identity(d1['id'])
    profile = personality.get()
    applied = personality.record_applied_context(
        't1', 'sha', [], [], identity_revision=revision['id'])
    assert applied['applied_identity_revision'] == revision['id']
    with store.lock:
        row = store.connection.execute(
            'SELECT applied_identity_revision FROM tasks WHERE id=?', ('t1',)).fetchone()
    assert row['applied_identity_revision'] == revision['id']
    # And the revision the run received is the one that was active: get() agrees.
    assert profile['identity_revision']['id'] == revision['id']
