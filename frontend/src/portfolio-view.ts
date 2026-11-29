/**
 * HL-AUTO-001 Phase 6: Projects portfolio (§26.9).
 *
 * A Work subview (Projects) showing the autonomous portfolio: projects with
 * origin badges and real milestone progress, proposals awaiting approval,
 * ranked opportunities, decision/experience history and budgets. Every state
 * shown comes from backend records — no fabricated progress.
 *
 * Controls hit the real endpoints: proposal approve/reject, project
 * pause/resume/cancel, bounded milestone retry. Live updates arrive through
 * the standard `hermes:event` window event (project./milestone./experience./
 * opportunity./proposal. families).
 */

import { registerKindRenderer, registerSummaryProvider } from './context-inspector.ts';
import { setSelection, openWorkView, openWorkspace, openTask } from './navigation-state.ts';
import { recordRow, sectionHeading, emptyState, shortStamp, titleLine, tabStrip, tableHead, searchInput } from './work-records.ts';

type Project = {
    id: string; name: string; origin: string; remote_path: string; status: string;
    proposal_id?: string | null; spec_sha256?: string | null;
};
/** Row of the project registry (hl_projects via GET /api/projects). */
export type RegisteredProject = {
    name: string; host_path: string; spec_path?: string | null;
    remote_path?: string | null; commit_hash?: string | null; synced_at?: string | null;
};
/** GET /api/projects/{name}/changes response (read-only work-machine workspace diff). */
export type RegisteredChangeSet = {
    project: string; base_commit?: string | null; workspace?: string | null; output: string;
};
type Milestone = {
    id: string; project_name: string; title: string; state: string;
    blocker?: string | null; goal_id?: string | null; acceptance_criteria?: string | null;
    checkpoint?: { attempts?: number } | null;
};
type Proposal = {
    id: string; opportunity_id: string; version: number; title: string;
    status: string; specification: string; estimated_cost?: string | null;
};
type Experience = {
    id: string; project_name: string; classification: string; lesson?: string | null;
    measured_result: string; task_id?: string | null; created_at?: string | null;
};
/** Task row used by the Overview dashboard (GET /api/tasks is a plain array). */
type TaskLite = { id: string; prompt?: string; state?: string; created_at?: string };
type Opportunity = {
    id: string; title: string; status: string; confidence: number;
    evidence_refs?: string[]; score?: number;
};

export type PortfolioState = {
    projects: Project[];
    milestonesByProject: Record<string, Milestone[]>;
    proposals: Proposal[];
    experiences: Experience[];
    opportunities: Opportunity[];
    mode: string;
};

/** Pure state assembly — unit-tested. */
export function assemblePortfolio(
    projects: Project[],
    milestonesByProject: Record<string, Milestone[]>,
    proposals: Proposal[],
    experiences: Experience[],
    opportunities: Opportunity[],
    mode: string,
): PortfolioState {
    return {
        projects: projects.filter(p => p && p.name),
        milestonesByProject,
        proposals: proposals.filter(p => p.status === 'awaiting_approval'),
        experiences,
        opportunities: [...opportunities].sort(
            (a, b) => (b.score ?? b.confidence) - (a.score ?? a.confidence)),
        mode,
    };
}

/** Human-readable project summary for a card. Pure — unit-tested. */
export function projectSummary(project: Project, milestones: Milestone[]): string {
    const total = milestones.length;
    const done = milestones.filter(m => m.state === 'completed').length;
    const blocked = milestones.filter(m => m.state === 'blocked').length;
    const parts = [`${project.origin} · ${project.status}`];
    if (total) parts.push(`milestones ${done}/${total} completed`);
    if (blocked) parts.push(`${blocked} blocked`);
    return parts.join(' · ');
}

/** Which single control the card should offer first, from backend state. Pure. */
export function nextProjectAction(project: Project): 'pause' | 'resume' | null {
    if (project.status === 'active') return 'pause';
    if (project.status === 'paused') return 'resume';
    return null;
}

/** WebSocket event families this panel reacts to (live refresh trigger). Pure.
 * autonomy.* scheduler internals are deliberately excluded (no user-visible meaning). */
export function portfolioEventRelevant(type: string): boolean {
    return /^(project\.|milestone\.|experience\.|opportunity\.|proposal\.)/.test(type);
}

/* =====================================================================
 * HL-WORK-001 M2: registered projects (the project registry, not the
 * autonomous portfolio). All display state derives from GET /api/projects
 * rows; actions POST to the real registry endpoints.
 * ===================================================================== */

/** Sync state strictly from the registry row (never guessed client-side). Pure. */
export function registeredSyncState(p: RegisteredProject): 'synced' | 'not-synchronized' {
    return p.remote_path ? 'synced' : 'not-synchronized';
}

/** One-line card summary: repository, workspace state, autonomous overlap. Pure. */
export function registeredSummary(p: RegisteredProject, autonomousNames: ReadonlySet<string>): string {
    const parts = [p.host_path, registeredSyncState(p) === 'synced' ? 'synced to work machine' : 'not synchronized'];
    if (p.spec_path) parts.push(`spec: ${p.spec_path}`);
    if (autonomousNames.has(p.name)) parts.push('in autonomous portfolio');
    return parts.join(' · ');
}

/** Client-side mirror of the backend register rules (WorkspaceError causes). Pure. */
export function validateRegisterInput(input: { name: string; hostPath: string; specPath?: string }):
    { ok: true; payload: { name: string; host_path: string; spec_path?: string } } | { ok: false; error: string } {
    const name = input.name.trim();
    const hostPath = input.hostPath.trim();
    const specPath = (input.specPath ?? '').trim();
    if (!/^[a-z][a-z0-9-]{1,47}$/.test(name)) {
        return { ok: false, error: 'Name must be lowercase letters, digits or hyphens (2-48 chars, starting with a letter).' };
    }
    if (!hostPath.startsWith('/') || hostPath.length < 2) {
        return { ok: false, error: 'Host path must be an absolute directory path.' };
    }
    if (specPath.startsWith('/')) {
        return { ok: false, error: 'Spec path must be relative to the repository root.' };
    }
    return { ok: true, payload: { name, host_path: hostPath, ...(specPath ? { spec_path: specPath } : {}) } };
}

