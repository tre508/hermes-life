// Town home workspace: installs the renderer, refreshes town state, builds location and resident panels, and wires camera controls.


import './town.css';
import { createTownRenderer, prefersReducedMotion, type TownRenderer } from './town-renderer';
import {
  type Activity, type Connection, type LocationId, type Role, type Signals, type TownState,
  ACTIVITY_WORDS, ROLES, ROSTER, TOWN_LOCATIONS, applyEvent, emptyTown, expireOverlays,
  projectServerState, setConnection, summarize, withBaseline,
} from './town-model';
import { locationLabel, locationPurpose } from './town-vocabulary';
import { BubbleController } from './town-world/bubbles';
import { roomForRole } from './town-world/ship-rooms';
import { FQ, fqLine } from './five-questions.ts';
import './town-world/bubbles.css';

const REFRESH_MS = 20_000;
const MOTION_KEY = 'hermes-life-town-motion';

let renderer: TownRenderer | null = null;
let town: TownState = emptyTown();
let motion = true;
let lostAt: number | null = null;
let refreshing = false;
let refreshQueued: ReturnType<typeof setTimeout> | undefined;

const goalTasks = new Set<string>();

const goalTitles = new Map<string, string>();
let ui: Ui | null = null;
let bubbleController: BubbleController | null = null;

interface Ui {
  connection: HTMLElement;
  summary: HTMLElement;
  counts: HTMLElement;
  board: HTMLDetailsElement;
  rows: HTMLElement;
  motion: HTMLButtonElement;

  bubbleHistory: HTMLDetailsElement;
  bubbleHistoryList: HTMLElement;

  wrap: HTMLElement;
  banner: HTMLElement | null;
  bannerHome: Element | null;
}

let unmount: (() => void) | null = null;

