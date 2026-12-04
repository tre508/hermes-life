// Derives the task lifecycle stages and chain verification state from a task record, for plain and chained workflows.


export type TaskRec = Record<string, unknown>; 
export interface ChainVerification { disposition?: unknown; blocker?: unknown }
export interface Chain {
    stage?: string;
    status?: string;
    reason?: string;
    next_action?: string;
    

    fingerprint?: string;

    stored_fingerprint?: string;

    project?: string;
    path?: string;
    discovery_id?: unknown;
    curiosity_id?: unknown;
    formulation_id?: unknown;
    goal_id?: unknown;
    task_id?: unknown;
    plan_id?: unknown;
    run_id?: unknown;
    verification?: ChainVerification | null;
}
export type StageState = 'pending' | 'current' | 'complete' | 'blocked' | 'failed';
export interface LifeStage { key: string; label: string; state: StageState; note: string }

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const has = (...args: unknown[]): boolean => args.some(v => v != null && String(v) !== '');

const stage = (key: string, label: string, state: StageState, note = ''): LifeStage => ({ key, label, state, note });
const done = (key: string, label: string, note = ''): LifeStage => stage(key, label, 'complete', note);


function plainLifecycle(t: TaskRec): LifeStage[] {
    const st = str(t.state).toLowerCase();
    const err = str(t.error);
    if (st === 'queued' || st === 'pending') {
        return [
            stage('investigate', 'Investigate', 'current', 'Queued — waiting to start'),
            stage('work', 'Work', 'pending'),
            stage('respond', 'Respond', 'pending'),
        ];
    }
    if (st === 'running') {
        return [
            done('investigate', 'Investigate', 'Investigation started'),
            stage('work', 'Work', 'current', 'Hermes is working'),
            stage('respond', 'Respond', 'pending'),
        ];
    }
    if (st === 'completed') {
        return [
            done('investigate', 'Investigate', 'Investigation complete'),
            done('work', 'Work', 'Work finished'),
            done('respond', 'Respond', has(t.result) ? 'Final answer available' : 'No result text recorded'),
        ];
    }

    return [
        done('investigate', 'Investigate', 'Investigation finished'),
        done('work', 'Work', 'Work stopped'),
        stage('respond', 'Respond', 'failed', err || str(t.state)),
    ];
}


function chainLifecycle(t: TaskRec, c: Chain): LifeStage[] {
    const st = str(t.state).toLowerCase();
    const status = str(c.status);
    const stageName = str(c.stage);
    const next = str(c.next_action);
    const reason = str(c.reason);
    const planned = has(c.plan_id);
    const started = has(c.run_id);
    const ver = c.verification && c.verification.disposition ? str(c.verification.disposition).toLowerCase() : '';
    const reviewed = next === 'none' && stageName === 'history';
    const awaitingReview = next === 'open_review';
    const investigationBroken = /failed|interrupted|cancelled/.test(status) && !planned;

    const buildFailed = /failed|blocked|interrupted/.test(status) && !reviewed;
    let buildState: StageState = reviewed ? 'complete' : buildFailed ? 'failed' : started && !awaitingReview ? 'current' : awaitingReview ? 'complete' : 'pending';
    let buildNote = buildFailed ? reason || status : started && !awaitingReview ? reason || status : '';

    let testState: StageState = reviewed || awaitingReview || ver === 'verified' ? 'complete' : started ? 'current' : 'pending';
    let testNote = ver ? `verification: ${ver}` : testState === 'current' ? 'awaiting verification' : '';

    let completeState: StageState = reviewed ? 'complete' : st === 'failed' && !planned ? 'failed' : 'pending';
    let completeNote = completeState === 'failed' ? str(t.error) || st : '';

    return [
        stage('investigate', 'Investigate', investigationBroken ? 'blocked' : planned || started || reviewed || ['planning', 'build', 'history'].includes(stageName) ? 'complete' : 'current',
            investigationBroken ? reason : planned || reviewed ? 'Investigation complete' : 'Investigating the finding'),
        stage('plan', 'Plan', started || reviewed ? 'complete' : planned ? 'current' : 'pending',
            planned && !started ? (reason || status) : ''),
        stage('build', 'Build', buildState, buildNote),
        stage('test', 'Test', testState, testNote),
        stage('review', 'Review', reviewed ? 'complete' : awaitingReview ? 'current' : 'pending',
            awaitingReview ? 'Candidate awaiting your review' : ''),
        stage('complete', 'Complete', completeState, completeNote),
    ];
}


export function deriveLifecycle(t: TaskRec, c: Chain | null | undefined): LifeStage[] {
    return c ? chainLifecycle(t, c) : plainLifecycle(t);
}