/** Split the registry's marked `git status`/`git diff` output for display. Pure. */
export function parseChangeOutput(output: string): { statusLines: string[]; diff: string } {
    const STATUS = '---GIT-STATUS---';
    const DIFF = '---GIT-DIFF---';
    const END = '---END-DIFF---';
    const startStatus = output.indexOf(STATUS);
    const startDiff = output.indexOf(DIFF);
    const endDiff = output.indexOf(END);
    if (startStatus < 0 || startDiff < 0) {
        return { statusLines: [], diff: output.trim() || '(no changes reported)' };
    }
    const statusLines = output.slice(startStatus + STATUS.length, startDiff).trim()
        .split('\n').filter(line => line.trim().length > 0);
    const diff = (endDiff > startDiff ? output.slice(startDiff + DIFF.length, endDiff) : '').trim();
    return { statusLines, diff: diff || '(no changes reported)' };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;
const node = (tag: string, text = '', cls = ''): HTMLElement => {
    const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const r = await fetch(path, init);
    if (!r.ok) {
        let detail = '';
        try { detail = JSON.stringify(await r.json()); } catch { /* no body */ }
        throw new Error(`HTTP ${r.status}: ${detail}`);
    }
    return await r.json() as T;
}
const post = <T>(path: string, data?: unknown): Promise<T> =>
    api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }) });

let state: PortfolioState = {
    projects: [], milestonesByProject: {}, proposals: [], experiences: [],
    opportunities: [], mode: 'observe',
};
let selectedProject: string | null = null;
// HL-WORK-001 M2: project-registry state (independent of the autonomy fetch).
let registered: RegisteredProject[] = [];
let registeredError: string | null = null;
let registeredChanges: Record<string, RegisteredChangeSet> = {};
let openChangeSet: string | null = null;
let statusEl: HTMLElement | null = null;
let refreshing = false;
// §4 Overview dashboard inputs (tasks + workflow counts), refreshed with the portfolio.
let overviewTasks: TaskLite[] = [];
let overviewCounts: Record<string, number> = {};
let autonomyEnabled: boolean | null = null;

function setStatus(text: string): void {
    if (statusEl) statusEl.textContent = text;
}

async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
        const [projectsRes, proposalsRes, experiencesRes, rankedRes, configRes, tasksRes, wfRes, autonomyRes] =
            await Promise.all([
                api<{ projects: Project[] }>('/api/autonomy/projects'),
                api<{ proposals: Proposal[] }>('/api/proposals'),
                api<{ experiences: Experience[] }>('/api/autonomy/experiences'),
                api<{ opportunities: Opportunity[] }>('/api/opportunities/ranked'),
                api<{ mode: string }>('/api/autonomy/config'),
                api<TaskLite[]>('/api/tasks').catch(() => [] as TaskLite[]),
                api<{ counts?: Record<string, number> }>('/api/workflow/status').catch(() => ({}) as { counts?: Record<string, number> }),
                api<{ enabled: boolean }>('/api/autonomy').catch(() => null as { enabled: boolean } | null),
            ]);
        autonomyEnabled = autonomyRes ? !!autonomyRes.enabled : null;
        overviewTasks = Array.isArray(tasksRes) ? tasksRes : [];
        overviewCounts = (wfRes.counts && typeof wfRes.counts === 'object') ? wfRes.counts : {};
        const milestonesByProject: Record<string, Milestone[]> = {};
        await Promise.all(projectsRes.projects.map(async p => {
            try {
                const res = await api<{ milestones: Milestone[] }>(
                    `/api/autonomy/projects/${encodeURIComponent(p.name)}/milestones`);
                milestonesByProject[p.name] = res.milestones;
            } catch { milestonesByProject[p.name] = []; }
        }));
        state = assemblePortfolio(projectsRes.projects, milestonesByProject,
            proposalsRes.proposals, experiencesRes.experiences,
            rankedRes.opportunities, configRes.mode);
        render();
        setStatus(`Last refreshed ${new Date().toLocaleTimeString()} · mode: ${state.mode}`);
    } catch (e) {
        setStatus('Portfolio unavailable: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
        refreshing = false;
    }
    // The registry has its own error surface: a failed registry call must
    // never blank the autonomy portfolio below (or the other way around).
    await refreshRegistered();
}

/** Names in the autonomous portfolio, for the registered-card overlap badge. */
function autonomousNames(): Set<string> {
    return new Set(state.projects.map(p => p.name));
}

async function refreshRegistered(): Promise<void> {
    try {
        const res = await api<{ projects: RegisteredProject[] }>('/api/projects');
        registered = res.projects.filter(p => p && p.name);
        registeredError = null;
        // Drop change sets for projects that disappeared from the registry.
        const known = new Set(registered.map(p => p.name));
        for (const name of Object.keys(registeredChanges)) {
            if (!known.has(name)) delete registeredChanges[name];
        }
    } catch (e) {
        registeredError = e instanceof Error ? e.message : String(e);
    }
    renderRegistered();
    // §12: the unified portfolio table includes registered rows — a late
    // registry response must re-render it, not wait for the next interaction.
    renderPortfolioPanel();
}

function renderRegistered(): void {
    const host = $('registered-list');
    if (!host) return;
    host.replaceChildren();
    if (registeredError) {
        host.append(node('p', 'Project registry unavailable: ' + registeredError, 'hint'));
        return;
    }
    if (!registered.length) {
        host.append(node('p', 'No projects registered yet. Register a Git repository below (it must live under the allowed project root).', 'hint'));
        return;
    }
    for (const project of registered) {
        host.append(registeredRow(project));
        // §12: the change-set diff opens as the row's inline detail region.
        if (openChangeSet === project.name) {
            host.append(registeredChangePanel(project.name));
        }
    }
}

