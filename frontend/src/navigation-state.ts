// Central navigation state: workspace and work-view routing, per-view selection registry, URL sync and change subscriptions.


export type Workspace = 'home' | 'conversations' | 'projects' | 'attention' | 'work' | 'activity' | 'results' | 'system' | 'knowledge' | 'research' | 'settings';
export type WorkView = 'overview' | 'portfolio' | 'discoveries' | 'goals' | 'plans' | 'tasks' | 'builds' | 'reviews' | 'results';
export type TaskView = 'overview' | 'investigation' | 'plan' | 'changes' | 'tests' | 'evidence';
export type ActivityFilter = 'selected' | 'all';

export const WORKSPACES: readonly Workspace[] = ['home', 'conversations', 'projects', 'attention', 'work', 'activity', 'results', 'system', 'knowledge', 'research', 'settings'] as const;
export const WORK_VIEWS: readonly WorkView[] = ['overview', 'portfolio', 'discoveries', 'goals', 'plans', 'tasks', 'builds', 'reviews', 'results'] as const;
export const TASK_VIEWS: readonly TaskView[] = ['overview', 'investigation', 'plan', 'changes', 'tests', 'evidence'] as const;

export interface NavigationState {
    workspace: Workspace;
    workView: WorkView;
    selectedTaskId: string | null;
    taskView: TaskView;
    activityFilter: ActivityFilter;

    conversationId: string | null;
    projectId: string | null;
}

const DEFAULT_NAV: NavigationState = {
    workspace: 'home',
    workView: 'tasks',
    selectedTaskId: null,
    taskView: 'overview',
    activityFilter: 'all',
    conversationId: null,
    projectId: null,
};


let state: NavigationState = { ...DEFAULT_NAV };

const listeners = new Set<(state: NavigationState) => void>();
const taskValidators = new Set<() => string[] | null>();

function notify() {
    const snapshot = { ...state };
    for (const fn of listeners) fn(snapshot);
}


