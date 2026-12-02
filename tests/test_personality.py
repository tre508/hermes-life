"""Identity is fixed by design; only task outcomes may accumulate as experience.

The previous version of this file asserted a mutable profile (get_profile /
update_profile / instructions / narrate) that no longer exists: personality is
now the fixed PERSONA plus terminal-task-outcome experience (HL-PERS-001 §2 layer 2), and the event ->
room mapping moved to world.reduce_event.
"""
import sqlite3
from hermes_life.personality import PERSONA, Personality, PersonalityAdapter, task_context
from hermes_life.schema import migrate
from hermes_life.store import Store
from hermes_life.world import reduce_event


def seeded(path):
    store = Store(path)
    migrate(store.connection)
    return store


def test_identity_seeded_versioned_and_reports_experience_count(tmp_path):
    # MEM-AUD-01: identity is a versioned approved configuration. Revision 1 is
    # seeded from the original built-in persona, so the persona text is unchanged;
    # what changed is that it now carries a version, approver and effective time.
    profile = Personality(seeded(tmp_path / 'life.db')).get()
    assert profile['name'] == 'Hermes'
    assert profile['persona'] == PERSONA
    assert profile['mode'] == 'versioned-identity'
    assert profile['identity_revision']['version'] == 1
    assert profile['experience_count'] == 0


def test_experience_comes_from_terminal_task_outcomes_not_internal_runs(tmp_path):
    store = seeded(tmp_path / 'life.db')
    with store.lock:
        # An internal reflective run is diagnostics and must NOT count as experience.
        store.connection.execute(
            'INSERT INTO reflective_runs (created_at,category,status,terms_json,evidence_json,lesson)'
            ' VALUES (?,?,?,?,?,?)',
            ('now', 'testing', 'completed', '[]', '[]',
             'Verify the outcome before claiming success.'))
        store.connection.commit()
    personality = Personality(store)
    assert personality.get()['experience_count'] == 0
    personality.record_experience('t1', 'completed', 'did the thing', goal_id='g1')
    profile = personality.get()
    assert profile['experience_count'] == 1
    rows = personality.experiences(5)
    assert len(rows) == 1
    assert rows[0]['state'] == 'completed' and rows[0]['task_id'] == 't1' and rows[0]['goal_id'] == 'g1'
    # One task is one experience, and a non-terminal state is refused rather than counted.
    personality.record_experience('t1', 'completed', 'did the thing again')
    assert personality.record_experience('t2', 'running', 'still going') is None
    assert personality.get()['experience_count'] == 1
    # The limit is clamped, never "give me everything".
    assert personality.experiences(0) == []


def test_task_context_labels_the_persona_block():
    text = task_context({'persona': PERSONA})
    assert PERSONA in text
    assert text.startswith('[Hermes Life persona: fixed identity]')
    assert text.endswith('[/Hermes Life persona]\n\n')


def test_adapter_forwards_transport_for_vm_gated_stages():
    """Discovery/investigation/formulation/implementation read .transport and
    ._ssh_base() off the outermost adapter; the wrappers must not swallow them."""
    class Delegate:
        transport = 'ssh'
        def _ssh_base(self): return ['ssh', 'guest']
        def available(self): return True
        def run(self, prompt, callback): return {'result': prompt}

    adapter = PersonalityAdapter(Delegate(), None)
    assert adapter.transport == 'ssh'
    assert adapter._ssh_base() == ['ssh', 'guest']


def test_world_reducer_maps_events_to_rooms():
    current = {'room': 'rest', 'activity': 'idle'}
    assert reduce_event({'type': 'hermes.tool_use'}, current) == ('workshop', 'coding')
    assert reduce_event({'type': 'hermes.tool_result'}, current) == ('laboratory', 'reviewing')
    assert reduce_event({'type': 'task.completed'}, current) == ('archive', 'recording')
    assert reduce_event({'type': 'task.failed'}, current) == ('archive', 'failed')
    assert reduce_event({'type': 'unknown'}, current) == ('rest', 'idle')
