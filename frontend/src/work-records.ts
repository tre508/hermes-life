/**
 * Shared Work record components (redesign §17 phase 4 — one kit, every page).
 *
 * Compact record rows, tab strips, status badges, search inputs and empty
 * states used by the Work subpages. Presentation only: every caller keeps its
 * own data ownership, endpoints and derived-status helpers — this module never
 * fetches and never derives a second truth about state. It only SHAPES what a
 * caller already knows.
 *
 * Pure DOM builders with no CSS import and no Node globals, so tests can
 * import this file directly (the stylesheet is loaded once by main.v2.ts).
 */

export type Tone = 'running' | 'ok' | 'wait' | 'bad' | 'off' | 'accent';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

const node = (tag: string, text = '', cls = ''): HTMLElement => {
    const n = document.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
};

/**
 * Map a status word to a visual tone. Reads ONE status string the caller
 * already derived (workflow resolver output or record state) — never the raw
 * record — so callers stay the single source of state truth.
 */
export function stateTone(status: string): Tone {
    const t = status.toLowerCase();
    if (!t || t === 'unknown') return 'off';
    if (/(cancel|reject|fail|error|interrupt|blocked|stopped)/.test(t)) return 'bad';
    if (/(await|review|approval|ready|proposal|proposed|waiting|queued|defer|pending|draft)/.test(t)) return 'wait';
    if (/(running|building|testing|evaluating|implementing|preparing|working|active|in_progress|started|editing)/.test(t)) return 'running';
    if (/(complete|passed|accepted|applied|verified|done|success)/.test(t)) return 'ok';
    if (/(superseded|history|archived|dismiss|excluded)/.test(t)) return 'off';
    return 'accent';
}

export const badge = (text: string, tone: Tone = stateTone(text)): HTMLElement =>
    node('span', text, `wr-chip wr-chip-${tone}`);

/** Compact stamp: today → clock time, this year → "Nov 9", older → full date. */
export function shortStamp(value: unknown, now = new Date()): string {
    if (!value) return '—';
    const d = new Date(String(value));
    if (!Number.isFinite(d.getTime())) return '—';
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sameYear = d.getFullYear() === now.getFullYear();
    if (sameYear) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

/** One-line record title: collapse whitespace, cut at a word boundary. */
export function titleLine(text: string, max = 120): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return (space > max * 0.6 ? cut.slice(0, space) : cut) + '…';
}

export interface TabDef { id: string; label: string; count?: number }

/** Tab strip with counts; the caller owns which tab is active. */
export function tabStrip(tabs: TabDef[], active: string, onPick: (id: string) => void): HTMLElement {
    const nav = node('nav', '', 'wr-tabs');
    nav.setAttribute('aria-label', 'Filtered views');
    for (const tab of tabs) {
        const b = node('button', tab.count === undefined ? tab.label : `${tab.label} (${tab.count})`) as HTMLButtonElement;
        b.type = 'button';
        b.dataset.tab = tab.id;
        b.setAttribute('aria-pressed', String(tab.id === active));
        if (tab.id === active) b.classList.add('active');
        b.addEventListener('click', () => onPick(tab.id));
        nav.append(b);
    }
    return nav;
}

/** Search input; debounced-free — callers throttle if they need to. */
export function searchInput(placeholder: string, onInput: (q: string) => void, value = ''): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'wr-search';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.value = value;
    input.addEventListener('input', () => onInput(input.value.trim().toLowerCase()));
    return input;
}

export interface RowOptions {
    title: string;
    meta?: string;
    /** Status text the caller derived (workflow resolver or record state). */
    state?: string;
    /** Extra trailing chips (verification, origin, priority). */
    chips?: Array<{ label: string; tone?: Tone }>;
    actions?: HTMLElement[];
    onSelect?: () => void;
    selected?: boolean;
    /**dim rows read as finished/superseded history. */
    dim?: boolean;
    /** Optional linked-lifecycle strip (§13), rendered on its own wrapped line
     *  below the row content on the same row box. */
    strip?: HTMLElement;
}