export function onNavigationChange(fn: (state: NavigationState) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

export function registerTaskValidator(fn: () => string[] | null): () => void {
    taskValidators.add(fn);
    return () => taskValidators.delete(fn);
}


export function getNavigationState(): Readonly<NavigationState> {
    return { ...state };
}


function setState(partial: Partial<NavigationState>) {
    state = { ...state, ...partial };
}

export type SelectionKind = 'task' | 'discovery' | 'goal' | 'plan' | 'build' | 'project' | 'room';
export interface Selection { kind: SelectionKind; id: string; }

export const VIEW_SELECTION_KINDS: Record<WorkView, readonly SelectionKind[]> = {
    overview: ['project'],
    portfolio: ['project'],
    discoveries: ['discovery'],
    goals: ['goal'],
    plans: ['plan'],
    tasks: ['task'],
    builds: ['build'],
    reviews: ['build'],
    results: ['task'],
};


export type SelectionScope = WorkView | 'home';


const HOME_SELECTION_KINDS: readonly SelectionKind[] = ['room'];


function acceptedKinds(view: SelectionScope): readonly string[] {
    return view === 'home' ? HOME_SELECTION_KINDS : VIEW_SELECTION_KINDS[view];
}

export const HERMES_SELECTIONS_KEY = 'hermes-life-selections';

let selections: Record<SelectionScope, Selection | null> = loadSelections();

function loadSelections(): Record<SelectionScope, Selection | null> {
    const empty = Object.fromEntries([...WORK_VIEWS, 'home'].map(v => [v, null])) as Record<SelectionScope, Selection | null>;
    try {
        const raw = localStorage.getItem(HERMES_SELECTIONS_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        for (const view of [...WORK_VIEWS, 'home'] as SelectionScope[]) {
            const sel = parsed[view];
            if (sel && typeof sel === 'object'
                && typeof (sel as Selection).id === 'string' && (sel as Selection).id
                && acceptedKinds(view).includes((sel as Selection).kind)) {
                empty[view] = { kind: (sel as Selection).kind, id: (sel as Selection).id };
            }
        }
    } catch { /* corrupted storage falls back to empty */ }
    return empty;
}

function persistSelections() {
    try { localStorage.setItem(HERMES_SELECTIONS_KEY, JSON.stringify(selections)); } catch { /* storage unavailable */ }
}

const selectionListeners = new Set<(sel: Record<SelectionScope, Selection | null>) => void>();


export function onSelectionChange(fn: (sel: Record<SelectionScope, Selection | null>) => void): () => void {
    selectionListeners.add(fn);
    return () => selectionListeners.delete(fn);
}


export function getSelection(view: SelectionScope): Selection | null {
    return selections[view] ?? null;
}


export function viewAccepts(view: SelectionScope, sel: Selection | null): boolean {
    if (!sel) return false;
    return acceptedKinds(view).includes(sel.kind);
}


export function getValidSelection(view: SelectionScope): Selection | null {
    const sel = getSelection(view);
    return viewAccepts(view, sel) ? sel : null;
}


export function setSelection(view: SelectionScope, sel: Selection | null) {
    const prev = selections[view];
    const same = (prev?.id === sel?.id) && (prev?.kind === sel?.kind);
    selections = { ...selections, [view]: sel && sel.id ? { kind: sel.kind, id: sel.id } : null };
    persistSelections();
    if (!same) for (const fn of selectionListeners) fn({ ...selections });
}

function isWorkspace(v: string | null): v is Workspace {
    return v !== null && (WORKSPACES as readonly string[]).includes(v);
}
function isWorkView(v: string | null): v is WorkView {
    return v !== null && (WORK_VIEWS as readonly string[]).includes(v);
}


export function serializeNavQuery(s: NavigationState): string {
    const params = new URLSearchParams();
    params.set('view', s.workspace);
    if (s.workspace === 'work') params.set('workview', s.workView);
    if (s.selectedTaskId) params.set('task', s.selectedTaskId);
    if (s.workspace === 'activity' && s.activityFilter === 'selected') params.set('filter', 'selected');
    return params.toString();
}


export function parseNavQuery(query: string): Partial<NavigationState> {
    const params = new URLSearchParams(query);
    const partial: Partial<NavigationState> = {};


    const rawView = params.get('view');
    const view = rawView === 'world' ? 'home' : rawView;
    let forcedWorkView: WorkView | undefined;
    if (isWorkspace(view)) {

        if (view === 'system') partial.workspace = 'knowledge';
        // Results folded into Work (§4/§13): ?view=results lands in Work → Results.
        else if (view === 'results') { partial.workspace = 'work'; forcedWorkView = 'results'; }
        else partial.workspace = view;
    }

    const LEGACY_WORKVIEWS: Record<string, WorkView> = {
        discover: 'discoveries', planning: 'plans', build: 'builds', projects: 'overview',
    };
    const workview = params.get('workview');
    if (isWorkView(workview)) partial.workView = workview;
    else if (workview && LEGACY_WORKVIEWS[workview]) partial.workView = LEGACY_WORKVIEWS[workview];
    if (forcedWorkView) partial.workView = forcedWorkView;

    const task = params.get('task');
    if (task) partial.selectedTaskId = task;

    const filter = params.get('filter');
    if (filter === 'selected') partial.activityFilter = 'selected';
    else if (filter === 'all') partial.activityFilter = 'all';

    return partial;
}


function replaceUrl(s: NavigationState) {
    const query = serializeNavQuery(s);
    const url = query ? `${location.pathname}?${query}` : location.pathname;
    if (url !== location.pathname + location.search) {
        history.replaceState({ nav: { ...s } }, '', url);
    }
}


function pushUrl(s: NavigationState) {
    const query = serializeNavQuery(s);
    const url = query ? `${location.pathname}?${query}` : location.pathname;
    if (url !== location.pathname + location.search) {
        history.pushState({ nav: { ...s } }, '', url);
    } else {

        history.replaceState({ nav: { ...s } }, '', url);
    }
}

let historyWired = false;

export function initHistory(): boolean {
    if (historyWired) return deepLinked;
    historyWired = true;

    window.addEventListener('popstate', (ev: PopStateEvent) => {

        const fromEvent = (ev.state as { nav?: Partial<NavigationState> } | null)?.nav;
        const parsed = fromEvent ? { ...parseNavQuery(location.search), ...fromEvent } : parseNavQuery(location.search);
        applyParsed(parsed, { source: 'popstate' });
    });


    const parsed = parseNavQuery(location.search);
    if (Object.keys(parsed).length) {
        deepLinked = true;
        applyParsed(parsed, { source: 'initial' });
    }

    history.replaceState({ nav: { ...state } }, '', location.pathname + location.search);
    return deepLinked;
}

let deepLinked = false;


export function wasDeepLinked(): boolean {
    return deepLinked;
}


export interface DeepLinkResult {
    applied: boolean;

    taskMissing?: boolean;

    missingTaskId?: string | null;
}

function applyParsed(parsed: Partial<NavigationState>, opts: { source: 'initial' | 'popstate' }): DeepLinkResult {
    let taskMissing = false;
    let missingTaskId: string | null = null;

    const carriesNavInfo = Boolean(
        parsed.workspace || parsed.workView
        || parsed.selectedTaskId !== undefined || parsed.activityFilter,
    );
    if (!carriesNavInfo && opts.source === 'popstate') {
        state = { ...DEFAULT_NAV };
        notify();
        return { applied: true };
    }

    let task = parsed.selectedTaskId ?? null;
    if (task) {
        let loaded: string[] | null = null;
        for (const validate of taskValidators) {
            loaded = validate();
            if (loaded && loaded.length) break;
        }
        if (loaded && !loaded.includes(task)) {
            taskMissing = true;
            missingTaskId = task;
            task = null; 
        }
    }

    state = {
        ...state,
        ...(parsed.workspace ? { workspace: parsed.workspace } : {}),
        ...(parsed.workView ? { workView: parsed.workView } : {}),
        ...(parsed.activityFilter ? { activityFilter: parsed.activityFilter } : {}),
        selectedTaskId: task,
    };
    notify();
    return { applied: true, taskMissing, missingTaskId };
}

export function openWorkspace(workspace: Workspace, opts?: { replace?: boolean }) {
    setState({ workspace });
    if (workspace !== 'work') setState({ workView: 'tasks' });
    notify();
    if (opts?.replace) replaceUrl(state); else pushUrl(state);
}


export function openWorkView(workView: WorkView, opts?: { replace?: boolean }) {
    if (state.workspace !== 'work') setState({ workspace: 'work', workView });
    else setState({ workView });
    notify();
    if (opts?.replace) replaceUrl(state); else pushUrl(state);
}

export function openTask(taskId: string | null, options?: {
    destination?: 'work' | 'results';
    conversationId?: string | null;
    projectId?: string | null;

    replace?: boolean;
}) {
    const dest = options?.destination ?? 'work';
    const prev = state.selectedTaskId;
    setState({
        selectedTaskId: taskId,
        conversationId: options?.conversationId ?? null,
        projectId: options?.projectId ?? null,
    });

    if (dest === 'results') setState({ workspace: 'work', workView: 'results' });
    else if (state.workspace !== 'work') setState({ workspace: 'work', workView: 'tasks' });

    const isRealChange = taskId !== prev;
    notify();
    if (options?.replace || !isRealChange) replaceUrl(state);
    else pushUrl(state);
}


export function openResult(taskId: string, opts?: { replace?: boolean }) {
    openTask(taskId, { destination: 'results', ...opts });
}


export function openActivityForTask(taskId: string, opts?: { replace?: boolean }) {
    setState({
        workspace: 'activity',
        selectedTaskId: taskId,
        activityFilter: 'selected',
    });
    notify();
    if (opts?.replace) replaceUrl(state); else pushUrl(state);
}


export function openActivityAll(opts?: { replace?: boolean }) {
    setState({ workspace: 'activity', activityFilter: 'all' });
    notify();
    if (opts?.replace) replaceUrl(state); else pushUrl(state);
}

export function selectRoom(roomKey: string, opts?: { push?: boolean }) {
    window.dispatchEvent(new CustomEvent('hermesha:room:select', { detail: { room: roomKey } }));
    if (opts?.push && state.workspace === 'home') {

        const params = new URLSearchParams(serializeNavQuery(state));
        params.set('room', roomKey);
        const url = `${location.pathname}?${params.toString()}`;
        const snapshot: NavigationState & { roomId?: string } = { ...state, roomId: roomKey };
        history.pushState({ nav: snapshot }, '', url);
    }
}


export function setTaskView(taskView: TaskView) {
    setState({ taskView });
    notify();
    replaceUrl(state);
}

export function handleLegacyOpenTask(taskId: string) {
    openTask(taskId, { destination: 'results' });
}


export function handleLegacyWorkView(view: string) {
    if (isWorkView(view)) openWorkView(view);
}


export function handleLegacyWorkspaceActivity(taskId: string) {
    openActivityForTask(taskId);
}


export function handleLegacyTaskFocus(taskId: string) {
    openTask(taskId, { destination: 'work' });
}

export function getSelectedTaskId(): string | null {
    return state.selectedTaskId;
}

export function getCurrentWorkspace(): Workspace {
    return state.workspace;
}

export function getCurrentWorkView(): WorkView {
    return state.workView;
}

export function getActivityFilter(): ActivityFilter {
    return state.activityFilter;
}

export function getConversationId(): string | null {
    return state.conversationId;
}


export function resetNavigation(opts?: { replace?: boolean }) {
    state = { ...DEFAULT_NAV };
    notify();
    if (opts?.replace) replaceUrl(state); else pushUrl(state);
}