/** §12: one compact registry row (Project · workspace state · actions). */
function registeredRow(project: RegisteredProject): HTMLElement {
    const controls: HTMLElement[] = [];
    const inspect = node('button', 'Inspect') as HTMLButtonElement;
    inspect.type = 'button';
    inspect.className = 'wr-btn wr-btn-small';
    inspect.addEventListener('click', () => {
        // Typed selection: the Context Inspector renders this registry row.
        setSelection('overview', { kind: 'project', id: project.name });
    });
    controls.push(inspect);
    const syncBtn = node('button', 'Sync') as HTMLButtonElement;
    syncBtn.type = 'button';
    syncBtn.className = 'wr-btn wr-btn-small';
    syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        try {
            await post(`/api/projects/${encodeURIComponent(project.name)}/sync`);
            await refresh();
        } catch (e) {
            setStatus('Sync failed: ' + (e instanceof Error ? e.message : String(e)));
            syncBtn.disabled = false;
        }
    });
    controls.push(syncBtn);
    const reviewBtn = node('button', 'Review changes') as HTMLButtonElement;
    reviewBtn.type = 'button';
    reviewBtn.className = 'wr-btn wr-btn-small';
    if (registeredSyncState(project) !== 'synced') {
        reviewBtn.disabled = true;
        reviewBtn.title = 'Synchronize the workspace first — changes are diffs inside the work-machine workspace.';
    }
    reviewBtn.addEventListener('click', async () => {
        reviewBtn.disabled = true;
        try {
            const res = await api<RegisteredChangeSet>(
                `/api/projects/${encodeURIComponent(project.name)}/changes`);
            registeredChanges[project.name] = res;
            openChangeSet = openChangeSet === project.name ? null : project.name;
            renderRegistered();
        } catch (e) {
            setStatus('Change review failed: ' + (e instanceof Error ? e.message : String(e)));
        } finally {
            reviewBtn.disabled = false;
        }
    });
    controls.push(reviewBtn);
    const meta: string[] = [registeredSummary(project, autonomousNames())];
    if (project.commit_hash) meta.push(`commit ${project.commit_hash.slice(0, 12)}…`);
    if (project.synced_at) meta.push(`synced ${project.synced_at}`);
    return recordRow({
        title: project.name,
        meta: meta.join(' · '),
        actions: controls,
        selected: openChangeSet === project.name,
    });
}

/** The change-set diff for one registry row, as its inline detail region. */
function registeredChangePanel(name: string): HTMLElement {
    const panel = node('div', '', 'wr-detail registered-changes');
    const changes = registeredChanges[name];
    if (!changes) {
        panel.append(node('p', 'Change set not loaded.', 'hint'));
        return panel;
    }
    const parsed = parseChangeOutput(changes.output);
    panel.append(node('p',
        `Workspace ${changes.workspace ?? 'unknown'} against ${changes.base_commit ?? 'unknown commit'}`,
        'hint'));
    if (parsed.statusLines.length) {
        panel.append(node('p', `Changed files: ${parsed.statusLines.join('; ')}`, 'hint'));
    }
    const pre = node('pre', parsed.diff, 'registered-diff');
    pre.tabIndex = 0;
    panel.append(pre);
    return panel;
}

function render(): void {
    renderOverviewDashboard();
    const list = $('portfolio-list');
    if (!list) return;
    list.replaceChildren();
    if (!state.projects.length) {
        list.append(node('p',
            'No autonomous projects yet. Projects appear here when an approved proposal is bootstrapped, or when a user registers one through the project manager.',
            'hint'));
    }
    for (const project of state.projects) {
        list.append(projectRow(project));
    }
    renderProposals();
    renderOpportunities();
    renderExperiences();
    if (selectedProject) renderDetail(selectedProject);
    renderPortfolioPanel();
}

/* =====================================================================
 * §4 Overview — operational dashboard. Answers: what is happening, what
 * needs my attention, what has been accomplished. Every metric opens its
 * relevant filtered view; counts come from the same records the other
 * Work surfaces read (/api/tasks, /api/workflow/status counts).
 * ===================================================================== */
function renderOverviewDashboard(): void {
    const metricsHost = $('overview-metrics');
    if (!metricsHost) return;
    const running = overviewTasks.filter(t => String(t.state || '') === 'running').length;
    const queued = overviewTasks.filter(t => String(t.state || '') === 'queued').length;
    const completed = overviewTasks.filter(t => String(t.state || '') === 'completed').length;
    const needsDecision = overviewCounts.needs_attention ?? 0;
    metricsHost.replaceChildren();
    const cards: Array<{ label: string; count: number; go: () => void }> = [
        { label: 'Active work', count: running, go: () => openWorkView('tasks') },
        { label: 'Needs decision', count: needsDecision, go: () => openWorkspace('attention') },
        { label: 'Queued work', count: queued, go: () => openWorkView('tasks') },
        { label: 'Completed', count: completed, go: () => openWorkView('results') },
    ];
    for (const card of cards) {
        const b = node('button', '') as HTMLButtonElement;
        b.type = 'button';
        b.className = 'ov-metric';
        b.append(node('strong', String(card.count)), node('span', card.label));
        b.addEventListener('click', card.go);
        metricsHost.append(b);
    }

    const activeHost = $('overview-active');
    if (!activeHost) return;
    activeHost.replaceChildren();
    const active = overviewTasks
        .filter(t => ['running', 'queued'].includes(String(t.state || '')))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    activeHost.append(sectionHeading('Active work'));
    if (!active.length) {
        activeHost.append(emptyState(
            'No operations currently executing.',
            'Submit work from Home or Chat — it appears here while Hermes runs it.'));
        return;
    }
    for (const t of active.slice(0, 8)) {
        const id = String(t.id || '');
        activeHost.append(recordRow({
            title: titleLine(String(t.prompt || 'Task ' + id.slice(0, 8)), 90),
            meta: `Started ${shortStamp(t.created_at)}`,
            state: String(t.state || ''),
            onSelect: () => openTask(id, { destination: 'work' }),
        }));
    }
    renderOverviewAttention();
    renderOverviewProjects();
    renderOverviewOutcomes();
    paintOverviewAutonomy();
}

/** §4 NEEDS YOUR ATTENTION: decisions and blockers from the records already
 *  loaded — proposals awaiting approval first, then blocked milestones. */
