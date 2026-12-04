// Groups per-task tool runs into categories (read, edit, shell, test, web, memory) and renders collapsible activity cards.


export type ToolStatus = 'pending' | 'completed' | 'failed';

export interface ToolRun {

  toolCallId: string;
  toolName: string;

  target: string;
  status: ToolStatus;

  sequence: number;
  startTime: string;

  endTime?: string;

  summary?: string;
}

export interface ToolGroup {

  category: 'read' | 'edit' | 'shell' | 'test' | 'web' | 'memory' | 'other';
  callCount: number;
  runs: ToolRun[];
  startTime: string;
  endTime?: string;

  status: ToolStatus;
}

const READ_KIND = /^(read_file|read|_?cat|head|grep|^search$|^find$|^list$|^glob$|^ls$|browse|^fetch$|retrieve)$/i;
const EDIT_KIND = /^(write_file|create_file|patch_apply|^write$|edit_file|^edit$|^patch$|^apply$)$/i;
const SHELL_KIND = /^(terminal|^exec$|^run$|^shell$|^cmd$|^bash$|^sh$)$/i;
const TEST_KIND  = /^(test|pytest|^pytest_run$|verify|^verify_criteria$|^lint$|^check$|^evaluate$)$/i;
const MEMORY_KIND = /^(memory|recall|store_memory|^note$|^vault$|archive|^reflect$|^lesson$)$/i;
const WEB_KIND   = /^(web_search|web_fetch|^browse$|^arxiv$|^fetch_url$|^search_api$|^http$)$/i;

export function categoriseTool(name: string): ToolGroup['category'] {
  const n = (name || '').toLowerCase();
  if (!n) return 'other';
  if (READ_KIND.test(n)) return 'read';
  if (EDIT_KIND.test(n)) return 'edit';
  if (SHELL_KIND.test(n)) return 'shell';
  if (TEST_KIND.test(n)) return 'test';
  if (WEB_KIND.test(n)) return 'web';
  if (MEMORY_KIND.test(n)) return 'memory';
  return 'other';
}

export const CATEGORY_LABEL: Record<ToolGroup['category'], string> = {
  read: 'Reading files',
  edit: 'Editing code',
  shell: 'Running commands',
  test: 'Running tests',
  web: 'Fetching from the web',
  memory: 'Recording memory',
  other: 'Other tools',
};

const STATUS_BADGE: Record<ToolStatus, string> = {
  pending: '⋯ in progress',
  completed: '✓ done',
  failed: '✗ failed',
};

interface RawEvent {
  sequence?: number;
  type?: string;
  payload?: Record<string, unknown>;
  task_id?: string | null;
  timestamp?: string;
}

interface MutableRun {
  toolCallId: string;
  toolName: string;
  target: string;
  status: ToolStatus;
  sequence: number;
  startTime: string;
  endTime?: string;
  summary?: string;
}

export function groupToolActivity(events: ReadonlyArray<RawEvent>, taskId?: string): ToolGroup[] {

  const own: RawEvent[] = [];
  for (const e of events) {
    if (taskId && String(e.task_id || '') !== String(taskId)) continue;
    if (e.type !== 'hermes.tool_use' && e.type !== 'hermes.tool_result') continue;
    own.push(e);
  }

  const runsByCallId = new Map<string, MutableRun>();

  for (const e of own) {
    const payload = e.payload || {};
    const type = e.type || '';
    const toolName = toolNameFrom(payload);
    const id = toolCallIdFrom(payload);
    const ts = e.timestamp || new Date().toISOString();
    if (!id) continue; 
    if (type === 'hermes.tool_use') {
      runsByCallId.set(id, {
        toolCallId: id,
        toolName,
        target: toolTargetFrom(payload),
        status: 'pending',
        sequence: Number(e.sequence || 0),
        startTime: ts,
      });
    } else if (type === 'hermes.tool_result') {
      const isError = payload.is_error === true || payload.error || payload.failed === true;
      const exists = runsByCallId.get(id);
      const summary = isError
        ? `Error: ${String(payload.error ?? payload.message ?? 'tool failed').slice(0, 120)}`
        : resultSummaryFrom(payload);
      if (exists) {
        exists.status = isError ? 'failed' : 'completed';
        exists.endTime = ts;
        exists.summary = summary;
      } else {

        runsByCallId.set(id, {
          toolCallId: id,
          toolName,
          target: toolTargetFrom(payload),
          status: isError ? 'failed' : 'completed',
          sequence: 0,
          startTime: ts,
          endTime: ts,
          summary,
        });
      }
    }
  }

  const buckets = new Map<ToolGroup['category'], MutableRun[]>();
  for (const r of runsByCallId.values()) {
    const cat = categoriseTool(r.toolName);
    let arr = buckets.get(cat);
    if (!arr) { arr = []; buckets.set(cat, arr); }
    arr.push(r);
  }

  const order: ToolGroup['category'][] = ['read', 'shell', 'edit', 'test', 'web', 'memory', 'other'];
  const groups: ToolGroup[] = [];
  for (const cat of order) {
    const arr = buckets.get(cat);
    if (!arr || !arr.length) continue;
    arr.sort((a, b) => a.sequence - b.sequence);
    const status = arr.reduce<ToolStatus>(
      (worst, r) => r.status === 'pending' ? 'pending'
                : r.status === 'failed' ? (worst === 'pending' ? worst : 'failed')
                : worst,
      'completed',
    );
    const startTime = arr[0].startTime;
    const last = arr[arr.length - 1];
    const endTime = last.endTime;
    groups.push({
      category: cat,
      callCount: arr.length,
      runs: arr.map(r => ({ ...r })),
      startTime,
      endTime,
      status,
    });
  }
  return groups;
}

