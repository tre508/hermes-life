/**
 * Hermes Life — Unified Workspace controller.
 *
 * Replacements for the old single-page, seven-tab, world-first layout (main.ts + phase44's
 * installWorldFirstLayout). This entry owns:
 *   - the four workspace layouts (Home / Work / Activity / Results + System) + three regions
 *   - one global connection / execution / freshness status system (unified, not per-panel)
 *   - the event stream, the task queue, and the answer+evidence viewer (ported from main.ts)
 *   - the town renderer and every conserved management module (goals, discover, planning,
 *     build/review, memory/profile, projects) mounted under their new workspace homes.
 *
 * The backend / events contract is unchanged; nothing here invents state.
 */

// Order matters: hermes-chat must run before phase412 (which extends its panel).
// HL-AUTH-001: gate.ts boots first; while the gate is locked the app stays hidden
// under the opaque entrance overlay, so it can render underneath harmlessly.
import { gateLogout } from './gate';

// HA-044: ONE canonical conversation key across the Home composer and the Chat
// tab (they used separate keys and could diverge silently). The legacy key
// remains a read fallback, then is retired on write. Module scope: every task
// submission path shares these.
const CONV_KEY = 'hermes-life-chat-conversation';
const LEGACY_CONV_KEY = 'hermes-life-conversation-id';
function currentConversationId(): string {
    return localStorage.getItem(CONV_KEY) || localStorage.getItem(LEGACY_CONV_KEY) || '';
}
function rememberConversationId(id: string): void {
    localStorage.setItem(CONV_KEY, id);
    try { localStorage.removeItem(LEGACY_CONV_KEY); } catch { /* storage unavailable */ }
}
import './hermes-chat';
import './work-records.css';
import './phase412-project-ui';
import './phase41301-rework';
import './phase41302-workflow';
import './phase41303-memory';
import './phase415-review';
import './work-workspace';
import './portfolio-view';
import './command-centre-ui';
import './knowledge-workspace';
import { refreshAttention } from './attention-center';
import './research-workspace';
import './global-search';
import './director-panel';
import './world-composer';
import './world-controls';
import './home-conversation';
import './work-reviews';
// Chat audit §8: the old overlay stylesheet held the floating/docked/fullscreen
// presentations. With one presentation it has been deleted outright.
import { initContextInspector } from './context-inspector';
import { openWorkspace, openWorkView, openTask, openResult, openActivityForTask, openActivityAll, onNavigationChange, initHistory, handleLegacyOpenTask, type WorkView } from './navigation-state.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

// ============================= version =============================
const versionPill = document.querySelector<HTMLElement>('header .pill');
if (versionPill) versionPill.textContent = 'HERMESHA / 0.4.0';

// ============================= workspace & layout =============================
const app = $('app')!;
const workspaces = ['home', 'conversations', 'projects', 'attention', 'work', 'activity', 'results', 'system', 'knowledge', 'research', 'settings'];
// Spec §4: the header centre is a breadcrumb naming the current workspace.
const WS_LABEL: Record<string, string> = {
    home: 'Home', conversations: 'Chat', projects: 'Projects', attention: 'Attention',
    work: 'Work', activity: 'Activity', results: 'Results', system: 'System',
    knowledge: 'Knowledge', research: 'Research', settings: 'Settings',
};

// Single source of truth for workspace/layout — driven by navigation-state
function setLayout(layout: 'world' | 'workspace' | 'focus') {
    app.classList.remove('layout-home', 'layout-workspace', 'layout-focus');
    app.classList.add(layout === 'world' ? 'layout-home' : `layout-${layout}`);
}