function renderOverviewAttention(): void {
    const host = $('overview-attention');
    if (!host) return;
    host.replaceChildren();
    const blocked: Array<{ title: string; meta: string; go: () => void }> = [];
    for (const p of state.proposals) {
        blocked.push({
            title: p.title, meta: `proposal · v${p.version} · awaiting approval`,
            go: () => { openWorkView('portfolio'); selectedPortfolio = { key: 'proposal:' + p.id, kind: 'proposal', id: p.id }; renderPortfolioPanel(); },
        });
    }
    for (const project of state.projects) {
        for (const m of state.milestonesByProject[project.name] ?? []) {
            if (m.state !== 'blocked') continue;
            blocked.push({
                title: m.title, meta: `${project.name} · blocked${m.blocker ? ': ' + m.blocker : ''}`,
                go: () => { openWorkView('portfolio'); selectedPortfolio = { key: 'project:' + project.name, kind: 'project', id: project.name }; renderPortfolioPanel(); },
            });
        }
    }
    host.append(sectionHeading('Needs your attention'));
    if (!blocked.length) {
        host.append(emptyState('Nothing needs your attention.', 'Proposals and blocked milestones surface here when they appear.'));
        return;
    }
    for (const item of blocked.slice(0, 6)) {
        const row = node('div', '', 'task-record-row task-record-row-clickable');
        row.setAttribute('role', 'button'); row.setAttribute('tabindex', '0');
        row.append(node('span', '◉ ' + item.title, 'task-record-title'));
        row.append(node('span', item.meta, 'task-record-cell'));
        const b = node('button', 'Open →', 'wr-btn wr-btn-small') as HTMLButtonElement; b.type = 'button';
        b.addEventListener('click', item.go);
        const cell = node('span', '', 'task-record-cell'); cell.append(b); row.append(cell);
        row.addEventListener('click', (ev) => { if (ev.target !== b) item.go(); });
        host.append(row);
    }
}

/** §4 PROJECT PORTFOLIO: current commitments + View all → Portfolio. */
function renderOverviewProjects(): void {
    const host = $('overview-projects');
    if (!host) return;
    host.replaceChildren();
    const head = sectionHeading('Project portfolio');
    const viewAll = node('button', 'View all →', 'wr-btn wr-btn-small') as HTMLButtonElement; viewAll.type = 'button';
    viewAll.addEventListener('click', () => openWorkView('portfolio'));
    head.append(viewAll);
    host.append(head);
    if (!state.projects.length && !registered.length) {
        host.append(node('p', 'No projects yet — register a repository in Project Portfolio.', 'hint'));
        return;
    }
    host.append(tableHead(['Project', 'Origin', 'Status', 'Next action']));
    for (const p of [...state.projects, ...registered.filter(r => !state.projects.some(a => a.name === r.name))
            .map(r => ({ name: r.name, origin: 'user', status: 'registered' } as Project))].slice(0, 6)) {
        const ms = state.milestonesByProject[p.name] ?? [];
        const action = nextProjectAction(p);
        const row = node('div', '', 'task-record-row task-record-row-clickable');
        row.setAttribute('role', 'button'); row.setAttribute('tabindex', '0');
        const go = () => { openWorkView('portfolio'); selectedPortfolio = { key: 'project:' + p.name, kind: 'project', id: p.name }; renderPortfolioPanel(); };
        row.append(node('span', p.name, 'task-record-title'));
        row.append(node('span', p.origin || 'user', 'task-record-cell'));
        row.append(node('span', p.status, 'task-record-cell'));
        row.append(node('span', ms.length ? `${ms.filter(m => m.state === 'completed').length}/${ms.length}` : '—', 'task-record-cell'));
        row.append(node('span', action === 'pause' ? 'Pause' : action === 'resume' ? 'Resume' : 'Open', 'task-record-cell'));
        row.addEventListener('click', go);
        host.append(row);
    }
}

/** §4 RECENT OUTCOMES: the real outcome records (success/failure classified). */
function renderOverviewOutcomes(): void {
    const host = $('overview-outcomes');
    if (!host) return;
    host.replaceChildren();
    const head = sectionHeading('Recent outcomes');
    const viewAll = node('button', 'View all →', 'wr-btn wr-btn-small') as HTMLButtonElement; viewAll.type = 'button';
    viewAll.addEventListener('click', () => openWorkView('results'));
    head.append(viewAll);
    host.append(head);
    const recent = [...state.experiences].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    if (!recent.length) {
        host.append(emptyState('No outcomes recorded yet.', 'Completed and failed executions land here with their classification.'));
        return;
    }
    for (const exp of recent.slice(0, 5)) {
        const ok = exp.classification === 'success';
        const row = node('div', '', 'task-record-row');
        row.append(node('span', (ok ? '✓ ' : '■ ') + (exp.lesson ?? exp.measured_result), 'task-record-title'));
        row.append(node('span', `${exp.project_name} · ${exp.classification}`, 'task-record-cell'));
        const stampEl = node('span', shortStamp(exp.created_at), 'task-record-cell');
        row.append(stampEl);
        if (exp.task_id) {
            row.classList.add('task-record-row-clickable');
            row.setAttribute('role', 'button'); row.setAttribute('tabindex', '0');
            const go = () => openTask(String(exp.task_id), { destination: 'results' });
            row.addEventListener('click', go);
        }
        host.append(row);
    }
}

/** §4 Autonomy control: read state + enabled toggle (PUT /api/autonomy). */
function paintOverviewAutonomy(): void {
    const status = $('overview-autonomy-status');
    const toggle = $('overview-autonomy-toggle') as HTMLButtonElement | null;
    if (status) status.textContent = autonomyEnabled === null
        ? 'Scheduler state unknown'
        : autonomyEnabled ? 'Scheduler enabled' : 'Scheduler paused';
    if (!toggle) return;
    toggle.textContent = autonomyEnabled === null ? 'Enable autonomy' : autonomyEnabled ? 'Pause autonomy' : 'Enable autonomy';
    toggle.disabled = autonomyEnabled === null;
    toggle.onclick = () => {
        if (autonomyEnabled === null) return;
        toggle.disabled = true;
        void fetch('/api/autonomy', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !autonomyEnabled }) })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(() => refresh())
            .catch(e => setStatus(String(e)));
    };
}

/** §4: one compact project row — Project · Origin/State · next action — with
 *  the card's pause/resume/cancel controls preserved as row actions. */