export function installTown(): void {
  const host = document.getElementById('game');
  if (!host) return;

  unmount?.();
  const undo: Array<() => void> = [];
  const listen = (target: EventTarget, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    undo.push(() => target.removeEventListener(type, handler));
  };
  const every = (ms: number, handler: () => void) => {
    const id = window.setInterval(handler, ms);
    undo.push(() => window.clearInterval(id));
  };
  const after = (ms: number, handler: () => void) => {
    const id = window.setTimeout(handler, ms);
    undo.push(() => window.clearTimeout(id));
  };

  motion = storedMotion();
  ui = buildUi(host);
  host.classList.add('town');

  renderer = createTownRenderer(host, { motion });

  if (!motion) {
    host.classList.add('town-still');
    renderer.setMotion(false);
  }


  bubbleController = new BubbleController();
  bubbleController.initialize(host, renderer);

  registerKindRenderer('room', (sel, body) => {
    const loc = sel.id as LocationId;
    const here = ROLES.map(r => town.residents[r]).filter(res => res.location === loc);
    const head = document.createElement('strong');
    head.textContent = KIND_LABEL.room;
    const title = document.createElement('h3');
    title.textContent = locationLabel(loc);
    title.style.margin = '6px 0 2px';
    const purpose = document.createElement('p');
    purpose.textContent = locationPurpose(loc);
    body.append(head, title, purpose);


    const autonomous = here.filter(res => isAutonomousTask(res.taskId)).length;
    body.append(fqLine(FQ.why, here.length
      ? `work origin: ${autonomous} autonomous · ${here.length - autonomous} user-directed`
      : 'no residents assigned here'));

    const place = TOWN_LOCATIONS[loc];
    if (place) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ctx-open-workspace';
      openBtn.textContent = 'Open ' + place.view + ' workspace';
      openBtn.addEventListener('click', () => openView(place.view));
      body.append(openBtn);
    }
    const activity = here.filter(res => res.state === 'working' || res.state === 'queued');
    const workHead = document.createElement('p');
    workHead.innerHTML = '<em>Linked active work</em>';
    body.append(workHead);
    if (activity.length) {
      const list = document.createElement('ul');
      list.style.margin = '4px 0 8px';
      list.style.paddingLeft = '18px';
      for (const res of activity) {
        const item = document.createElement('li');


        item.textContent = `${res.name}: ${res.label}` +
          (res.eventType ? ` · last event ${res.eventType}` : '');
        list.append(item);
        if (res.taskId) {
          const open = document.createElement('button');
          open.type = 'button';
          open.textContent = `Open task ${res.taskId.slice(0, 8)}`;
          open.addEventListener('click', () => { openTask(res.taskId!, { destination: 'work' }); });
          const wrap = document.createElement('li');
          wrap.append(open);
          list.append(wrap);
        } else if (res.workflowId) {
          const item2 = document.createElement('li');
          item2.textContent = `Workflow ${res.workflowId.slice(0, 8)} — no task yet`;
          list.append(item2);
        }
      }
      body.append(list);
    } else {
      const none = document.createElement('p');
      none.textContent = 'No active workflow here.';
      body.append(none);
    }
  });

  const hud = ui;
  listen(hud.bubbleHistory, 'toggle', () => {
    if (hud.bubbleHistory.open) bubbleController?.renderHistoryInto(hud.bubbleHistoryList);
  });

  listen(window, 'hermes:event', event => onEvent((event as CustomEvent).detail));
  listen(window, 'hermes:connection', event => {
    const status = (event as CustomEvent<{ status: Connection }>).detail?.status || 'disconnected';
    if (status !== 'live' && town.connection === 'live') lostAt = Date.now();
    if (status === 'live') lostAt = null;
    town = setConnection(town, status);
    if (status === 'live') void refresh();
    renderUi();
  });
  listen(window, 'town:select', event => showResident((event as CustomEvent<{ role: Role }>).detail?.role));
  listen(window, 'town:building', event => showBuilding((event as CustomEvent<{ location: LocationId }>).detail?.location));

  listen(ui.motion, 'click', () => {
    motion = !motion;
    window.localStorage.setItem(MOTION_KEY, motion ? 'on' : 'off');
    renderer?.setMotion(motion);
    document.getElementById('game')?.classList.toggle('town-still', !motion);
    renderUi();
  });

  // HA-032 retired the floating #town-selection popover; the floating
  // #world-room-panel is the presentation-only Break Room surface.
  const hideResidentCard = () => setInspectorSelection(null);
  const hideRoomPanel = () => {
    const panel = document.getElementById('world-room-panel');
    if (panel) panel.hidden = true;
    setSelection('home', null);
    renderer?.overview?.();
    hideResidentCard();
  };
  const closeRoom = document.getElementById('world-room-close');
  if (closeRoom) listen(closeRoom, 'click', hideRoomPanel);
  listen(document, 'keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    const panel = document.getElementById('world-room-panel');
    if (panel && !panel.hidden) hideRoomPanel();
    else hideResidentCard();
  });


  every(REFRESH_MS, () => { if (!document.hidden) void refresh(); });

  every(1000, () => {
    const expired = expireOverlays(town);
    if (expired !== town) { town = expired; renderer?.applyState(town); renderUi(); }
  });
  listen(document, 'visibilitychange', () => { if (!document.hidden) void refresh(); });


  const remeasure = () => renderer?.resize();
  listen(window, 'resize', remeasure);

  if (typeof ResizeObserver !== 'undefined') {
    let pending = 0;
    const observer = new ResizeObserver(() => {
      if (pending) return;
      pending = window.requestAnimationFrame(() => { pending = 0; remeasure(); });
    });
    observer.observe(host);
    undo.push(() => { observer.disconnect(); if (pending) window.cancelAnimationFrame(pending); });
  }
  const raf = window.requestAnimationFrame(remeasure);
  undo.push(() => window.cancelAnimationFrame(raf));
  after(150, remeasure);
  after(600, remeasure);
  (window as unknown as { __hermesTown?: unknown }).__hermesTown = {
    state: () => town,
    refresh: () => refresh(true),
    setMotion: (value: boolean) => {
      renderer?.setMotion(value);
      motion = value;

      document.getElementById('game')?.classList.toggle('town-still', !value);
      renderUi();
    },
    motion: () => motion,
    summarize: () => summarize(town),

    frames: () => renderer?.frames() ?? -1,
    positions: () => renderer?.positions() ?? [],

    renderer: () => renderer?.kind ?? null,

    _renderer: () => renderer,

    _listeners: () => undo.length,
  };

  unmount = () => {
    clearTimeout(refreshQueued);
    for (const off of undo) off();
    undo.length = 0;
    renderer?.destroy();
    renderer = null;

    bubbleController?.destroy();
    bubbleController = null;

    if (ui?.banner && ui.bannerHome) ui.bannerHome.append(ui.banner);
    ui?.wrap.remove();
    ui = null;
    document.getElementById('game')?.classList.remove('town', 'town-still');
    delete (window as unknown as { __hermesTown?: unknown }).__hermesTown;
  };

  void refresh();
}