// React to canonical navigation state changes
onNavigationChange((nav) => {
    const id = nav.workspace;
    workspaces.forEach(w => {
        const view = $(`workspace-${w}`);
        if (view) view.hidden = w !== id;
    });
    document.querySelectorAll<HTMLButtonElement>('#primary-nav button').forEach(btn => {
        const on = btn.dataset.workspace === id && !btn.hasAttribute('data-hc-room') && !btn.hasAttribute('data-hc-chat') && (!btn.hasAttribute('data-hc-workview') || btn.dataset.hcWorkview === 'tasks');
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
    });
    const crumb = $('hc-header-centre');
    // ChatGPT layout (Hermesha Chat Workspace.md §9): the app header carries the
    // Chat | Projects switcher, because the global nav rail is hidden in
    // chat-mode and the conversation sidebar offers no way out. The switcher
    // replaces the plain breadcrumb label while Chat or Projects is active.
    if (crumb) {
        if (id === 'conversations' || id === 'projects') {
            let switcher = $('header-ws-switcher');
            if (!switcher) {
                switcher = document.createElement('nav');
                switcher.id = 'header-ws-switcher';
                switcher.setAttribute('aria-label', 'Workspace switcher');
                for (const ws of ['home', 'conversations', 'projects'] as const) {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.dataset.workspace = ws;
                    b.textContent = WS_LABEL[ws];
                    b.title = `Switch to ${WS_LABEL[ws]}`;
                    b.addEventListener('click', () => openWorkspace(ws));
                    switcher.append(b);
                }
                // ··· overflow (spec header): the workspaces without a tab —
                // Work, Activity, Attention, Knowledge, Research, Settings —
                // reachable from Chat/Projects where the nav rail is hidden.
                const more = document.createElement('details');
                more.className = 'ws-switcher-more';
                const summary = document.createElement('summary');
                summary.textContent = '···';
                summary.title = 'More workspaces';
                summary.setAttribute('aria-label', 'More workspaces');
                const list = document.createElement('div');
                list.className = 'ws-switcher-menu';
                for (const ws of ['work', 'activity', 'attention', 'knowledge', 'research', 'settings'] as const) {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.dataset.workspace = ws;
                    b.textContent = WS_LABEL[ws];
                    b.addEventListener('click', () => { more.open = false; openWorkspace(ws); });
                    list.append(b);
                }
                more.append(summary, list);
                switcher.append(more);
                // Click-outside closes the overflow menu.
                document.addEventListener('click', (ev) => {
                    if (more.open && !(ev.target as HTMLElement | null)?.closest('.ws-switcher-more')) more.open = false;
                });
                crumb.replaceChildren(switcher);
            }
            switcher.querySelectorAll('button').forEach(b => {
                const on = b.dataset.workspace === id;
                b.classList.toggle('active', on);
                b.setAttribute('aria-current', on ? 'page' : 'false');
            });
        } else {
            crumb.textContent = WS_LABEL[id] ?? 'Hermesha';
        }
    }
    // Regroup: world is the immersive environment; home is the overview
    // workspace; everything else keeps its previous presentation.
    setLayout(id === 'home' ? 'world' : id === 'work' ? 'workspace' : 'focus');
    // #ctx-home / #ctx-inspector visibility is owned by context-inspector
    // (one contextual surface at a time).
    // A room popover belongs to the World: leaving it dismisses the surface.
    if (id !== 'home') { const roomPanel = $('world-room-panel'); if (roomPanel) roomPanel.hidden = true; }
    // #ctx-inspector visibility/render is owned by context-inspector.
    if (id !== 'activity') setActivityTaskFilter(null);
    // Conversations is a chat PRESENTATION state, not a second chat system:
    // while active, the existing floating panel (#hermes-chat-root from
    // hermes-chat.ts) is reparented into the focus host and forced open.
    // Leaving reparents it back to <body> as the corner dock. The thread,
    // drafts and conversation id never change owners.
    setChatFocus(id === 'conversations');
    // Chat and Projects are two EQUAL primary views (user brief
    // hermashauigoalexplained.md §2/§3): mark whichever is current, and let the
    // project workspace's own status row report only while that workspace is on
    // screen. `hermes:workspace-shown` is the single signal other modules use, so
    // none of them re-derive the active workspace from the DOM.
    const projBtn = $('header-project-open');
    if (projBtn) {
        if (id === 'projects') projBtn.setAttribute('aria-current', 'page');
        else projBtn.removeAttribute('aria-current');
    }
    // VS Code fidelity (projectstabnewdesign.md §1): while Projects is active the
    // IDE fills the viewport — the app header and the global nav rail step aside
    // (the IDE's own title bar + Hermesha menu take over), and the footer status
    // strip presents as the IDE status bar.
    app.classList.toggle('ide-mode', id === 'projects');
    // ChatGPT fidelity (Hermesha Chat Workspace.md §1/§9): while Chat is active the
    // conversation is the workspace — the global nav rail steps aside and the
    // conversation sidebar takes over navigation.
    app.classList.toggle('chat-mode', id === 'conversations');
    window.dispatchEvent(new CustomEvent('hermes:workspace-shown', { detail: { workspace: id } }));
    // Results is an integrated Work destination (hermesha-unified-ui-spec.md §5 —
    // Work): load the canonical
    // task when the Results subview is shown. Passive guard — only when changed.
    if (nav.workspace === 'work' && nav.workView === 'results' && nav.selectedTaskId && viewedTaskId !== nav.selectedTaskId) {
        setFollowLive(false);
        void loadTask(nav.selectedTaskId);
    }
});
// P2 sync: Work's "Follow activity for this task" button dispatches
// `hermes:workspace:activity` with the chosen task id; Activity listens
// here so the timeline filter engages and the user lands inside the
// focused stream instead of the global activity dump.
// Legacy event — handled by navigation-state's openActivityForTask adapter
window.addEventListener('hermes:workspace:activity', ((ev: Event) => {
    const detail = (ev as CustomEvent<{ task_id?: string }>).detail;
    if (!detail || !detail.task_id) return;
    setActivityTaskFilter(String(detail.task_id));
    while (($('activity-timeline')?.childElementCount || 0) > 0) {
        $('activity-timeline')?.lastElementChild?.remove();
    }
    // Repaint with the filter in place: refetch a window of events
    // scoped to this task so the user sees context, not just live deltas.
    void refetchActivityForTask(String(detail.task_id));
}) as EventListener);
async function refetchActivityForTask(taskId: string) {
    try {
        const res = await fetch(`/api/events?tail=500&correlation_id=${encodeURIComponent(taskId)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const events = await res.json() as Array<Record<string, unknown>>;
        // Replay in chronological order; the filter regex in
        // appendActivity() will reject events from other tasks even
        // if the correlation_id filter leaks.
        const host = $('activity-timeline');
        if (!host) return;
        for (const e of events) {
            lastSequence = Math.max(lastSequence, Number((e as { sequence?: number }).sequence || 0));
        }
        // Render oldest-first so newest ends at top (matches live order).
        for (const e of [...events].reverse()) {
            const record = e as EventRecord;
            appendActivity(record);
        }
    } catch (err) {
        console.warn('activity refetch failed', err);
    }
}
document.querySelectorAll<HTMLButtonElement>('#primary-nav button').forEach(btn => {
    btn.addEventListener('click', () => {
        const ws = btn.dataset.workspace;
        if (ws) openWorkspace(ws as 'home' | 'conversations' | 'projects' | 'attention' | 'work' | 'activity' | 'results' | 'system' | 'knowledge' | 'research' | 'settings');
    });
});
// Any activation of a Work sub-view (phase deep links included) brings the user to Work.
document.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('#work-subnav button[data-workview]') as HTMLButtonElement | null;
    if (target) {
        const view = target.dataset.workview;
        if (view) openWorkView(view as WorkView);
    }
}, true);
window.addEventListener('hermes:workview', ((ev: Event) => {
    const view = (ev as CustomEvent<{ view?: string }>).detail?.view;
    if (view) openWorkView(view as WorkView);
}) as EventListener);

// Phase 4 left-rail Chat shim: the dedicated Conversations workspace replaced
// the nav "Chat" button (which pointed the old home+chat shim at the corner
// dock). No shim remains; Conversations reparents the same panel in focus.

// ============================= top bar actions =============================
// HL-AUTH-001: topbar logout — clear the gate session and land on the entrance.
$('topbar-logout')?.addEventListener('click', () => { void gateLogout(); });

// ---- top navigation: Eight-rooms menu closes when a room is picked ----
document.querySelectorAll<HTMLButtonElement>('.hc-rooms-menu .hc-rooms-list button').forEach(btn => {
    btn.addEventListener('click', () => {
        const menu = btn.closest('details');
        if (menu) menu.open = false;
    });
});

// ---- global rail: expand/collapse between the collapsed 44px icons and a
// labeled 200px rail (spec §4). Persisted; the click also lands in the
// #primary-nav delegation above, which no-ops (no data-workspace). ----
const RAIL_OPEN_KEY = 'hermes-life-rail-open';
const railToggle = $('rail-toggle');
function applyRailOpen(open: boolean, persist = true) {
    app.classList.toggle('rail-open', open);
    railToggle?.setAttribute('aria-pressed', String(open));
    if (railToggle) railToggle.title = open ? 'Collapse the navigation rail' : 'Expand the navigation rail';
    if (persist) { try { localStorage.setItem(RAIL_OPEN_KEY, open ? '1' : '0'); } catch { /* storage unavailable */ } }
}
// Default OPEN (labeled 200px) — the collapsed icon-only rail hides the
// destination names, which reads as a broken sidebar. Persists the user's
// choice; only a stored '0' re-collapses it.
let railStored = '1';
try { railStored = localStorage.getItem(RAIL_OPEN_KEY) || '1'; } catch { /* storage unavailable */ }
applyRailOpen(railStored !== '0', false);
railToggle?.addEventListener('click', () => applyRailOpen(!app.classList.contains('rail-open')));

// ---- status bar overflow (spec §13): the ⋯ menu folds the town HUD
// (Roles/Bubbles/Motion + readouts), Activity and Sync off the 24px bar. ----
const overflowToggle = $('status-overflow-toggle');
const overflowMenu = $('status-overflow-menu');
function setOverflow(open: boolean) {
    if (!overflowMenu || !overflowToggle) return;
    overflowMenu.hidden = !open;
    overflowToggle.setAttribute('aria-expanded', String(open));
}
overflowToggle?.addEventListener('click', () => setOverflow(overflowMenu?.hidden ?? true));
document.addEventListener('click', (e) => {
    if (overflowMenu && !overflowMenu.hidden &&
        !(e.target as HTMLElement).closest('#status-overflow-menu, #status-overflow-toggle')) {
        setOverflow(false);
    }
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overflowMenu && !overflowMenu.hidden) setOverflow(false);
});

// ---- authoritative bottom strip: running count + latest visible event ----
// A task is "running" only while a real task.started event is outstanding —
// the count is derived from the event stream, never from animation or hopes.
const runningTasks = new Set<string>();
let latestEventType = '';
function taskTerminal(type: string): boolean {
    return type === 'task.completed' || type === 'task.failed' || type === 'task.cancelled';
}

// Chat audit §8: the floating assistant is retired, so this is a NAVIGATION
// control, not a panel toggle — it takes you to the one chat presentation,
// the Conversations workspace.
const headerChat = $('header-chat-open');
headerChat?.addEventListener('click', () => { openWorkspace('conversations'); });

// Chat and Projects are two EQUAL top-level views (user brief
// hermashauigoalexplained.md §2/§3): each takes the whole main stage, neither is
// nested inside the other, and neither requires the other to be open. They share
// infrastructure — filesystem, execution state, file-change events — never
// presentation. These header buttons are the quick switcher; the nav rail also
// carries both. Neither is a mode toggle of the other.
const headerProject = $('header-project-open');
headerProject?.addEventListener('click', () => { openWorkspace('projects'); });

// Brand → Home (user brief, 2026-12-03): the HERMES LIFE wordmark behaves like
// an app logo — clicking it returns to the Home workspace from anywhere.
document.querySelector('header.topbar .brand')?.addEventListener('click', () => { openWorkspace('home'); });
// The World composer and the project UI delegate here instead of navigating
// themselves, so exactly one module owns where Projects lives.
window.addEventListener('hermes:open-projects', () => { openWorkspace('projects'); });

// ============================= chat focus (Conversations) =============================
// One chat system, ONE presentation (chat audit §8). #hermes-chat-root mounts
// into #chat-focus-host at module load and stays there, so there is nothing to
// reparent and nothing to reveal. This only tells the chat module that its
// workspace is on screen now, so it can run its own refresh path.
function setChatFocus(focused: boolean) {
    app.classList.toggle('chat-focus', focused);
    // The header Chat button points at this workspace, so mark it as current
    // rather than leaving it looking inert on the page it navigates to.
    const chatBtn = $('header-chat-open');
    if (chatBtn) {
        if (focused) chatBtn.setAttribute('aria-current', 'page');
        else chatBtn.removeAttribute('aria-current');
    }
    if (focused) window.dispatchEvent(new CustomEvent('hermes:chat-open'));
}

// ============================= global status =============================
enum ConState { Connecting = 'connecting', Live = 'live', Reconnecting = 'reconnecting', Offline = 'offline' }
let conState: ConState = ConState.Connecting;
let execState = 'idle';
let lastFreshness = '';

function paintStatus() {
    const con = $('connection-status'), exec = $('execution-status'), fresh = $('data-freshness-status');
    if (!con || !exec) return;
    // "Backend" framing: the indicator reports what the controller is doing
    // (running a task, idle, queued), distinct from Connection (the transport)
    // and from the world's role projection. The same data attribute drives
    // the existing colour tokens so any visual touch-up extends cleanly.
    const conLabel = conState === ConState.Live ? 'Live'
        : conState === ConState.Reconnecting ? 'Reconnecting'
        : conState === ConState.Offline ? 'Offline' : 'Connecting';
    con.textContent = `Connection: ${conLabel}`;
    con.dataset.state = conState;
    exec.textContent = `Backend: ${execState}`;
    exec.dataset.state = execState;
    if (fresh) fresh.textContent = lastFreshness ? `Updated ${lastFreshness}` : '';
    const running = $('status-running-count');
    if (running) {
        running.textContent = `${runningTasks.size} running`;
        running.dataset.state = runningTasks.size ? 'running' : 'none';
        running.hidden = !runningTasks.size;
    }
    const latest = $('status-latest-event');
    if (latest) latest.textContent = latestEventType ? `Last event: ${latestEventType}` : '';
}

// ---- bottom-strip Activity link (hermesha-unified-ui-spec.md §2 — navigation) ----
$('status-open-activity')?.addEventListener('click', () => openActivityAll());

// Regroup: the top-bar badge is Attention's primary access; Home's
// "Needs your input" is the second door.
$('attention-badge')?.addEventListener('click', () => { void refreshAttention(true); void openWorkspace('attention'); });
$('home-open-attention')?.addEventListener('click', () => openWorkspace('attention'));

// ---- inspector: resizable + collapsible (hermesha-unified-ui-spec.md §2:
// 320–380px, resizable,
//      collapsible; widths persist across routes and reload) ----
const INSPECTOR_W_KEY = 'hermes-life-inspector-width';
const INSPECTOR_COLLAPSED_KEY = 'hermes-life-inspector-collapsed';
const INSPECTOR_MIN = 320, INSPECTOR_MAX = 380;
const INSPECTOR_DEFAULT = 348;
function applyInspectorWidth(px: number, persist = true) {
    const w = Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, Math.round(px)));
    app.style.setProperty('--inspector-w', `${w}px`);
    if (persist) { try { localStorage.setItem(INSPECTOR_W_KEY, String(w)); } catch { /* storage unavailable */ } }
    return w;
}
function applyInspectorCollapsed(collapsed: boolean, persist = true) {
    app.classList.toggle('inspector-collapsed', collapsed);
    const btn = $('ctx-collapse');
    if (btn) {
        btn.textContent = collapsed ? '«' : '»';
        btn.setAttribute('aria-pressed', String(collapsed));
        btn.title = collapsed ? 'Reopen the inspector panel' : 'Collapse the inspector panel';
    }
    if (persist) { try { localStorage.setItem(INSPECTOR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* storage unavailable */ } }
}
applyInspectorWidth(Number(localStorage.getItem(INSPECTOR_W_KEY)) || INSPECTOR_DEFAULT, false);
applyInspectorCollapsed(localStorage.getItem(INSPECTOR_COLLAPSED_KEY) === '1', false);
$('ctx-collapse')?.addEventListener('click', () =>
    applyInspectorCollapsed(!app.classList.contains('inspector-collapsed')));
{
    // Drag the fixed grip: panel width = viewport width - cursor x. The CSS
    // var updates live, so the grip and panel track the pointer together;
    // the final width persists only when the drag ends.
    const grip = $('inspector-grip');
    if (grip) {
        let dragging = false;
        let dragWidth = INSPECTOR_DEFAULT;
        grip.addEventListener('pointerdown', (e) => {
            dragging = true;
            grip.dataset.dragging = '1';
            grip.setPointerCapture(e.pointerId);
        });
        grip.addEventListener('pointermove', (e) => {
            if (dragging) dragWidth = applyInspectorWidth(window.innerWidth - e.clientX, false);
        });
        const end = () => {
            if (!dragging) return;
            dragging = false;
            delete grip.dataset.dragging;
            try { localStorage.setItem(INSPECTOR_W_KEY, String(dragWidth)); } catch { /* storage unavailable */ }
        };
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
    }
}

// ============================= event stream =============================
type EventRecord = { sequence: number; id: string; task_id: string | null; type: string; timestamp: string; payload: Record<string, unknown> };
let lastSequence = 0;
let latestEventTaskId: string | null = null;
let socket: WebSocket | null = null;
let retryDelay = 1000;
const toolEntries = new Map<string, EventRecord[]>();
let followLive = true;
const time = (ts: string) => new Date(ts).toLocaleTimeString();

function updateExecutionFromEvent(evt: EventRecord) {
    const t = evt.type;
    // Bottom-strip running count: only real started/terminal transitions.
    if (evt.task_id) {
        if (t === 'task.started') runningTasks.add(evt.task_id);
        else if (taskTerminal(t)) runningTasks.delete(evt.task_id);
        latestEventType = t;
    }
    if (t === 'task.queued') { execState = 'queued'; lastFreshness = time(evt.timestamp); homeCurrentWork(evt); }
    else if (t === 'task.started') { execState = 'running'; }
    else if (t === 'task.completed') { execState = 'completed'; homeCurrentWork(evt); }
    else if (t === 'task.failed') { execState = 'failed'; homeCurrentWork(evt); }
    else if (t.startsWith('hermes.tool') || t === 'hermes.text') { execState = 'running'; }
    paintStatus();
}

// Home "current work" readout (kept for the sidebar) and the new Home
// recent-event / current-operation strip in the main column. Both views
// describe the same authoritative backend state — the strip simply gives
// it visible vertical space so the world no longer floats over dead
// dashboard pixels (P0 audit §4).
function homeCurrentWork(evt: EventRecord) {
    if (!evt.task_id) return;
    const taskId = evt.task_id;
    if (evt.type === 'task.started' || evt.type === 'task.queued') {
        const el = $('current-task'); if (el) el.textContent = `${taskId.slice(0, 8)} …`;
        const recent = $('home-current-recent'); if (recent) recent.textContent = `${taskId.slice(0, 8)} — running`;
        const active = $('home-current-active'); if (active) active.textContent = `Task ${taskId.slice(0, 8)}`;
    }
    if (evt.type === 'task.completed') {
        const last = $('last-outcome'); if (last) last.textContent = 'Completed';
        const recent = $('recent-task'); if (recent) recent.textContent = taskId.slice(0, 8);
        const outcome = $('home-current-outcome'); if (outcome) outcome.textContent = 'Completed';
        const recentRecent = $('home-current-recent'); if (recentRecent) recentRecent.textContent = taskId.slice(0, 8);
        const active = $('home-current-active'); if (active) active.textContent = 'No active task';
        const attn = $('requires-attention'); if (attn && attn.textContent === `Task ${taskId.slice(0, 8)}`) attn.textContent = 'None';
        const attnMain = $('home-current-attention'); if (attnMain && attnMain.textContent === `Task ${taskId.slice(0, 8)}`) attnMain.textContent = 'None';
        window.setTimeout(() => {
            const cur = $('current-task'); if (cur) cur.textContent = 'None';
            const active2 = $('home-current-active'); if (active2) active2.textContent = 'No active task';
        }, 8000);
    }
    if (evt.type === 'task.failed') {
        const attn = $('requires-attention'); if (attn) attn.textContent = `Task ${taskId.slice(0, 8)} failed`;
        const last = $('last-outcome'); if (last) last.textContent = 'Failed';
        const attnMain = $('home-current-attention'); if (attnMain) attnMain.textContent = `Task ${taskId.slice(0, 8)} failed`;
        const outcome = $('home-current-outcome'); if (outcome) outcome.textContent = 'Failed';
        const recent = $('home-current-recent'); if (recent) recent.textContent = taskId.slice(0, 8);
        window.setTimeout(() => {
            const cur = $('current-task'); if (cur) cur.textContent = 'None';
            const active = $('home-current-active'); if (active) active.textContent = 'No active task';
        }, 8000);
    }
}

const RECENT_LIMIT = 6;
const recentEvents: EventRecord[] = [];
function renderRecentEvents() {
    const host = $('home-recent-events'); if (!host) return;
    host.replaceChildren();
    if (recentEvents.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'hrs-empty';
        empty.textContent = 'No backend events yet. Hermes is monitoring the lab.';
        host.append(empty);
        return;
    }
    for (const evt of recentEvents.slice(0, RECENT_LIMIT)) {
        const row = document.createElement('div');
        row.className = 'hrs-event';
        const t = document.createElement('span');
        t.className = 'hrs-time';
        t.textContent = time(evt.timestamp);
        const tp = document.createElement('span');
        tp.className = 'hrs-type';
        tp.textContent = evt.type;
        const tail = document.createElement('span');
        tail.textContent = evt.task_id ? `· ${evt.task_id.slice(0, 8)}` : '· system';
        row.append(t, tp, tail);
        host.append(row);
    }
}

function appendActivity(evt: EventRecord) {
    const host = $('activity-timeline'); if (!host) return;
    if (activityTaskFilter && evt.task_id !== activityTaskFilter && !evt.type.startsWith('task.')) return;
    const entry = document.createElement('div'); entry.className = 'activity-entry';
    entry.dataset.taskId = String(evt.task_id || '');
    const top = document.createElement('div'); top.className = 'ae-top';
    const title = document.createElement('span'); title.className = 'ae-title';
    title.textContent = `#${evt.sequence}  ${evt.type}`;
    const meta = document.createElement('span'); meta.className = 'ae-meta';
    meta.textContent = `${time(evt.timestamp)} · ${evt.task_id || 'system'}`;
    const expand = document.createElement('button'); expand.type = 'button'; expand.className = 'ae-expand'; expand.textContent = 'payload ▾';
    expand.addEventListener('click', () => entry.classList.toggle('open'));
    top.append(title, meta, expand);
    const payload = document.createElement('pre'); payload.className = 'ae-payload'; payload.textContent = JSON.stringify(evt.payload ?? {}, null, 2);
    entry.append(top, payload);
    host.prepend(entry);
    while (host.childElementCount > 200) host.lastElementChild?.remove();
}

/** Filter for the Activity workspace. When set, only events for this task
 *  are rendered (task lifecycle events bypass the filter so the user
 *  still sees when the task starts/ends). Cleared on workspace close. */
let activityTaskFilter: string | null = null;
function setActivityTaskFilter(taskId: string | null) {
    activityTaskFilter = taskId;
    if (!taskId) {
        $('activity-filter-label')?.remove();
        return;
    }
    const host = $('activity-timeline');
    if (!host) return;
    let label = $('activity-filter-label');
    if (!label) {
        label = document.createElement('div');
        label.id = 'activity-filter-label';
        label.className = 'activity-filter-label';
        host.parentElement?.insertBefore(label, host);
    }
    label.textContent = `Filtered to task ${taskId.slice(0, 8)}`;
}

/** Append a live websocket event. */
function appendEvent(evt: EventRecord) {
    if (evt.sequence <= lastSequence) return;
    lastSequence = evt.sequence;
    if (evt.task_id) latestEventTaskId = evt.task_id;
    lastFreshness = time(evt.timestamp);
    // `historical:false` marks a live websocket delivery so the bubble layer
    // can render it (UI-VIS-007 §14: historic events never replay as new).
    window.dispatchEvent(new CustomEvent('hermes:event', { detail: { ...evt, historical: false } }));
    if (shouldRenderForBubble(evt)) {
        updateExecutionFromEvent(evt);
        appendActivity(evt);
        recentEvents.unshift(evt);
        if (recentEvents.length > RECENT_LIMIT) recentEvents.length = RECENT_LIMIT;
        renderRecentEvents();
        scheduleTaskRefresh(evt);
    }
}

/** Append a historical event from a /api/events replay (page load).
 *  Historical events flow through the same hermes:event dispatch as live
 *  events so the bubble controller sees them and surfaces context above
 *  the right 3D resident. We keep the most-recent N events in the recent
 *  strip so the dashboard's Recent events box doesn't grow unbounded. */
function appendHistorical(evt: EventRecord) {
    if (evt.sequence <= lastSequence) return;
    lastSequence = evt.sequence;
    if (evt.task_id && evt.type.startsWith('task.')) latestEventTaskId = evt.task_id;
    if (evt.task_id && (evt.type === 'hermes.tool_use' || evt.type === 'hermes.tool_result')) {
        const list = toolEntries.get(evt.task_id) || []; list.push(evt); toolEntries.set(evt.task_id, list);
    }
    // Same dispatch path so downstream consumers see page-load history, but
    // tagged `historical` — the bubble layer must never replay these as new
    // execution (UI-VIS-007 §14, "Historic events do not replay as new").
    window.dispatchEvent(new CustomEvent('hermes:event', { detail: { ...evt, historical: true } }));
    if (shouldRenderForBubble(evt)) {
        appendActivity(evt);
        updateExecutionFromEvent(evt);
        // For the dashboard's recent-event strip, keep the most recent N
        // (the live events are already in order; historical events arrive
        // chronologically, so unshift keeps newest at top).
        recentEvents.unshift(evt);
        if (recentEvents.length > RECENT_LIMIT) recentEvents.length = RECENT_LIMIT;
    }
}

/** Cheap filter: events that the bubble controller already understands or
 *  that produce visible dashboard rows. Implementation-specific noise
 *  (autonomy/maintenance/decision) is kept silent so the controller and
 *  the recent strip don't bloat with no-op categories. */
function shouldRenderForBubble(evt: EventRecord): boolean {
    const t = evt.type;
    if (t.startsWith('hermes.')) return true;
    if (t.startsWith('task.')) return true;
    if (t.startsWith('implementation.')) return true;
    if (t.startsWith('verification.')) return true;
    if (t.startsWith('memory.')) return true;
    if (t.startsWith('reflection.')) return true;
    if (t.startsWith('personality.')) return true;
    if (t.startsWith('goal.') || t.startsWith('discovery.') || t.startsWith('curiosity.')) return true;
    if (t.startsWith('formulation.') || t.startsWith('investigation.')) return true;
    return false;
}

function connect() {
    socket?.close();
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${location.host}/ws/events?after=${lastSequence}`); socket = ws;
    ws.onopen = () => { conState = ConState.Live; retryDelay = 1000; paintStatus(); window.dispatchEvent(new CustomEvent('hermes:connection', { detail: { status: 'live' } })); };
    ws.onmessage = e => { try { appendEvent(JSON.parse(e.data) as EventRecord); } catch (err) { console.error('Malformed event', err); } };
    ws.onclose = () => { if (socket !== ws) return; conState = ConState.Reconnecting; paintStatus(); setTimeout(connect, retryDelay); retryDelay = Math.min(retryDelay * 2, 15000); };
    ws.onerror = () => ws.close();
}

async function hydrate() {
    try {
        const health = await fetch('/health');
        if (!health.ok) throw new Error('API offline');
        const history = await fetch('/api/events?tail=500').then(r => r.json() as Promise<EventRecord[]>);
        for (const evt of history) appendHistorical(evt);
        renderRecentEvents();
        await refreshHistory();
        await syncLatestTask();
        connect();
    } catch (e) {
        conState = ConState.Offline; execState = 'unknown'; paintStatus();
        setTimeout(hydrate, 3000);
    }
}

// ============================= task submission =============================
// The Home "New task" form is the same composer scaffold used in the
// Work workspace — one code path, one draft ledger, one set of rules
// (hermesha-unified-ui-spec.md §4 — Chat persistent composer). Bound to whatever
// conversation localStorage remembers; on first submission a new thread
// is created and saved, so subsequent Home submissions become follow-ups
// automatically without the user lifting a finger.
import { mountComposer, type ComposerOptions } from './conv-composer.ts';

const taskForm = $<HTMLFormElement>('task-form');
const taskTextarea = $<HTMLTextAreaElement>('prompt');
const taskSubmit = $<HTMLButtonElement>('task-form-send')
    ?? (taskForm?.querySelector<HTMLButtonElement>('button[type="submit"]') || null);
homeComposerSetup: {
    if (taskForm && taskTextarea && taskSubmit) {
        taskForm.addEventListener('submit', e => e.preventDefault());
        mountComposer({
            textarea: taskTextarea,
            submitButton: taskSubmit,
            getConversationId: () => currentConversationId(),
            submit: async (prompt) => {
                const convExisting = currentConversationId();
                const payload: { prompt: string; conversation_id?: string } = { prompt };
                if (convExisting) payload.conversation_id = convExisting;
                const res = await fetch('/api/tasks', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                if (!res.ok) {
                    let detail = res.statusText;
                    try { detail = String((await res.json()).detail) || detail; } catch { /* keep statusText */ }
                    throw new Error(detail);
                }
                const body = await res.json();
                if (body.conversation_id) rememberConversationId(String(body.conversation_id));
                setFollowLive(true); void loadTask(String(body.id)); void refreshHistory();
                return { task_id: String(body.id || ''), conversation_id: body.conversation_id ? String(body.conversation_id) : (convExisting || null) };
            },
        });
        break homeComposerSetup;
    }
    // Fallback: preserve the synchronous behaviour if any DOM lookup
    // didn't return what we expected. Never silently fail.
    if (!taskForm) break homeComposerSetup;
    taskForm.addEventListener('submit', async e => {
        e.preventDefault();
        const input = $<HTMLTextAreaElement>('prompt'); if (!input) return;
        const prompt = input.value.trim(); if (!prompt) return;
        const feedback = $('task-feedback'); if (feedback) feedback.textContent = 'Submitting…';
        try {
            const res = await fetch('/api/tasks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt, conversation_id: currentConversationId() }),
            });
            const body = await res.json();
            if (!res.ok) throw new Error(str(body.detail) || res.statusText);
            if (body.conversation_id) rememberConversationId(str(body.conversation_id));
            if (feedback) feedback.textContent = `Task accepted: ${str(body.id)}`;
            input.value = '';
            setFollowLive(true); void loadTask(str(body.id)); void refreshHistory();
        } catch (error) { if (feedback) feedback.textContent = String(error); }
    });
}

// ============================= answer / evidence viewer =============================
let currentAnswer = '';
let viewedTaskId: string | null = null;
let requestGeneration = 0;
let pendingRefresh: ReturnType<typeof setTimeout> | undefined;

function setFollowLive(enabled: boolean) {
    followLive = enabled;
    const btn = $('response-follow'); if (btn) { btn.textContent = enabled ? 'Following live' : 'Follow live'; btn.setAttribute('aria-pressed', String(enabled)); }
    const src = $('response-source'); if (src) src.textContent = enabled ? 'Latest agent activity' : 'History selection';
}
$('response-follow')?.addEventListener('click', () => { setFollowLive(true); void syncLatestTask(); });
$('response-raw-toggle')?.addEventListener('change', () => {
    const raw = $<HTMLInputElement>('response-raw-toggle');
    const text = $('response-text'), rich = $('response-rich');
    if (raw && text && rich) { text.hidden = !raw.checked; rich.hidden = raw.checked; }
});
$('response-copy')?.addEventListener('click', () => void navigator.clipboard.writeText(currentAnswer));

function renderAnswer(source: string) {
    currentAnswer = source;
    const text = $('response-text'); if (text) text.textContent = source;
    const root = $('response-rich'); if (!root) return;
    root.replaceChildren();
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    const addInline = (el: HTMLElement, value: string) => {
        const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g; let pos = 0; let match: RegExpExecArray | null;
        while ((match = pattern.exec(value)) !== null) {
            if (match.index > pos) el.append(document.createTextNode(value.slice(pos, match.index)));
            const item = document.createElement(match[0].startsWith('`') ? 'code' : 'strong');
            item.textContent = match[0].startsWith('`') ? match[0].slice(1, -1) : match[0].slice(2, -2);
            el.append(item); pos = pattern.lastIndex;
        }
        if (pos < value.length) el.append(document.createTextNode(value.slice(pos)));
    };
    while (i < lines.length) {
        const line = lines[i]; if (!line.trim()) { i++; continue; }
        if (/^\s*```/.test(line)) {
            const code = document.createElement('pre'); code.className = 'answer-code'; i++;
            const block: string[] = []; while (i < lines.length && !/^\s*```/.test(lines[i])) block.push(lines[i++]);
            if (i < lines.length) i++; const inner = document.createElement('code'); inner.textContent = block.join('\n'); code.append(inner); root.append(code); continue;
        }
        const heading = line.match(/^\s{0,3}(#{1,4})\s+(.+)/);
        if (heading) { const el = document.createElement(heading[1].length <= 2 ? 'h3' : 'h4'); addInline(el, heading[2]); root.append(el); i++; continue; }
        if (/^\s*[-*]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
            const ordered = /^\s*\d+[.)]\s+/.test(line);
            const list = document.createElement(ordered ? 'ol' : 'ul');
            while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/).test(lines[i])) {
                const li = document.createElement('li'); addInline(li, lines[i].replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/, '')); list.append(li); i++;
            }
            root.append(list); continue;
        }
        const para = document.createElement('p'); addInline(para, lines[i].trim()); i++;
        while (i < lines.length && lines[i].trim() && !(/^\s*```|^\s{0,3}#{1,4}\s|^\s*[-*]\s+|^\s*\d+[.)]\s+/.test(lines[i]))) { para.append(document.createTextNode(' ' + lines[i].trim())); i++; }
        root.append(para);
    }
    if (!root.children.length) { const p = document.createElement('p'); p.textContent = 'No response available.'; root.append(p); }
}

function renderTools(id: string) {
    const container = $('tool-events'); if (!container) return;
    container.replaceChildren();
    const entries = toolEntries.get(id) || [];
    const count = $('tool-count'); if (count) count.textContent = String(entries.length);
    for (const evt of entries) {
        const div = document.createElement('div'); div.className = 'tool-entry';
        const heading = document.createElement('strong'); heading.textContent = evt.type;
        const em = document.createElement('em'); em.textContent = new Date(evt.timestamp).toLocaleTimeString();
        const value = document.createElement('span'); value.textContent = JSON.stringify(evt.payload, null, 2);
        div.append(heading, em, value); container.append(div);
    }
}

function setResponseTab(tab: string) {
    const ids: Record<string, string> = { answer: 'response-answer-panel', tools: 'response-tools-panel', history: 'response-history-panel' };
    for (const name of ['answer', 'tools', 'history']) {
        const panel = $(ids[name]); if (panel) panel.hidden = tab !== name;
        const btn = document.querySelector<HTMLButtonElement>(`[data-response-tab="${name}"]`);
        if (btn) { btn.classList.toggle('active', tab === name); btn.setAttribute('aria-selected', String(tab === name)); }
    }
}
document.querySelectorAll<HTMLButtonElement>('[data-response-tab]').forEach(b => b.addEventListener('click', () => setResponseTab(b.dataset.responseTab || 'answer')));

type TaskRecord = { id: string; prompt: string; state: string; result: string | null; error: string | null; session_id: string | null; created_at: string };
async function loadTask(id: string) {
    viewedTaskId = id;
    const generation = ++requestGeneration;
    const idEl = $('response-id'); if (idEl) idEl.textContent = id;
    try {
        const response = await fetch(`/api/tasks/${encodeURIComponent(id)}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const task = await response.json() as TaskRecord & { workflow?: { chain?: Record<string, string | null> } };
        if (generation !== requestGeneration) return;
        const status = $('response-status'); if (status) status.textContent = task.state;
        // §13: the linked lifecycle strip above the outcome document. Tasks
        // without a linked chain render no strip — honest absence.
        const chainHost = $('response-chain');
        if (chainHost) {
            chainHost.replaceChildren();
            const chain = task.workflow?.chain;
            if (chain && (chain.discovery_id || chain.goal_id)) {
                try {
                    const { lifecycleStrip } = await import('./work-lifecycle.ts');
                    if (generation === requestGeneration) chainHost.append(lifecycleStrip(chain));
                } catch { /* strip is decoration; the document still loads */ }
            }
        }
        renderAnswer(task.result ?? (task.state === 'failed' ? 'Task failed without a response.' : task.state === 'completed' ? 'Task completed without response text.' : task.state === 'cancelled' ? `Cancelled${task.error ? ' — ' + task.error : ''} — no final response was recorded.` : task.state === 'queued' ? 'Queued — execution has not started yet.' : 'Hermes is working; awaiting response…'));
        const error = $('response-error'); if (error) { error.hidden = !task.error; error.textContent = task.error || ''; }
        renderTools(id);
        document.querySelectorAll<HTMLButtonElement>('.history-entry').forEach(btn => btn.setAttribute('aria-current', String(btn.dataset.taskId === id)));
    } catch (err) { if (generation === requestGeneration) { const el = $('response-status'); if (el) el.textContent = `Cannot load: ${str(err)}`; } }
}