function projectRow(project: Project): HTMLElement {
    const milestones = state.milestonesByProject[project.name] ?? [];
    const controls: HTMLElement[] = [];
    const open = node('button', 'Inspect') as HTMLButtonElement;
    open.type = 'button';
    open.className = 'wr-btn wr-btn-small';
    open.addEventListener('click', () => {
        selectedProject = project.name;
        renderDetail(project.name);
        // Sidebar shows the project too (registry facts + portfolio summary).
        setSelection('overview', { kind: 'project', id: project.name });
    });
    controls.push(open);
    const action = nextProjectAction(project);
    if (action) {
        const btn = node('button', action === 'pause' ? 'Pause' : 'Resume') as HTMLButtonElement;
        btn.type = 'button';
        btn.className = 'wr-btn wr-btn-small';
        btn.addEventListener('click', async () => {
            try {
                await post(`/api/autonomy/projects/${encodeURIComponent(project.name)}/${action}`);
                await refresh();
            } catch (e) { setStatus(String(e)); }
        });
        controls.push(btn);
    }
    if (project.status === 'active' || project.status === 'paused') {
        const cancel = node('button', 'Cancel…') as HTMLButtonElement;
        cancel.type = 'button';
        cancel.className = 'wr-btn wr-btn-small';
        cancel.addEventListener('click', async () => {
            if (!window.confirm(`Cancel project ${project.name}? Its open milestones will be cancelled.`)) return;
            try {
                await post(`/api/autonomy/projects/${encodeURIComponent(project.name)}/cancel`);
                await refresh();
            } catch (e) { setStatus(String(e)); }
        });
        controls.push(cancel);
    }
    return recordRow({
        title: project.name,
        meta: projectSummary(project, milestones),
        state: project.status,
        actions: controls,
        onSelect: () => {
            selectedProject = project.name;
            renderDetail(project.name);
            setSelection('overview', { kind: 'project', id: project.name });
        },
        selected: selectedProject === project.name,
    });
}

function renderDetail(name: string): void {
    const detail = $('portfolio-detail');
    if (!detail) return;
    detail.replaceChildren();
    const project = state.projects.find(p => p.name === name);
    if (!project) { selectedProject = null; return; }
    detail.append(node('h3', `Project: ${project.name}`));
    detail.append(node('p',
        `work-machine workspace: ${project.remote_path} · spec ${project.spec_sha256 ? project.spec_sha256.slice(0, 12) + '…' : 'n/a'}`,
        'hint'));
    const milestones = state.milestonesByProject[project.name] ?? [];
    if (!milestones.length) {
        detail.append(node('p', 'No milestones recorded for this project yet.', 'hint'));
    }
    for (const m of milestones) {
        const row = node('div', '', 'portfolio-milestone');
        row.append(node('strong', m.title));
        row.append(node('span', ` — ${m.state}`, `milestone-state milestone-${m.state}`));
        if (m.blocker) row.append(node('p', `Blocked: ${m.blocker}`, 'hint'));
        if (m.acceptance_criteria) row.append(node('p', `Acceptance: ${m.acceptance_criteria}`, 'hint'));
        if (m.state === 'blocked' && m.goal_id == null) {
            const retry = node('button', 'Retry (bounded)') as HTMLButtonElement;
            retry.type = 'button';
            retry.addEventListener('click', async () => {
                try {
                    await post(`/api/autonomy/milestones/${encodeURIComponent(m.id)}/retry`);
                    await refresh();
                } catch (e) { setStatus(String(e)); }
            });
            row.append(retry);
        }
        if (m.goal_id) {
            const link = node('button', 'View task →') as HTMLButtonElement;
            link.type = 'button';
            link.addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('hermes:open-task', { detail: { taskId: m.goal_id } }));
            });
            row.append(link);
        }
        detail.append(row);
    }
    const projectExperiences = state.experiences.filter(e => e.project_name === project.name);
    if (projectExperiences.length) {
        detail.append(node('h4', 'Outcome records'));
        for (const exp of projectExperiences.slice(0, 5)) {
            detail.append(node('p', `[${exp.classification}] ${exp.lesson ?? exp.measured_result}`));
        }
    }
}

function renderProposals(): void {
    const host = $('portfolio-proposals');
    if (!host) return;
    host.replaceChildren();
    if (!state.proposals.length) {
        host.append(node('p', 'No proposals awaiting your decision.', 'hint'));
        return;
    }
    for (const proposal of state.proposals) {
        const card = node('article', '', 'portfolio-proposal');
        card.append(node('h4', `${proposal.title} (v${proposal.version})`));
        card.append(node('p', proposal.specification));
        const approve = node('button', 'Approve') as HTMLButtonElement;
        approve.type = 'button';
        approve.addEventListener('click', async () => {
            try {
                await post(`/api/proposals/${encodeURIComponent(proposal.id)}/decision`,
                    { approve: true, rationale: 'Approved from the Projects portfolio' });
                await refresh();
            } catch (e) { setStatus(String(e)); }
        });
        const reject = node('button', 'Reject') as HTMLButtonElement;
        reject.type = 'button';
        reject.addEventListener('click', async () => {
            const reason = window.prompt('Why is this proposal rejected?');
            if (!reason) return;
            try {
                await post(`/api/proposals/${encodeURIComponent(proposal.id)}/decision`,
                    { approve: false, rationale: reason });
                await refresh();
            } catch (e) { setStatus(String(e)); }
        });
        card.append(approve, reject);
        host.append(card);
    }
}

function renderOpportunities(): void {
    const host = $('portfolio-opportunities');
    if (!host) return;
    host.replaceChildren();
    if (!state.opportunities.length) {
        host.append(node('p', 'No candidate opportunities yet. Run an opportunity scan from Discover.', 'hint'));
        return;
    }
    for (const opportunity of state.opportunities.slice(0, 8)) {
        const score = opportunity.score ?? opportunity.confidence;
        host.append(node('p',
            `${opportunity.title} — confidence ${opportunity.confidence.toFixed(2)}, score ${Number(score).toFixed(2)} [${opportunity.status}]`));
    }
}