function storedMotion(): boolean {
  const stored = window.localStorage.getItem(MOTION_KEY);
  if (stored === 'on') return true;
  if (stored === 'off') return false;
  return !prefersReducedMotion();
}

function buildUi(host: HTMLElement): Ui {

  const stage = document.getElementById('status-world')
    || host.closest('.world-wrap') || host.parentElement || host;
  const wrap = document.createElement('div');
  wrap.className = 'town-hud';
  wrap.innerHTML = [
    '<span id="town-connection" class="town-conn">Connecting…</span>',
    '<span id="town-counts" class="town-counts"></span>',
    '<span id="town-summary" class="town-summary" role="status" aria-live="polite">Reading backend records…</span>',
    '<details id="town-board" class="town-board town-more"><summary>Roles</summary>',
    '<div id="town-rows" class="town-rows"></div></details>',
    '<details id="town-bubble-history" class="town-bubble-history town-more"><summary>Bubbles</summary>',
    '<div id="town-bubble-history-list" class="town-bubble-history__list"></div>',
    '</details>',
    '<button id="town-motion" type="button" aria-pressed="false">Motion: on</button>',
  ].join('');

  const banner = document.querySelector<HTMLElement>('.hermes-live-status');
  const bannerHome = banner?.parentElement ?? null;
  if (banner) wrap.prepend(banner);
  stage.append(wrap);
  return {
    connection: wrap.querySelector('#town-connection')!,
    summary: wrap.querySelector('#town-summary')!,
    counts: wrap.querySelector('#town-counts')!,
    board: wrap.querySelector('#town-board')!,
    rows: wrap.querySelector('#town-rows')!,
    motion: wrap.querySelector('#town-motion')!,
    bubbleHistory: wrap.querySelector('#town-bubble-history')!,
    bubbleHistoryList: wrap.querySelector('#town-bubble-history-list')!,
    wrap, banner, bannerHome,
  };
}

function byNewest(rows: Array<Record<string, any>>): Array<Record<string, any>> {
  return [...rows].sort((a, b) => String(b.created_at || b.started_at || '').localeCompare(String(a.created_at || a.started_at || '')));
}

async function read<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as T;
  } catch (error) {
    console.warn('town: cannot read', path, error);
    return null;
  }
}