async function refreshHistory() {
    try {
        const res = await fetch('/api/tasks'); if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const tasks = await res.json() as TaskRecord[];
        const list = $('task-history'); if (!list) return;
        list.replaceChildren();
        if (!tasks.length) { list.textContent = 'No previous tasks.'; return; }
        for (const task of tasks) {
            const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'history-entry'; btn.dataset.taskId = task.id;
            btn.setAttribute('aria-current', String(task.id === viewedTaskId));
            const state = document.createElement('span'); state.className = 'state'; state.textContent = task.state;
            const prompt = document.createElement('span'); prompt.textContent = task.prompt.length > 90 ? task.prompt.slice(0, 90) + '…' : task.prompt;
            const date = document.createElement('small'); date.textContent = new Date(task.created_at).toLocaleString() + ' · ' + task.id.slice(0, 8);
            btn.append(state, prompt, date);
            btn.addEventListener('click', () => { setFollowLive(false); setResponseTab('answer'); void loadTask(task.id); });
            list.append(btn);
        }
    } catch (err) { const list = $('task-history'); if (list) list.textContent = `History unavailable: ${str(err)}`; }
}
$('refresh-history')?.addEventListener('click', () => void refreshHistory());

function scheduleTaskRefresh(evt: EventRecord) {
    if (!evt.task_id) return;
    if (followLive && (evt.type === 'task.queued' || evt.type === 'task.started' || evt.type === 'task.completed' || evt.type === 'task.failed')) {
        if (viewedTaskId !== evt.task_id) { setResponseTab('answer'); void loadTask(evt.task_id); }
    }
    if (evt.type === 'hermes.tool_use' || evt.type === 'hermes.tool_result') {
        const entries = toolEntries.get(evt.task_id) || []; entries.push(evt); toolEntries.set(evt.task_id, entries);
        if (viewedTaskId === evt.task_id) renderTools(evt.task_id);
    }
    if (viewedTaskId === evt.task_id && (evt.type === 'task.started' || evt.type === 'task.completed' || evt.type === 'task.failed')) {
        clearTimeout(pendingRefresh); pendingRefresh = setTimeout(() => void loadTask(evt.task_id!), 100);
    }
}