/**
 * One compact record row (44–52px): title + secondary meta on the left,
 * status chip, action buttons on the right. The whole row is clickable when
 * `onSelect` is given; action buttons stop propagation so both work.
 */
export function recordRow(opts: RowOptions): HTMLElement {
    const row = node('div', '', 'wr-row');
    if (opts.selected) row.classList.add('wr-row-selected');
    if (opts.dim) row.classList.add('wr-row-dim');
    const main = node('div', '', 'wr-row-main');
    main.append(node('span', opts.title, 'wr-row-title'));
    if (opts.meta) main.append(node('span', opts.meta, 'wr-row-meta'));
    row.append(main);
    if (opts.state) row.append(badge(opts.state));
    for (const chip of opts.chips ?? []) row.append(badge(chip.label, chip.tone ?? stateTone(chip.label)));
    if (opts.actions?.length) {
        const actions = node('div', '', 'wr-row-actions');
        for (const a of opts.actions) actions.append(a);
        row.append(actions);
    }
    if (opts.onSelect) {
        row.classList.add('wr-row-clickable');
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.addEventListener('click', opts.onSelect);
        row.addEventListener('keydown', (ev) => {
            if ((ev as KeyboardEvent).key === 'Enter' || (ev as KeyboardEvent).key === ' ') {
                ev.preventDefault();
                opts.onSelect?.();
            }
        });
    }
    if (opts.strip) {
        row.classList.add('wr-row-stripped');
        const wrap = node('div', '', 'wr-row-strip');
        wrap.append(opts.strip);
        row.append(wrap);
    }
    return row;
}

/** Column header row for a table of record rows. */
export function tableHead(cells: string[]): HTMLElement {
    const head = node('div', '', 'wr-thead');
    for (const c of cells) head.append(node('span', c, 'wr-th'));
    return head;
}

/** Named section heading inside a workspace panel (one level only — the
 *  workspace header owns the page title; this never repeats it). */
export function sectionHeading(text: string, trailing?: HTMLElement): HTMLElement {
    const head = node('div', '', 'wr-section-head');
    head.append(node('h3', text));
    if (trailing) head.append(trailing);
    return head;
}

/** Empty state: what is (not) here, why, and the one way to change it. */
export function emptyState(title: string, hint: string, action?: HTMLElement): HTMLElement {
    const box = node('div', '', 'wr-empty');
    box.append(node('p', title, 'wr-empty-title'), node('p', hint, 'wr-empty-hint'));
    if (action) box.append(action);
    return box;
}

/** Left/right toolbar row: controls on the left, transient actions right. */
export function toolbarRow(left: HTMLElement[], right: HTMLElement[] = []): HTMLElement {
    const bar = node('div', '', 'wr-toolbar');
    const l = node('div', '', 'wr-toolbar-left');
    for (const c of left) l.append(c);
    const r = node('div', '', 'wr-toolbar-right');
    for (const c of right) r.append(c);
    bar.append(l, r);
    return bar;
}

/** Compact icon-ish refresh button for a panel's toolbar. */
export function refreshButton(label: string, onClick: () => void): HTMLButtonElement {
    const b = node('button', label) as HTMLButtonElement;
    b.type = 'button';
    b.className = 'wr-btn';
    b.addEventListener('click', onClick);
    return b;
}

/** A small quiet action button for use inside rows/toolbars. */
export function actionButton(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = node('button', label) as HTMLButtonElement;
    b.type = 'button';
    b.className = 'wr-btn wr-btn-small' + (cls ? ' ' + cls : '');
    b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onClick();
    });
    return b;
}

/** Drawer-style detail region that slides in under/beside a record list. */
export function detailHost(id: string): HTMLElement {
    let host = $(id);
    if (!host) {
        host = node('div', '', 'wr-detail');
        host.id = id;
    }
    return host;
}