function renderExperiences(): void {
    const host = $('portfolio-experiences');
    if (!host) return;
    host.replaceChildren();
    if (!state.experiences.length) {
        host.append(node('p', 'No outcome records yet.', 'hint'));
        return;
    }
    for (const exp of state.experiences.slice(0, 8)) {
        const taskId = exp.task_id ? String(exp.task_id) : '';
        const row = node('p', `[${exp.classification}] ${exp.project_name}: ${exp.lesson ?? exp.measured_result}`);
        if (taskId) {
            row.classList.add('outcome-link');
            row.setAttribute('role', 'button');
            row.tabIndex = 0;
            row.title = 'Open the task that produced this outcome';
            const go = () => openTask(taskId, { destination: 'results' });
            row.addEventListener('click', go);
            row.addEventListener('keydown', (ev) => {
                if ((ev as KeyboardEvent).key === 'Enter' || (ev as KeyboardEvent).key === ' ') { ev.preventDefault(); go(); }
            });
        }
        host.append(row);
    }
}

// Projects-view inspector card (registered once; reads live registry state).
registerKindRenderer('project', (sel, body) => {
    const p = registered.find(r => r.name === sel.id);
    const auto = state.projects.find(a => a.name === sel.id);
    if (!p && !auto) {
        body.append(node('p', 'This project is not loaded right now.', 'hint'));
        return;
    }
    body.append(node('strong', sel.id));
    if (p) {
        body.append(node('p', registeredSummary(p, autonomousNames())));
        body.append(node('p', p.remote_path ? `work-machine workspace: ${p.remote_path}` : 'No work-machine workspace synchronized yet.', 'hint'));
        if (p.commit_hash) {
            body.append(node('p', `Base commit ${p.commit_hash.slice(0, 12)}…` +
                (p.synced_at ? ` · synced ${p.synced_at}` : ''), 'hint'));
        }
    }
    if (auto) {
        body.append(node('p', projectSummary(auto, state.milestonesByProject[auto.name] ?? [])));
        // Depth: current operations, outcomes and next actions from the same
        // autonomy records the Projects view renders — not a second truth.
        const ms = state.milestonesByProject[auto.name] ?? [];
        const done = ms.filter(m => m.state === 'completed').length;
        const failed = ms.filter(m => m.state === 'failed').length;
        const active = ms.filter(m => !['completed', 'failed', 'cancelled'].includes(m.state));
        if (active.length) {
            body.append(node('p', `Current operations (${active.length}):`));
            const ul = document.createElement('ul');
            for (const m of active.slice(0, 5)) ul.append(node('li', `${m.title} — ${m.state}`));
            body.append(ul);
        } else body.append(node('p', 'No active milestones.', 'hint'));
        if (done || failed) body.append(node('p', `Outcomes: ${done} completed · ${failed} failed.`));
        const evidence = node('p', `Evidence: execution records in Activity${failed ? ', failure evidence in Build' : ''}.`, 'hint');
        body.append(evidence);
        const actions = document.createElement('div');
        actions.append(node('button', 'Open execution records in Activity'));
        actions.lastElementChild!.addEventListener('click', () => void openWorkspace('activity'));
        const b2 = node('button', 'Open Build for implementation runs');
        b2.addEventListener('click', () => openWorkView('builds'));
        actions.append(b2);
        body.append(actions);
    }
    body.append(node('p', 'Sync and change-review actions are on the project card.', 'hint'));
});

registerSummaryProvider('overview', () => ({
    line: 'Select a project card to see it here.',
    chips: registered.length ? [{ label: 'registered', count: registered.length }] : undefined,
}));

function wireRegisterForm(): void {
    const form = $('registered-form') as HTMLFormElement | null;
    const submit = $('registered-submit') as HTMLButtonElement | null;
    const errEl = $('registered-error');
    if (!form || !submit) return;
    form.addEventListener('submit', async ev => {
        ev.preventDefault();
        const read = (id: string): string =>
            ((document.getElementById(id) as HTMLInputElement | null)?.value ?? '');
        const parsed = validateRegisterInput({
            name: read('registered-name'),
            hostPath: read('registered-host-path'),
            specPath: read('registered-spec-path'),
        });
        if (!parsed.ok) {
            if (errEl) { errEl.hidden = false; errEl.textContent = parsed.error; }
            return;
        }
        submit.disabled = true;
        try {
            await post('/api/projects', parsed.payload);
            if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
            for (const input of Array.from(form.querySelectorAll<HTMLInputElement>('input'))) input.value = '';
            $('registered-register')?.removeAttribute('open');
            await refresh();
        } catch (e) {
            if (errEl) { errEl.hidden = false; errEl.textContent = e instanceof Error ? e.message : String(e); }
        } finally {
            submit.disabled = false;
        }
    });
}

export function installPortfolio(): void {
    const panel = $('workview-overview');
    if (!panel || panel.dataset.portfolioInstalled === '1') return;
    panel.dataset.portfolioInstalled = '1';
    statusEl = $('portfolio-status');
    const refreshBtn = $('portfolio-refresh') as HTMLButtonElement | null;
    refreshBtn?.addEventListener('click', () => void refresh());
    wireRegisterForm();
    window.addEventListener('hermes:event', ((evt: CustomEvent) => {
        const type = String((evt.detail as { type?: string })?.type ?? '');
        if (portfolioEventRelevant(type)) void refresh();
    }) as EventListener);
    void refresh();
}

// Self-wiring (redesign §4): this module is imported exactly once by the shell
// and the Overview panel ships in the static markup — install on load. The
// dataset flag keeps it idempotent if a later caller exists.
installPortfolio();

/* =====================================================================
 * §12 Project Portfolio — ONE strategic surface over every project record:
 * autonomous projects (origin autonomous), user-registered repositories
 * (origin user) and proposals awaiting approval (origin proposal). Tabs use
 * only backend states — Active / Proposed / Paused / Cancelled; no invented
 * Completed/Archived categories. Register form + all actions preserved.
 * ===================================================================== */
type PfTab = 'all' | 'active' | 'proposed' | 'paused' | 'cancelled';
let pfTab: PfTab = 'all';
let pfQuery = '';
let pfOrigin = '';
let selectedPortfolio: { key: string; kind: 'project' | 'registered' | 'proposal'; id: string } | null = null;

interface PfRow {
    key: string;
    kind: 'project' | 'registered' | 'proposal';
    id: string;
    name: string;
    origin: string;
    status: string;
    milestonesDone: number;
    milestonesTotal: number;
    next: string;
    project?: Project;
    registered?: RegisteredProject;
    proposal?: Proposal;
}