async function fetchSignals(): Promise<Signals | null> {
  const [tasks, agent, goals, plans, runs, reviews] = await Promise.all([
    read<Array<Record<string, any>>>('/api/tasks'),
    read<Record<string, any>>('/api/agent/state'),
    read<Array<Record<string, any>>>('/api/goals'),
    read<Array<Record<string, any>>>('/api/investigation-plans'),
    read<Array<Record<string, any>>>('/api/implementations'),
    read<{ reviews?: Array<Record<string, any>> } | Array<Record<string, any>>>('/api/memory-reviews'),
  ]);
  if (tasks === null && goals === null && runs === null) return null;   
  const signals: Signals = {
    tasks, agent, goals, plans, runs,
    memoryReviews: Array.isArray(reviews) ? reviews : (reviews?.reviews || []),
  };
  const newest = byNewest(runs || [])[0];
  if (newest) {
    const revisions = await read<{ attempts?: Array<Record<string, any>> } | Array<Record<string, any>>>(
      `/api/implementations/${encodeURIComponent(newest.id)}/revisions`);
    const attempts = Array.isArray(revisions) ? revisions : (revisions?.attempts || []);
    signals.runs = (runs || []).map(run => run.id === newest.id ? { ...run, revisions: attempts } : run);
    const reviewable = ['candidate_passed', 'candidate_failed', 'evaluation_error'].includes(String(newest.state))
      || attempts.some(a => ['queued', 'running'].includes(String(a.state)));
    if (reviewable) {
      signals.latestReview = await read<Record<string, any>>(
        `/api/implementations/${encodeURIComponent(newest.id)}/review-state`);
      const report = await read<Record<string, any>>(
        `/api/implementations/${encodeURIComponent(newest.id)}/verification`);
      signals.latestVerification = report && typeof report === 'object' && report.state ? report : null;
    }
  }
  return signals;
}

export async function refresh(force = false): Promise<TownState> {
  if (refreshing && !force) return town;
  refreshing = true;
  try {
    const signals = await fetchSignals();
    if (signals) {
      goalTasks.clear();
      goalTitles.clear();
      for (const goal of signals.goals || []) {
        if (typeof goal.task_id === 'string') {
          goalTasks.add(goal.task_id);
          if (typeof goal.title === 'string' && goal.title) goalTitles.set(goal.task_id, goal.title);
        }
      }
      town = setConnection(town, lostAt ? 'reconnecting' : 'live');
      town = withBaseline({ ...town }, signals);
      noteRecentEvents(null);
    } else if (town.connection === 'live') {
      lostAt = Date.now();
      town = setConnection(town, 'reconnecting');
    }
  } finally {
    refreshing = false;
  }
  renderer?.applyState(town);
  renderUi();
  return town;
}

interface BackendEvent {
  sequence?: number;
  type?: string;
  task_id?: string | null;
  payload?: Record<string, unknown>;
  timestamp?: string;

  historical?: boolean;
}

let uiFrame = 0;
function scheduleRenderUi(): void {
  if (uiFrame) return;
  uiFrame = window.requestAnimationFrame(() => {
    uiFrame = 0;
    renderUi();
  });
}

function onEvent(event: BackendEvent | undefined): void {
  if (!event || typeof event.type !== 'string') return;
  const autonomous = isAutonomousTask(event.task_id);
  town = applyEvent(town, event as never, autonomous);


  noteRecentEvents(typeof event.timestamp === 'string' ? event.timestamp : null);
  renderer?.applyState(town);
  scheduleRenderUi();

  if (event.type) {
    bubbleController?.processEvent({
      type: event.type,
      payload: event.payload,
      task_id: event.task_id,
      sequence: event.sequence,
      timestamp: event.timestamp,
      historical: event.historical,
    });

    if (ui?.bubbleHistory.open) bubbleController?.renderHistoryInto(ui.bubbleHistoryList);
  }


  if (/(completed|failed|decided|applied|approved|pruned|error)$/.test(event.type)) {
    clearTimeout(refreshQueued);
    refreshQueued = setTimeout(() => void refresh(), 1500);
  }
}


function isAutonomousTask(taskId: string | null | undefined): boolean {
  return !!taskId && goalTasks.has(taskId);
}

