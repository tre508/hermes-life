// Tests work pipeline rendering: the full chain including Applied, no fabricated stages for planless chains, current-stage marks, and stage surface resolution.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    chainStages, stageMark, currentStageOf, stageJump,
} from '../src/work-lifecycle.ts';

const fullChain = {
    discovery_id: 'd1', curiosity_id: null, formulation_id: 'f1', goal_id: 'g1',
    task_id: 't1', plan_id: 'p1', run_id: 'r1', verification: null,
    run_state: 'candidate_passed', plan_state: 'approved', goal_state: 'completed',
};

test('full chain renders the whole pipeline including Applied', () => {
    const stages = chainStages(fullChain).map(s => s.key);
    assert.deepEqual(stages, ['discovery', 'goal', 'investigation', 'plan', 'build', 'review', 'applied']);
});

test('research chain without a plan shows NO build pipeline (no fabricated stages)', () => {
    const stages = chainStages({ discovery_id: 'd', goal_id: 'g', task_id: 't' }).map(s => s.key);
    assert.deepEqual(stages, ['discovery', 'goal', 'investigation']);
});

test('current stage from linked record states', () => {
    assert.equal(currentStageOf(fullChain), 'review');            
    assert.equal(currentStageOf({ ...fullChain, run_state: 'implementing' }), 'build');
    assert.equal(currentStageOf({ ...fullChain, run_state: 'applied' }), 'applied');
    assert.equal(currentStageOf({ plan_id: 'p', run_id: null }), 'plan');
    assert.equal(currentStageOf({ goal_id: 'g', task_id: 't' }), 'investigation');
    assert.equal(currentStageOf({ discovery_id: 'd' }), 'discovery');
});

test('marks: done behind the current stage, ● on it, ○ ahead, stages without records stay silent', () => {
    const stages = chainStages(fullChain);
    const current = 'plan';
    assert.equal(stageMark(stages[0], current), 'done');   
    assert.equal(stageMark(stages[2], current), 'done');   
    assert.equal(stageMark(stages[3], current), 'current'); 
    assert.equal(stageMark(stages[4], current), 'pending'); 
    const goalless = { key: 'goal', label: 'Goal', id: null } as { key: string; label: string; id: string | null };
    assert.equal(stageMark(goalless, current), 'none');
});

test('every linked stage resolves to a real surface', () => {
    const jumps = chainStages(fullChain).map(s => stageJump(s));
    assert.equal(jumps[0]?.view, 'discoveries');
    assert.equal(jumps[2]?.view, 'tasks');
    assert.equal(jumps[3]?.view, 'plans');
    assert.equal(jumps[4]?.view, 'builds');
    assert.equal(jumps[5]?.view, 'builds');
    assert.equal(stageJump({ key: 'applied', label: 'Applied', id: null } as { key: string; id: string | null }), null);
});