function portfolioRows(): PfRow[] {
    const rows: PfRow[] = [];
    for (const p of state.projects) {
        const ms = state.milestonesByProject[p.name] ?? [];
        const action = nextProjectAction(p);
        rows.push({
            key: 'project:' + p.name, kind: 'project', id: p.name, name: p.name,
            origin: p.origin || 'autonomous', status: p.status,
            milestonesDone: ms.filter(m => m.state === 'completed').length,
            milestonesTotal: ms.length,
            next: action === 'pause' ? 'Pause' : action === 'resume' ? 'Resume' : p.status === 'cancelled' ? '—' : 'Inspect',
            project: p,
        });
    }
    for (const r of registered) {
        if (state.projects.some(p => p.name === r.name)) continue; // already shown as autonomous
        rows.push({
            key: 'registered:' + r.name, kind: 'registered', id: r.name, name: r.name,
            origin: 'user', status: 'registered',
            milestonesDone: 0, milestonesTotal: 0,
            next: registeredSyncState(r) === 'synced' ? 'Review changes' : 'Sync',
            registered: r,
        });
    }
    for (const p of state.proposals) {
        rows.push({
            key: 'proposal:' + p.id, kind: 'proposal', id: p.id, name: p.title,
            origin: 'proposal', status: 'awaiting_approval',
            milestonesDone: 0, milestonesTotal: 0, next: 'Decide', proposal: p,
        });
    }
    return rows;
}

function renderPortfolioPanel(): void {
    const host = $('portfolio-panel');
    if (!host) return;
    host.replaceChildren();
    const rows = portfolioRows();
    const tabs: Array<[PfTab, string, number]> = [
        ['all', 'All', rows.length],
        ['active', 'Active', rows.filter(r => r.status === 'active').length],
        ['proposed', 'Proposed', rows.filter(r => r.kind === 'proposal').length],
        ['paused', 'Paused', rows.filter(r => r.status === 'paused').length],
        ['cancelled', 'Cancelled', rows.filter(r => r.status === 'cancelled').length],
    ];
    host.append(tabStrip(tabs.map(([id, label, count]) => ({ id, label, count })), pfTab, id => { pfTab = id as PfTab; renderPortfolioPanel(); }));
    const toolbar = node('div', '', 'wr-toolbar');
    const left = node('div', '', 'wr-toolbar-left');
    left.append(searchInput('Search projects…', q => { pfQuery = q; renderPortfolioPanel(); }, pfQuery));
    const originSelect = document.createElement('select');
    originSelect.className = 'hl415-filter'; originSelect.setAttribute('aria-label', 'Filter by origin');
    originSelect.append(new Option('Origin', ''), new Option('User', 'user'), new Option('Autonomous', 'autonomous'));
    originSelect.value = pfOrigin;
    originSelect.addEventListener('change', () => { pfOrigin = originSelect.value; renderPortfolioPanel(); });
    left.append(originSelect);
    toolbar.append(left);
    host.append(toolbar);
    const visible = rows.filter(r => (pfTab === 'all'
        ? true
        : pfTab === 'proposed' ? r.kind === 'proposal'
        : r.status === pfTab)
        && (!pfOrigin || r.origin === pfOrigin)
        && (!pfQuery || r.name.toLowerCase().includes(pfQuery)));
    if (!visible.length) {
        host.append(emptyState(
            rows.length ? 'No projects in this view.' : 'No projects yet.',
            rows.length ? 'Try another tab or clear the filters.'
                : 'Projects appear when you register a repository or an approved proposal is bootstrapped.'));
        return;
    }
    host.append(tableHead(['Project', 'Origin', 'Status', 'Milestones', 'Next action']));
    for (const row of visible) {
        const el = node('div', '', 'task-record-row');
        if (selectedPortfolio?.key === row.key) el.classList.add('task-record-row-selected');
        el.append(node('span', row.name, 'task-record-title'));
        el.append(node('span', row.origin, 'task-record-cell'));
        el.append(node('span', row.status, 'task-record-cell'));
        el.append(node('span', row.milestonesTotal ? `${row.milestonesDone}/${row.milestonesTotal}` : '—', 'task-record-cell'));
        el.append(node('span', row.next, 'task-record-cell'));
        el.classList.add('task-record-row-clickable');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        const open = () => { selectedPortfolio = { key: row.key, kind: row.kind, id: row.id }; renderPortfolioPanel(); };
        el.addEventListener('click', open);
        el.addEventListener('keydown', (ev) => {
            if ((ev as KeyboardEvent).key === 'Enter' || (ev as KeyboardEvent).key === ' ') { ev.preventDefault(); open(); }
        });
        host.append(el);
    }
    if (selectedPortfolio) renderPortfolioDetail(host);
}