function renderUi(): void {

  const sel = getInspectorSelection();
  if (sel?.kind === 'resident') setInspectorSelection({ ...sel, record: residentRecord(sel.id as Role) });
  else rerenderInspector();
  if (!ui) return;
  const connectionText: Record<Connection, string> = {
    live: '● Live', reconnecting: '● Reconnecting', disconnected: '● Disconnected',
  };
  ui.connection.textContent = connectionText[town.connection]
    + (lostAt && town.connection !== 'live' ? ` since ${clock(lostAt)}` : '');
  ui.connection.dataset.state = town.connection;
  ui.counts.textContent = [
    `${town.counts.working} working`, `${town.counts.waiting} waiting`,
    `${town.counts.finished} goals complete`, `${town.counts.failed} failed`,
  ].join(' · ');
  ui.summary.textContent = summarize(town)
    + (town.observedAt ? ` — read ${clock(town.observedAt)}${town.connection === 'live' ? '' : ' (last known)'}` : '');

  const motionLabel = `Motion: ${motion ? 'on' : 'off'}`;
  if (ui.motion.textContent !== motionLabel) ui.motion.textContent = motionLabel;
  ui.motion.setAttribute('aria-pressed', String(!motion));

  const rowsSig = JSON.stringify([
    ROLES.map(r => [town.residents[r].name, town.residents[r].state, town.residents[r].label, ROSTER[r].title]),
    town.unknownEvents, motion,
  ]);
  if (ui.rows.dataset.sig !== rowsSig) {
  ui.rows.dataset.sig = rowsSig;
  ui.rows.replaceChildren();
  for (const role of ROLES) {
    const resident = town.residents[role];
    const row = document.createElement('p');
    row.className = 'town-row';
    row.dataset.state = resident.state;
    const name = document.createElement('strong');
    name.textContent = `${resident.name} · ${ROSTER[role].title}`;
    const detail = document.createElement('span');
    detail.textContent = `${ACTIVITY_WORDS[resident.state]} — ${resident.label}`;
    row.append(name, detail);
    ui.rows.append(row);
  }
  if (town.unknownEvents.length) {
    const note = document.createElement('p');
    note.className = 'town-row town-row-unknown';
    note.textContent = `Unmapped events (no area is animated for these): ${town.unknownEvents.join(', ')}`;
    ui.rows.append(note);
  }
  }
  if (!motion) ui.board.open = true;


  const busy = ROLES.map(r => town.residents[r]).find(r => r.state === 'working' || r.state === 'queued');
  const room = document.getElementById('room');
  const activity = document.getElementById('activity');
  if (room) room.textContent = busy ? locationLabel(busy.location) : locationLabel('town_square');
  if (activity) activity.textContent = busy ? ACTIVITY_WORDS[busy.state] + ': ' + busy.label : 'idle';

  if (busy) {
    const strip = document.getElementById('studio-status');
    const detail = document.getElementById('studio-detail');
    if (strip) strip.textContent = `${busy.name} · ${locationLabel(busy.location)}`;
    if (detail) detail.textContent = busy.label;
    const mood = document.getElementById('persona-mood');
    if (mood) mood.textContent = moodFor(busy.state);
  } else {
    const strip = document.getElementById('studio-status');
    const detail = document.getElementById('studio-detail');
    const waiting = ROLES.map(r => town.residents[r]).filter(r => r.state === 'waiting_approval');
    if (strip) strip.textContent = 'Command center · no role working';
    if (detail) detail.textContent = waiting.length
      ? `Waiting for you: ${waiting.map(r => ROSTER[r.role].title).join(', ')}`
      : 'Nothing waiting';
  }
  const narrative = document.getElementById('persona-narrative');
  if (narrative) {
    const name = document.getElementById('persona-display')?.textContent || 'Hermes';
    narrative.textContent = busy
      ? `${name} is coordinating: ${busy.name} is ${busy.label.toLowerCase()}.`
      : `${name} is monitoring the lab: no role is working right now.`;
  }
}

function moodFor(state: Activity): string {
  return ({ working: 'Focused', queued: 'Waiting', waiting_approval: 'Attentive', failed: 'Concerned',
    blocked: 'Concerned', completed: 'Pleased', idle: 'Relaxed', unknown: 'Observant' } as Record<Activity, string>)[state];
}

function clock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString();
}

import { openWorkspace, openWorkView, openTask, setSelection, type WorkView, type Workspace } from './navigation-state.ts';
import { registerKindRenderer, rerenderInspector, setInspectorSelection, getInspectorSelection, KIND_LABEL, type ResidentRecord, type ResidentEventLine } from './context-inspector';


