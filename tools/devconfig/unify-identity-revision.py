"""Refresh the active identity revision from soul.md after editing it.

soul.md is the single source of truth for the persona (hermes_life/personality.py
_load_persona reads it at import), but chat serves the ACTIVE revision in
hl_identity_revisions, which only changes through the approve flow. Run this
after editing soul.md to stage + approve a new revision from the current text.

Idempotent: exits 0 without writing if the active revision already matches.
"""
import sys

sys.path.insert(0, '/home/glenn/Projects/hermes-life')

from hermes_life.personality import Personality, PERSONA
from hermes_life.store import Store

LIVE_DB = '/home/glenn/.local/share/hermes-life/life.db'

store = Store(LIVE_DB)
p = Personality(store)
print('len(PERSONA from soul.md):', len(PERSONA))

act = p.active_identity()
if act is None:
    print('no active revision; nothing to compare — unexpected state, aborting')
    sys.exit(1)

print('active revision:', act['version'], act['status'], 'len', len(act['content']))
if act['content'].strip() == PERSONA.strip():
    print('already unified: active revision matches soul.md — nothing to do')
    sys.exit(0)

d = p.create_identity_revision(
    PERSONA,
    note='Refresh identity revision from edited soul.md',
    actor='user')
print('draft:', d)
rev = p.approve_identity(d['id'], approved_by='user')
print('approved:', rev['version'], rev['status'], rev['effective_at'])
act = p.active_identity()
print('active now matches soul.md:', act['content'].strip() == PERSONA.strip())

