// Shared UI primitives for work views: tones, badges, tab strips, search input, record rows and empty states.


export type Tone = 'running' | 'ok' | 'wait' | 'bad' | 'off' | 'accent';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

const node = (tag: string, text = '', cls = ''): HTMLElement => {
    const n = document.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
};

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


export function titleLine(text: string, max = 120): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return (space > max * 0.6 ? cut.slice(0, space) : cut) + '…';
}

export interface TabDef { id: string; label: string; count?: number }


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

    state?: string;

    chips?: Array<{ label: string; tone?: Tone }>;
    actions?: HTMLElement[];
    onSelect?: () => void;
    selected?: boolean;

    dim?: boolean;
    

    strip?: HTMLElement;
}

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


export function tableHead(cells: string[]): HTMLElement {
    const head = node('div', '', 'wr-thead');
    for (const c of cells) head.append(node('span', c, 'wr-th'));
    return head;
}

export function sectionHeading(text: string, trailing?: HTMLElement): HTMLElement {
    const head = node('div', '', 'wr-section-head');
    head.append(node('h3', text));
    if (trailing) head.append(trailing);
    return head;
}


export function emptyState(title: string, hint: string, action?: HTMLElement): HTMLElement {
    const box = node('div', '', 'wr-empty');
    box.append(node('p', title, 'wr-empty-title'), node('p', hint, 'wr-empty-hint'));
    if (action) box.append(action);
    return box;
}


export function toolbarRow(left: HTMLElement[], right: HTMLElement[] = []): HTMLElement {
    const bar = node('div', '', 'wr-toolbar');
    const l = node('div', '', 'wr-toolbar-left');
    for (const c of left) l.append(c);
    const r = node('div', '', 'wr-toolbar-right');
    for (const c of right) r.append(c);
    bar.append(l, r);
    return bar;
}


export function refreshButton(label: string, onClick: () => void): HTMLButtonElement {
    const b = node('button', label) as HTMLButtonElement;
    b.type = 'button';
    b.className = 'wr-btn';
    b.addEventListener('click', onClick);
    return b;
}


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


export function detailHost(id: string): HTMLElement {
    let host = $(id);
    if (!host) {
        host = node('div', '', 'wr-detail');
        host.id = id;
    }
    return host;
}
