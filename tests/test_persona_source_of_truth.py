"""The persona has exactly ONE source: soul.md at the repo root.

History: chat was receiving a ~1.3k one-liner that was seeded into
hl_identity_revisions months earlier, while the repo carried a 3.3k PERSONA
constant and a ~15k soul.md. Three different identities, none of them agreeing,
and the 8000-char identity cap made the canonical document impossible to
activate even by hand. These tests pin the single-source rule so drift fails
here instead of silently in chat.
"""
from pathlib import Path

from hermes_life.personality import MAX_IDENTITY_CHARS, PERSONA, Personality
from hermes_life.schema import migrate
from hermes_life.store import Store

SOUL = Path(__file__).resolve().parent.parent / 'soul.md'


def _soul_text():
    text = SOUL.read_text(encoding='utf-8').strip()
    title = '**SOUL.md**'
    if text.startswith(title):
        text = text[len(title):].lstrip('\n').strip()
    return text


def test_persona_is_the_soul_document_verbatim():
    assert SOUL.is_file(), 'soul.md is the persona source of truth; it must exist'
    assert PERSONA == _soul_text()


def test_persona_carries_the_full_document_not_a_summary():
    # Each of these sections existed only in soul.md, never in the old constant.
    for section in ('### Your Non-Negotiables',
                    'Flavor lines you can actually use',
                    '### How You Work',
                    '### Boundaries of the Persona',
                    '### Personality Consistency'):
        assert section in PERSONA, f'{section!r} missing — PERSONA is not the full doc'
    assert len(PERSONA) > 10000, 'PERSONA looks truncated back to a short summary'


def test_identity_cap_admits_the_canonical_persona(tmp_path):
    # The old 8000 cap raised on a 15k document, which is why the canonical
    # persona could not be activated at all. The cap must stay above the doc.
    text = _soul_text()
    assert len(text) <= MAX_IDENTITY_CHARS
    store = Store(tmp_path / 'life.db')
    migrate(store.connection)
    personality = Personality(store)
    draft = personality.create_identity_revision(text, note='canonical soul.md')
    assert draft['status'] == 'draft'


def test_identity_cap_still_bounds_a_runaway_document(tmp_path):
    store = Store(tmp_path / 'life.db')
    migrate(store.connection)
    personality = Personality(store)
    try:
        personality.create_identity_revision('x' * (MAX_IDENTITY_CHARS + 1))
    except ValueError as exc:
        assert str(MAX_IDENTITY_CHARS) in str(exc)
    else:  # pragma: no cover
        raise AssertionError('oversized identity content was accepted')


def test_fresh_deployment_seeds_the_canonical_persona(tmp_path):
    # A new install must start from soul.md, not from a leftover constant.
    store = Store(tmp_path / 'life.db')
    migrate(store.connection)
    profile = Personality(store).get()
    assert profile['persona'] == _soul_text()
    assert profile['identity_revision']['version'] == 1