function resolveView(view: string): { workspace?: Workspace; workView?: WorkView } {

  const direct: Record<string, Workspace> = {
    overview: 'home', activity: 'activity', evidence: 'results',
    results: 'results', memory: 'knowledge',
  };
  const root = direct[view];
  if (root) return { workspace: root };
  const workview: Record<string, WorkView> = {
    discovery: 'discoveries', planning: 'plans', build: 'builds',
    goals: 'goals', tasks: 'tasks',
  };
  const subview = workview[view];
  return subview ? { workView: subview } : {};
}

function openView(view: string): void {

  const dest = resolveView(view);
  if (dest.workspace) openWorkspace(dest.workspace);
  else if (dest.workView) openWorkView(dest.workView);
}

function showBuilding(location: LocationId): void {
  const place = TOWN_LOCATIONS[location];
  if (!place) return;

  const panel = document.getElementById('world-room-panel');
  if (panel) panel.hidden = true;
  setSelection('home', { kind: 'room', id: location });
  const info = document.getElementById('room-info');
  if (info) info.textContent = `${locationLabel(location)}: ${locationPurpose(location)}`;
  renderer?.focusRoom?.(location);  

  setInspectorSelection(null);
}


const recentEvents = new Map<Role, ResidentEventLine[]>();
const RECENT_EVENT_LIMIT = 5;

function noteRecentEvents(timestamp: string | null): void {
  for (const role of ROLES) {
    const res = town.residents[role];
    if (!res.eventType) continue;
    const list = recentEvents.get(role) ?? [];
    const head = list[0];
    if (head && head.type === res.eventType && head.sequence === res.sequence) continue;
    list.unshift({ type: res.eventType, sequence: res.sequence,
      timestamp: timestamp ?? (res.observedAt ? clock(res.observedAt) : null) });
    if (list.length > RECENT_EVENT_LIMIT) list.length = RECENT_EVENT_LIMIT;
    recentEvents.set(role, list);
  }
}

function recentEventsFor(role: Role): ResidentEventLine[] {
  if (!recentEvents.has(role)) noteRecentEvents(null);  
  return recentEvents.get(role) ?? [];
}

function residentRecord(role: Role): ResidentRecord {
  const resident = town.residents[role];
  const place = TOWN_LOCATIONS[resident.location];

  const goalTitle = resident.taskId ? goalTitles.get(resident.taskId) : undefined;
  const rows: Array<[string, string]> = [
    ['Place', roomForRole(role).label],
    ['Why', isAutonomousTask(resident.taskId)
      ? `Autonomous — investigation goal${goalTitle ? ` “${goalTitle}”` : ''}`
      : 'User-directed — chat or manual goal'],
    ['Project/task', resident.project || resident.taskId || '—'],
    ['Workflow id', resident.workflowId || '—'],
    ['Observed', `records ${clock(resident.observedAt)} · ${resident.source}`],
    ['Backend read', town.observedAt ? clock(town.observedAt) : '—'],
  ];
  return {
    name: resident.name, title: ROSTER[role].title, state: resident.state,
    operation: `${ACTIVITY_WORDS[resident.state]} · ${resident.label}`,
    rows, taskId: resident.taskId, events: recentEventsFor(role),
    view: place.view, ...resolveView(place.view),
  };
}

function showResident(role: Role): void {
  if (!ROLES.includes(role)) return;
  const resident = town.residents[role];

  setSelection('home', { kind: 'room', id: resident.location });

  setInspectorSelection({ kind: 'resident', id: role, record: residentRecord(role) });
}


window.addEventListener('focus', () => { town = expireOverlays(town); renderUi(); });

window.addEventListener('hermes:world-camera', (event: Event) => {
    const detail = (event as CustomEvent<{ action?: string; room?: string }>).detail;
    if (detail?.action === 'overview') renderer?.overview?.();
    else if (detail?.action === 'focus' && detail.room) renderer?.focusRoom?.(detail.room);
});