async function syncLatestTask() {
    if (!followLive) return;
    try {
        const stateRes = await fetch('/api/agent/state');
        if (stateRes.ok) {
            const state = await stateRes.json() as { current_task?: string | null };
            if (state.current_task) { await loadTask(state.current_task); return; }
        }
        if (latestEventTaskId) await loadTask(latestEventTaskId);
    } catch (err) { console.warn('Unable to synchronize latest task', err); }
}

// Opening a task from legacy dispatchers routes to Results and loads it.
// The adapter updates canonical nav state (workspace=results + task id +
// history entry); the onNavigationChange subscriber above then loads it.
window.addEventListener('hermes:open-task', ((ev: Event) => {
    const id = (ev as CustomEvent<{ id: string }>).detail?.id;
    if (!id) return;
    setFollowLive(false);
    handleLegacyOpenTask(id);
}) as EventListener);

// ============================= persona =============================
async function loadPersona() {
    try {
        const res = await fetch('/api/personality');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const persona = await res.json() as { name: string; experience_count: number };
        const name = $('persona-display'); if (name) name.textContent = persona.name;
        const exp = $('persona-experience'); if (exp) exp.textContent = `${persona.experience_count} recorded outcomes`;
        const fb = $('persona-feedback'); if (fb) fb.textContent = 'Core identity loaded from host.';
    } catch (e) { const fb = $('persona-feedback'); if (fb) fb.textContent = 'Persona unavailable: ' + String(e); }
}

const homeOpenWork = $('home-open-work');
homeOpenWork?.addEventListener('click', () => openWorkspace('work'));
$('studio-open-activity')?.addEventListener('click', () => openWorkspace('activity'));
// Home recent-strip "Open in Work" — same destination as the sidebar, also kept in
// case the persona block is collapsed; both surfaces route to the unified work
// workspace via the same handler.
$('home-recent-open')?.addEventListener('click', () => openWorkspace('work'));
renderRecentEvents();

// ============================= mount =============================
import { installTown } from './town-view';
installTown();
void hydrate();
void loadPersona();

// History wiring + initial deep-link parse. When the URL already names a
// workspace/subview/task, respect it; only default to Home on a bare URL.
// Inspector first so its listeners exist before the initial history parse notifies.
initContextInspector();
const deepLinked = initHistory();
if (!deepLinked) openWorkspace('home', { replace: true });
paintStatus();
console.log('Hermes Life unified workspace initialized.');
