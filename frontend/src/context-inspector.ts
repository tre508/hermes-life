// Inspector panel that renders details for the current selection (task, discovery, resident, bubble and more) via pluggable per-kind renderers and workspace summary providers.


import { getValidSelection, getCurrentWorkspace, getCurrentWorkView, onNavigationChange, onSelectionChange, setSelection, viewAccepts, openTask, openActivityForTask, openWorkspace, openWorkView } from './navigation-state.ts';
import type { Selection, SelectionKind, WorkView, Workspace } from './navigation-state';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;


export type InspectorKind = SelectionKind | 'resident' | 'bubble';

export const KIND_LABEL: Record<InspectorKind, string> = {
    task: 'Task',
    discovery: 'Discovery',
    goal: 'Goal',
    plan: 'Plan',
    build: 'Implementation run',
    project: 'Project',
    room: 'Location',
    resident: 'Resident',
    bubble: 'Execution event',
};


export interface ResidentEventLine {
    type: string;
    sequence: number | null;

    timestamp: string | null;
}


export interface ResidentRecord {
    name: string;
    title: string;
    state: string;

    operation: string;

    rows: Array<[string, string]>;
    taskId: string | null;

    events: ResidentEventLine[];
    

    view: string;
    workspace?: Workspace;
    workView?: WorkView;
}


export interface ResidentSelection { kind: 'resident'; id: string; record: ResidentRecord; }


export interface BubbleRecord {
    id: string;
    role: string;
    category: string;
    createdAt: number;
    headline: string;
    details: string | null;
    toolName: string | null;
    toolTarget: string | null;
    status: string | null;
    taskId: string | null;
    sequence: number | null;
    startTime: number | null;
    endTime: number | null;
}
export interface BubbleSelection { kind: 'bubble'; id: string; record: BubbleRecord; }

export type InspectorSelection = Selection | ResidentSelection | BubbleSelection;


export interface WorkspaceSummary {
    line: string;

    chips?: Array<{ label: string; count: number }>;
}

type KindRenderer = (sel: InspectorSelection, body: HTMLElement) => void;
type SummaryProvider = () => WorkspaceSummary | null;

const kindRenderers = new Map<InspectorKind, KindRenderer>();
const summaryProviders = new Map<WorkView, SummaryProvider>();


export function registerKindRenderer(kind: InspectorKind, fn: KindRenderer) {
    kindRenderers.set(kind, fn);
}


export function registerSummaryProvider(view: WorkView, fn: SummaryProvider) {
    summaryProviders.set(view, fn);
}

let inspectorSelection: InspectorSelection | null = null;


export function setInspectorSelection(sel: InspectorSelection | null): void {
    inspectorSelection = sel;
    render();
}

export function getInspectorSelection(): InspectorSelection | null {
    return inspectorSelection;
}

function panelElements(): { panel: HTMLElement | null; body: HTMLElement | null } {
    return { panel: $('ctx-inspector'), body: $('ctx-inspector-body') };
}


export function clearSelection(view: WorkView) {
    setSelection(view, null);
}

function render() {
    const { panel, body } = panelElements();
    if (!panel || !body) return;


    const aside = $('contextual-panel');
    const syncAside = () => { if (aside) aside.hidden = panel.hidden; };
    const ctxHome = $('ctx-home');
    const ws = getCurrentWorkspace();
    const onWorld = ws === 'home';

    const roomSel = onWorld ? inspectorSelection ?? getValidSelection('home') : null;
    if (ctxHome) ctxHome.hidden = !(onWorld && !roomSel);

    const ctxOverview = $('ctx-overview');
    if (ctxOverview) ctxOverview.hidden = !onWorld;


    if (!onWorld && ws !== 'work') {
        panel.hidden = true;


        if (aside) aside.hidden = true;
        return;
    }
    if (onWorld) {


        if (aside) aside.hidden = false;


        if (!roomSel) {
            panel.hidden = true;
            return;
        }
        panel.hidden = false;

        const renderer = kindRenderers.get(roomSel.kind);
        const next = document.createElement('div');
        if (renderer) renderer(roomSel, next);
        if (next.innerHTML !== body.innerHTML) body.replaceChildren(...Array.from(next.childNodes));
        return;
    }

    syncAside();
    const view = getCurrentWorkView();

    const owned = inspectorSelection && viewAccepts(view, inspectorSelection as Selection) ? inspectorSelection : null;
    const sel = getValidSelection(view) ?? owned;
    if (sel) {
        panel.hidden = false;
        body.replaceChildren();
        const renderer = kindRenderers.get(sel.kind);
        if (renderer) {
            renderer(sel, body);
        } else {


            const h = document.createElement('strong');
            h.textContent = KIND_LABEL[sel.kind];
            const p = document.createElement('p');
            p.textContent = `Selected ${sel.kind}: ${sel.id}`;
            body.append(h, p);
        }
        syncAside();
        return;
    }

    const summary = summaryProviders.get(view)?.() ?? null;
    if (summary) {
        panel.hidden = false;
        body.replaceChildren();
        const h = document.createElement('strong');
        h.textContent = view.charAt(0).toUpperCase() + view.slice(1);
        body.append(h);
        const p = document.createElement('p');
        p.textContent = summary.line;
        body.append(p);
        if (summary.chips?.length) {
            const chips = document.createElement('p');
            chips.className = 'ctx-summary-chips';
            chips.textContent = summary.chips.map(c => `${c.count} ${c.label}`).join(' · ');
            body.append(chips);
        }
        syncAside();
        return;
    }
    panel.hidden = true;
    syncAside();
}

