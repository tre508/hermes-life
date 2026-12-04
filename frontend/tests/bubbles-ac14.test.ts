// Tests acceptance criteria for the bubble system: every role produces contextual bubbles, idle and unknown events produce none, and displayed text matches the runtime payload.


import test from 'node:test';
import assert from 'node:assert/strict';
import { BubbleController, categorizeEvent } from '../src/town-world/bubbles.ts';
import { ROLES as MODEL_ROLES } from '../src/town-model.ts';

test('AC1: every role in the town model produces a contextual bubble from its workflow events', () => {

  const eventsForRole: Record<string, string[]> = {
    coordinator: ['task.started', 'task.completed', 'decision.made'],
    researcher: ['goal.queued', 'discovery.recorded', 'curiosity.poked'],
    planner: ['formulation.started', 'investigation.completed'],
    builder: ['implementation.started', 'implementation.applied'],
    reviewer: ['implementation.review_started', 'implementation.review_accepted'],
    tester: ['verification.started', 'verification.passed'],
    archivist: ['memory.recorded', 'reflection.completed'],
  };

  for (const role of MODEL_ROLES) {
    const types = eventsForRole[role];
    assert.ok(types && types.length > 0, `role ${role} has representative workflow events`);
    for (const type of types) {
      const result = categorizeEvent({ type, task_id: 't1', sequence: 1 });
      assert.ok(result, `${type} produces a bubble`);
      assert.equal(result!.role, role, `${type} anchors to ${role}`);
    }
  }

  const knownRoles = new Set(MODEL_ROLES);
  const seen = new Set<string>();
  for (const role of Object.keys(eventsForRole)) {
    seen.add(role);
  }
  assert.ok([...seen].every(r => knownRoles.has(r as never)), 'roles come from the town model roster');
});

test('AC10: an idle controller shows no bubbles and unknown events produce none', () => {
  const c = new BubbleController();
  assert.equal(c.getBubbles().length, 0, 'no events → no bubbles');


  c.processEvent({ type: 'totally.unknown.event', sequence: 1, task_id: 't1' });
  c.processEvent({ type: 'hermes.text', sequence: 2, task_id: 't1', payload: { text: 'hello' } });
  const bubbles = c.getBubbles();
  assert.ok(bubbles.every(b => b.role === 'coordinator'), 'only the real event made a bubble');
  assert.equal(bubbles.filter(b => b.category === 'thought').length, 1,
    'exactly one bubble for the one real event');
});

test('AC11: displayed text is exactly the runtime payload text, never synthesized', () => {
  const c = new BubbleController();
  c.processEvent({
    type: 'hermes.text', sequence: 1, task_id: 't1',
    payload: { text: 'grep for the adapter in town-view' },
  });
  const bubbles = c.getBubbles();
  assert.equal(bubbles.length, 1);
  assert.equal(bubbles[0].content._streamFragment, 'grep for the adapter in town-view',
    'bubble text is verbatim runtime output');


  const result = categorizeEvent({ type: 'task.completed', task_id: 't2', sequence: 2 });
  assert.ok(!('text' in result!.content) || result!.content._streamFragment === undefined,
    'state bubbles carry no fabricated reasoning text');
});
