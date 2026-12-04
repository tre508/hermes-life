// Renders chain lifecycle strips for work views: stage marks, jump navigation and cached chain loading.


const s = (x: unknown): string => (typeof x === 'string' ? x : x == null ? '' : String(x));

export interface Chain {
    discovery_id?: string | null;
    curiosity_id?: string | null;
    formulation_id?: string | null;
    goal_id?: string | null;
    task_id?: string | null;
    plan_id?: string | null;
    run_id?: string | null;
    verification?: { disposition?: unknown; blocker?: unknown; attempt?: unknown } | null;

    run_state?: string | null;
    plan_state?: string | null;
    goal_state?: string | null;

    stage?: string | null;

    status?: string | null;
    reason?: string | null;
    next_action?: string | null;
}

export type StageJump = { view: 'discoveries' | 'goals' | 'plans' | 'builds' | 'reviews' | 'tasks'; id?: string };

export function chainStages(chain: Chain): Array<{ key: string; label: string; id: string | null }> {
    const hasPlan = Boolean(chain.plan_id);
    const stages = [
        { key: 'discovery', label: 'Discovery', id: s(chain.discovery_id) || null },
        { key: 'goal', label: 'Goal', id: s(chain.goal_id) || null },
        { key: 'investigation', label: 'Investigation', id: s(chain.task_id) || null },
        ...(hasPlan ? [
            { key: 'plan', label: 'Plan', id: s(chain.plan_id) || null },
            { key: 'build', label: 'Build', id: s(chain.run_id) || null },
            { key: 'review', label: 'Review', id: s(chain.run_id) || null },
            { key: 'applied', label: 'Applied', id: s(chain.run_id) || null },
        ] : []),
    ];
    return stages;
}

export function stageMark(stage: { key: string; id: string | null }, current: string): 'done' | 'current' | 'pending' | 'none' {
    if (!stage.id) return 'none';
    const order = ['discovery', 'goal', 'investigation', 'plan', 'build', 'review', 'applied'];
    const stageIdx = order.indexOf(stage.key);
    const currentIdx = order.indexOf(current);
    if (stageIdx < currentIdx) return 'done';
    if (stageIdx === currentIdx) return 'current';
    return 'pending';
}


export function stageJump(stage: { key: string; id: string | null }): StageJump | null {
    if (!stage.id) return null;
    switch (stage.key) {
        case 'discovery': return { view: 'discoveries', id: stage.id };
        case 'goal': return { view: 'goals', id: stage.id };
        case 'investigation': return { view: 'tasks', id: stage.id };
        case 'plan': return { view: 'plans', id: stage.id };
        case 'build':
        case 'review': return { view: 'builds', id: stage.id };
        case 'applied': return { view: 'builds', id: stage.id };
        default: return null;
    }
}

const node = (tag: string, text = '', cls = ''): HTMLElement => {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
};

export interface StripOptions {
    

    onNavigate?: (jump: StageJump) => void;
}

export function currentStageOf(chain: Chain): string {
    const runState = s((chain as Chain & { run_state?: unknown }).run_state).toLowerCase();
    if (chain.run_id) {
        if (runState === 'applied') return 'applied';
        if (['candidate_passed', 'candidate_failed', 'evaluation_error', 'failed', 'interrupted'].includes(runState)) return 'review';
        return 'build';
    }
    if (chain.plan_id) return 'plan';
    if (chain.task_id || chain.goal_id) return 'investigation';
    if (chain.discovery_id) return 'discovery';
    return 'investigation';
}

export function lifecycleStrip(chain: Chain, opts: StripOptions = {}): HTMLElement {
    const strip = node('div', '', 'lc-strip');
    const current = currentStageOf(chain);
    const stages = chainStages(chain);
    stages.forEach((stage, idx) => {
        const mark = stageMark(stage, current);
        if (idx > 0) strip.append(node('span', '→', 'lc-arrow'));
        const jump = stageJump(stage);
        const chip = node(mark === 'none' ? 'span' : 'button', '', 'lc-stage lc-' + mark);
        chip.append(node('span', mark === 'done' ? '✓' : mark === 'current' ? '●' : '○', 'lc-glyph'),
                    node('span', stage.label, 'lc-label'));
        if (chip instanceof HTMLButtonElement) {
            chip.type = 'button';
            chip.title = 'Open this ' + stage.label + ' record';
            chip.addEventListener('click', () => {
                if (!jump) return;
                if (opts.onNavigate) opts.onNavigate(jump);
                else defaultNavigate(jump);
            });
        }
        strip.append(chip);
    });
    if (!chain.plan_id && stages.length <= 3) {
        strip.append(node('span', '· no build pipeline for this work', 'lc-note'));
    }


    const reason = s(chain.reason);
    if (reason) strip.append(node('span', reason, 'lc-reason'));
    return strip;
}

function defaultNavigate(jump: StageJump): void {


    void import('./navigation-state.ts').then((nav) => {
        if (jump.view === 'tasks' && jump.id) {
            nav.openTask(jump.id, { destination: 'work' });
            return;
        }
        if (jump.view === 'discoveries' || jump.view === 'goals' || jump.view === 'plans'
            || jump.view === 'builds' || jump.view === 'reviews') {
            nav.openWorkView(jump.view);
            if (jump.id) nav.setSelection(jump.view, { kind: jump.view === 'discoveries' ? 'discovery' : jump.view === 'goals' ? 'goal' : jump.view === 'plans' ? 'plan' : 'build', id: jump.id });
        }
    });
}


let chainsCache: { at: number; chains: Record<string, Chain> } | null = null;
const CHAINS_TTL_MS = 15000;

export async function loadChains(force = false): Promise<Record<string, Chain>> {
    if (!force && chainsCache && Date.now() - chainsCache.at < CHAINS_TTL_MS) return chainsCache.chains;
    const res = await fetch('/api/workflow/status');
    if (!res.ok) return chainsCache ? chainsCache.chains : {};
    const snap = await res.json() as { chains?: Record<string, Chain> };
    chainsCache = { at: Date.now(), chains: snap.chains || {} };
    return chainsCache.chains;
}

export async function mountLifecycleStrip(host: HTMLElement, recordId: string, opts: StripOptions = {}): Promise<void> {
    try {
        const chains = await loadChains();
        const chain = chains[recordId];
        if (chain) host.replaceChildren(lifecycleStrip(chain, opts));
    } catch { /* strip is decoration; the surface still works without it */ }
}