function renderPortfolioDetail(host: HTMLElement): void {
    const sel = selectedPortfolio!;
    const detail = node('section', '', 'hl415-detail');
    if (sel.kind === 'proposal') {
        const proposal = state.proposals.find(p => p.id === sel.id);
        if (!proposal) { selectedPortfolio = null; return; }
        detail.append(node('h3', `${proposal.title} (v${proposal.version})`, 'hl415-detail-title'));
        detail.append(node('p', 'A proposal awaiting your decision. Approving bootstraps the project; nothing runs until its milestones are scheduled.', 'hl415-caption'));
        detail.append(node('pre', proposal.specification || '(no specification)'));
        if (proposal.estimated_cost) detail.append(node('p', `Estimated cost: ${proposal.estimated_cost}`, 'hl415-caption'));
        const actions = node('div', '', 'hl415-actions');
        const approve = node('button', 'Approve', 'wr-btn') as HTMLButtonElement; approve.type = 'button';
        approve.addEventListener('click', async () => {
            try { await post(`/api/proposals/${encodeURIComponent(proposal.id)}/decision`, { approve: true, rationale: 'Approved from the Project Portfolio' }); selectedPortfolio = null; await refresh(); }
            catch (e) { setStatus(String(e)); }
        });
        const reject = node('button', 'Reject', 'wr-btn') as HTMLButtonElement; reject.type = 'button';
        reject.addEventListener('click', async () => {
            const reason = window.prompt('Why is this proposal rejected?');
            if (!reason) return;
            try { await post(`/api/proposals/${encodeURIComponent(proposal.id)}/decision`, { approve: false, rationale: reason }); selectedPortfolio = null; await refresh(); }
            catch (e) { setStatus(String(e)); }
        });
        actions.append(approve, reject);
        detail.append(actions);
        host.append(detail);
        return;
    }
    if (sel.kind === 'registered') {
        const reg = registered.find(r => r.name === sel.id);
        if (!reg) { selectedPortfolio = null; return; }
        detail.append(node('h3', reg.name, 'hl415-detail-title'));
        detail.append(node('p', registeredSummary(reg, autonomousNames()), 'hl415-caption'));
        if (reg.commit_hash) detail.append(node('p', `Base commit ${reg.commit_hash.slice(0, 12)}…${reg.synced_at ? ' · synced ' + reg.synced_at : ''}`, 'hl415-caption'));
        const actions = node('div', '', 'hl415-actions');
        const syncBtn = node('button', 'Sync', 'wr-btn') as HTMLButtonElement; syncBtn.type = 'button';
        syncBtn.addEventListener('click', async () => {
            syncBtn.disabled = true;
            try { await post(`/api/projects/${encodeURIComponent(reg.name)}/sync`); await refresh(); }
            catch (e) { setStatus('Sync failed: ' + (e instanceof Error ? e.message : String(e))); syncBtn.disabled = false; }
        });
        actions.append(syncBtn);
        const reviewBtn = node('button', 'Review changes', 'wr-btn') as HTMLButtonElement; reviewBtn.type = 'button';
        if (registeredSyncState(reg) !== 'synced') { reviewBtn.disabled = true; reviewBtn.title = 'Synchronize the workspace first.'; }
        reviewBtn.addEventListener('click', async () => {
            reviewBtn.disabled = true;
            try {
                registeredChanges[reg.name] = await api<RegisteredChangeSet>(`/api/projects/${encodeURIComponent(reg.name)}/changes`);
                openChangeSet = reg.name;
                renderRegistered();
                renderPortfolioPanel(); // §12 detail re-renders with the diff inline
            } catch (e) { setStatus('Change review failed: ' + (e instanceof Error ? e.message : String(e))); reviewBtn.disabled = false; }
        });
        actions.append(reviewBtn);
        detail.append(actions);
        const changes = registeredChanges[reg.name];
        if (openChangeSet === reg.name && changes) {
            const parsed = parseChangeOutput(changes.output);
            detail.append(node('h4', 'Workspace changes', 'hl415-plan-h'));
            if (parsed.statusLines.length) detail.append(node('p', 'Changed files: ' + parsed.statusLines.join('; '), 'hl415-caption'));
            detail.append(node('pre', parsed.diff, 'registered-diff'));
        }
        host.append(detail);
        return;
    }
    // Autonomous project detail — milestones, outcome records, controls.
    const project = state.projects.find(p => p.name === sel.id);
    if (!project) { selectedPortfolio = null; return; }
    detail.append(node('h3', project.name, 'hl415-detail-title'));
    detail.append(node('p', projectSummary(project, state.milestonesByProject[project.name] ?? []), 'hl415-caption'));
    detail.append(node('p', `work-machine workspace: ${project.remote_path} · spec ${project.spec_sha256 ? project.spec_sha256.slice(0, 12) + '…' : 'n/a'}`, 'hl415-caption'));
    const controls = node('div', '', 'hl415-actions');
    const action = nextProjectAction(project);
    if (action) {
        const b = node('button', action === 'pause' ? 'Pause' : 'Resume', 'wr-btn') as HTMLButtonElement; b.type = 'button';
        b.addEventListener('click', async () => {
            try { await post(`/api/autonomy/projects/${encodeURIComponent(project.name)}/${action}`); await refresh(); }
            catch (e) { setStatus(String(e)); }
        });
        controls.append(b);
    }
    if (project.status === 'active' || project.status === 'paused') {
        const cancel = node('button', 'Cancel…', 'wr-btn') as HTMLButtonElement; cancel.type = 'button';
        cancel.addEventListener('click', async () => {
            if (!window.confirm(`Cancel project ${project.name}? Its open milestones will be cancelled.`)) return;
            try { await post(`/api/autonomy/projects/${encodeURIComponent(project.name)}/cancel`); await refresh(); }
            catch (e) { setStatus(String(e)); }
        });
        controls.append(cancel);
    }
    if (controls.children.length) detail.append(controls);
    detail.append(node('h4', 'Milestones', 'hl415-plan-h'));
    const milestones = state.milestonesByProject[project.name] ?? [];
    if (!milestones.length) detail.append(node('p', 'No milestones recorded for this project yet.', 'hl415-caption'));
    for (const m of milestones) {
        const row = node('div', '', 'portfolio-milestone');
        row.append(node('strong', m.title));
        row.append(node('span', ` — ${m.state}`, `milestone-state milestone-${m.state}`));
        if (m.blocker) row.append(node('p', `Blocked: ${m.blocker}`, 'hint'));
        if (m.acceptance_criteria) row.append(node('p', `Acceptance: ${m.acceptance_criteria}`, 'hint'));
        if (m.state === 'blocked' && m.goal_id == null) {
            const retry = node('button', 'Retry (bounded)', 'wr-btn') as HTMLButtonElement; retry.type = 'button';
            retry.addEventListener('click', async () => {
                try { await post(`/api/autonomy/milestones/${encodeURIComponent(m.id)}/retry`); await refresh(); }
                catch (e) { setStatus(String(e)); }
            });
            row.append(retry);
        }
        if (m.goal_id) {
            const link = node('button', 'View task →', 'wr-btn') as HTMLButtonElement; link.type = 'button';
            link.addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('hermes:open-task', { detail: { taskId: m.goal_id } }));
            });
            row.append(link);
        }
        detail.append(row);
    }
    const projectExperiences = state.experiences.filter(e => e.project_name === project.name);
    detail.append(node('h4', 'Outcome records', 'hl415-plan-h'));
    if (!projectExperiences.length) detail.append(node('p', 'No outcome records yet.', 'hl415-caption'));
    for (const exp of projectExperiences.slice(0, 5)) {
        detail.append(node('p', `[${exp.classification}] ${exp.lesson ?? exp.measured_result}`));
    }
    host.append(detail);
}