function toolNameFrom(p: Record<string, unknown>): string {
  const v = (p.name as string) ?? (p.tool_name as string) ?? (p.tool as string);
  return v ? String(v) : 'tool';
}

function toolCallIdFrom(p: Record<string, unknown>): string | null {
  const id = p.tool_call_id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function toolTargetFrom(p: Record<string, unknown>): string {
  const inputs = p.input ?? p.arguments ?? p.parameters ?? p.args;
  if (typeof inputs === 'string') return inputs.slice(0, 140);
  if (inputs && typeof inputs === 'object') {
    try {
      const s = JSON.stringify(inputs);
      return s.length > 140 ? s.slice(0, 137) + '…' : s;
    } catch { /* fallthrough */ }
  }
  const alt = (p.command as string) ?? (p.path as string) ?? (p.prompt as string);
  return alt ? String(alt).slice(0, 140) : '';
}

function resultSummaryFrom(p: Record<string, unknown>): string {
  const out = p.output ?? p.result ?? p.content;
  if (typeof out === 'string') return out.length > 160 ? out.slice(0, 157) + '…' : out;
  if (out && typeof out === 'object') {
    try {
      const s = JSON.stringify(out);
      return s.length > 160 ? s.slice(0, 157) + '…' : s;
    } catch { return ''; }
  }
  return '';
}

export interface RenderOptions {
  host: HTMLElement;
  groups: ToolGroup[];

  expandFirst?: boolean;

  onRunClick?: (toolCallId: string) => void;
}

export function renderToolGroups(opts: RenderOptions) {
  const { host, groups } = opts;
  host.replaceChildren();
  if (!groups.length) {
    const p = document.createElement('p');
    p.className = 'tool-group__empty hint';
    p.textContent = 'No tool activity yet.';
    host.append(p);
    return;
  }
  for (const [i, g] of groups.entries()) {
    host.append(renderGroup(g, { expanded: !!opts.expandFirst && i === 0, onRunClick: opts.onRunClick }));
  }
}

function renderGroup(g: ToolGroup, opts: { expanded: boolean; onRunClick?: (id: string) => void }): HTMLElement {
  const card = document.createElement('section');
  card.className = `tool-group tool-group--${g.category}`;
  card.dataset.category = g.category;

  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'tool-group__head';
  head.setAttribute('aria-expanded', String(opts.expanded));

  const label = document.createElement('span');
  label.className = 'tool-group__label';
  label.textContent = `${CATEGORY_LABEL[g.category]} — ${g.callCount} operation${g.callCount === 1 ? '' : 's'}`;
  head.append(label);

  const status = document.createElement('span');
  status.className = `tool-group__status tool-group__status--${g.status}`;
  status.textContent = STATUS_BADGE[g.status];
  head.append(status);

  const chevron = document.createElement('span');
  chevron.className = 'tool-group__chevron';
  chevron.textContent = '▾';
  head.append(chevron);

  head.addEventListener('click', () => {
    const open = card.classList.toggle('tool-group--open');
    head.setAttribute('aria-expanded', String(open));
    chevron.textContent = open ? '▴' : '▾';
  });
  card.append(head);

  const list = document.createElement('ol');
  list.className = 'tool-group__list';
  list.hidden = !opts.expanded;
  for (const r of g.runs) list.append(renderRun(r, opts.onRunClick));
  card.append(list);

  return card;
}

function renderRun(r: ToolRun, onRunClick?: (id: string) => void): HTMLElement {
  const li = document.createElement('li');
  li.className = `tool-run tool-run--${r.status}`;
  li.dataset.toolCallId = r.toolCallId;
  const status = document.createElement('span');
  status.className = 'tool-run__status';
  status.textContent = STATUS_BADGE[r.status];
  li.append(status);
  const name = document.createElement('code');
  name.className = 'tool-run__name';
  name.textContent = r.toolName;
  li.append(name);
  if (r.target) {
    const target = document.createElement('code');
    target.className = 'tool-run__target';
    target.textContent = r.target.length > 80 ? r.target.slice(0, 77) + '…' : r.target;
    li.append(target);
  }
  if (r.summary) {
    const summary = document.createElement('div');
    summary.className = 'tool-run__summary';
    summary.textContent = r.summary.length > 200 ? r.summary.slice(0, 197) + '…' : r.summary;
    li.append(summary);
  }
  if (onRunClick) {
    li.style.cursor = 'pointer';
    li.addEventListener('click', () => onRunClick(r.toolCallId));
  }
  return li;
}

export const toolGroupConstants = { CATEGORY_LABEL, STATUS_BADGE };