registerKindRenderer('bubble', (sel, body) => {
    if (sel.kind !== 'bubble') return;
    const r = sel.record;
    const card = document.createElement('div');
    card.className = 'town-card';
    if (r.status) card.dataset.state = r.status;
    const heading = document.createElement('strong');
    heading.textContent = r.headline;
    const facts = document.createElement('ul');
    const rows: Array<[string, string]> = [['Category', r.category], ['Shown for', r.role]];
    if (r.toolName) rows.push(['Tool', r.toolName]);
    if (r.toolTarget) rows.push(['Target', r.toolTarget]);
    if (r.status) rows.push(['Status', r.status]);
    if (r.sequence !== null) rows.push(['Sequence', `#${r.sequence}`]);
    const started = r.startTime ?? r.createdAt;
    rows.push(['Started', new Date(started).toLocaleTimeString()]);
    if (r.endTime !== null) rows.push(['Ended', new Date(r.endTime).toLocaleTimeString()]);
    for (const [key, value] of rows) {
        const item = document.createElement('li');
        item.textContent = `${key}: ${value}`;
        facts.append(item);
    }
    card.append(heading, facts);
    if (r.details) {
        const detail = document.createElement('p');
        detail.textContent = r.details;
        card.append(detail);
    }
    const actions = document.createElement('div');
    actions.className = 'town-card-actions';
    if (r.taskId) {
        const open = document.createElement('button');
        open.type = 'button';
        open.textContent = 'Open task';
        open.addEventListener('click', () => { openTask(r.taskId, { destination: 'work' }); });
        actions.append(open);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Dismiss';
    close.addEventListener('click', () => setInspectorSelection(null));
    actions.append(close);
    card.append(actions);
    body.append(card);
});

registerKindRenderer('resident', (sel, body) => {
    if (sel.kind !== 'resident') return;
    const r = sel.record;
    const card = document.createElement('div');
    card.className = 'town-card';
    card.dataset.state = r.state;
    const heading = document.createElement('strong');
    heading.textContent = `${r.name} — ${r.title}`;
    const state = document.createElement('p');
    state.textContent = r.operation;
    const facts = document.createElement('ul');
    for (const [key, value] of r.rows) {
        const item = document.createElement('li');
        item.textContent = `${key}: ${value}`;
        facts.append(item);
    }


    const eventsHead = document.createElement('p');
    eventsHead.innerHTML = '<em>Recent events</em>';
    const events = document.createElement('ul');
    for (const ev of r.events) {
        const item = document.createElement('li');
        item.textContent = `${ev.type}${ev.sequence !== null ? ` (#${ev.sequence})` : ''}${ev.timestamp ? ` · ${ev.timestamp}` : ''}`;
        events.append(item);
    }
    const actions = document.createElement('div');
    actions.className = 'town-card-actions';
    const view = document.createElement('button');
    view.type = 'button';
    view.textContent = 'Open ' + r.view;
    view.addEventListener('click', () => {
        if (r.workspace) openWorkspace(r.workspace);
        else if (r.workView) openWorkView(r.workView);
    });
    actions.append(view);
    if (r.taskId) {
        const task = document.createElement('button');
        task.type = 'button';
        task.textContent = 'Open task ' + r.taskId.slice(0, 8);


        task.addEventListener('click', () => {
            openTask(r.taskId!, { destination: 'work' });
        });

        const evidence = document.createElement('button');
        evidence.type = 'button';
        evidence.textContent = 'Activity / evidence';
        evidence.addEventListener('click', () => {
            openActivityForTask(r.taskId!);
        });
        actions.append(task, evidence);
    }
    card.append(heading, state, facts, eventsHead, events, actions);
    body.append(card);
});

let wired = false;

export function rerenderInspector() {
    if (wired) render();
}


export function initContextInspector() {

    window.addEventListener('hermes:bubble-select', (event: Event) => {
        const d = (event as CustomEvent<{ id?: string; role?: string; category?: string; createdAt?: number; content?: Record<string, unknown> }>).detail;
        if (!d?.id || !d.content) return;
        const c = d.content as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === 'number' ? v : null);
        const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
        setInspectorSelection({
            kind: 'bubble',
            id: d.id,
            record: {
                id: d.id,
                role: String(d.role ?? ''),
                category: String(d.category ?? ''),
                createdAt: d.createdAt ?? Date.now(),
                headline: str(c.headline) ?? 'Event',
                details: str(c.details),
                toolName: str(c.toolName),
                toolTarget: str(c.toolTarget),
                status: str(c.status),
                taskId: str(c.taskId),
                sequence: num(c.sequence),
                startTime: num(c.startTime),
                endTime: num(c.endTime),
            },
        });
    });
    if (wired) return;
    wired = true;
    onNavigationChange(() => render());
    onSelectionChange(() => render());


    render();
}

export { viewAccepts };
