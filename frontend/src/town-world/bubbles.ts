// Bubble controller: categorises hermes events into thought, tool, execution, success, error and waiting bubbles with redaction, merging content and rendering them above residents.


import type { Role, Activity, LocationId } from '../town-model';
import { ROLES, ROSTER } from '../town-model';
import type { TownRenderer, RendererPoint } from '../town-renderer';

export type BubbleCategory = 'thought' | 'tool' | 'execution' | 'success' | 'error' | 'waiting';

export interface BubbleContent {

  id?: string;

  headline: string;

  details?: string;

  toolName?: string;

  toolTarget?: string;

  status?: 'running' | 'completed' | 'failed' | 'blocked';

  startTime?: number;

  endTime?: number;

  taskId?: string;

  sequence?: number;
  

  functionalCategory?: string;

  _streamFragment?: string;
}

export interface BubbleState {
  role: Role;
  category: BubbleCategory;
  content: BubbleContent;

  id: string;

  createdAt: number;

  visible: boolean;

  expanded: boolean;

  animationState: 'entering' | 'visible' | 'exiting' | 'hidden';
}

export interface BubbleConfig {

  maxPerResident: number;

  defaultDuration: number;

  terminalDuration: number;

  fadeDuration: number;

  maxHistory: number;
}

const DEFAULT_CONFIG: BubbleConfig = {
  maxPerResident: 1,
  defaultDuration: 8000,
  terminalDuration: 5000,
  fadeDuration: 300,
  maxHistory: 100,
};

const HOVER_REVEAL_DELAY = 250;

const RUNTIME_EVENTS = /^hermes\.(text|system|tool_use|tool_result|result)$/;

const SCHEME_CRED = /\b(basic|bearer|digest)\s+([A-Za-z0-9._~+/=-]{8,})/gi;
const SENSITIVE_KEY =
  /((?:pass(?:word)?|secret|token|api[-_ ]?key|authorization|credential|bearer)["']?\s*[:=]\s*)(?:(basic|bearer|digest)\s+)?("[^"]*"|'[^']*'|[^\r\n]*?(?=[ \t]*(?:\\["']|[,;|&"'\])}])|\r?\n|$))/gi;
export function redactSensitive(text: string): string {
  if (!text) return text;
  return text
    // Scheme-prefixed credentials FIRST ("Bearer <token>", "Basic <token>")
    // — otherwise the key=value pass consumes the scheme word as the value
    // and the real token survives.
    .replace(SCHEME_CRED, (_m, scheme: string) => `${scheme} ••••`)
    // HA-015: keep the scheme word ("Basic ••••") — only the credential is
    // a value; the scheme label is structure.
    .replace(SENSITIVE_KEY, (_m, key: string, scheme?: string) =>
      `${key}${scheme ? `${scheme} ` : ''}••••`);
}

function toolNameFrom(payload: Record<string, unknown>): string {
  const raw =
    (payload.name as string) ??
    (payload.tool_name as string) ??
    (payload.tool as string) ??
    '';
  return raw ? String(raw) : 'tool';
}

function toolTargetFrom(payload: Record<string, unknown>): string {
  const inputs = payload.input ?? payload.arguments ?? payload.parameters ?? payload.args;
  if (typeof inputs === 'string') return inputs.slice(0, 140);
  if (inputs && typeof inputs === 'object') {
    try {
      const s = JSON.stringify(inputs);
      return s.length > 140 ? s.slice(0, 137) + '…' : s;
    } catch {
      return String(inputs).slice(0, 140);
    }
  }


  const interesting = (payload.command as string) ?? (payload.path as string) ?? (payload.prompt as string);
  return interesting ? String(interesting).slice(0, 140) : '';
}

function toolHeadlineFrom(toolName: string, payload: Record<string, unknown>): string {
  const target = toolTargetFrom(payload);
  const lower = toolName.toLowerCase();
  const input = (payload.input as Record<string, unknown>) || {};


  if (lower === 'terminal' || lower === 'bash' || lower === 'shell' || lower === 'exec') {
    const cmd = (payload.command as string) ?? (input.command as string) ?? '';
    if (cmd) {
      const short = cmd.trim().split(/\s+/)[0]; 
      const rest = cmd.trim().slice(short.length).trim();
      return `Running: ${short}${rest ? ' ' + rest.slice(0, 80) : ''}`;
    }
    return `Running terminal`;
  }


  if (lower === 'read_file' || lower === 'cat' || lower === 'read') {
    const path = (payload.path as string) ?? (input.path as string) ?? target;
    return path ? `Reading ${path}` : 'Reading file';
  }


  if (lower === 'write_file' || lower === 'write') {
    const path = (payload.path as string) ?? (input.path as string) ?? target;
    return path ? `Writing ${path}` : 'Writing file';
  }
  if (lower === 'edit_file' || lower === 'edit' || lower === 'patch') {
    const path = (payload.path as string) ?? (input.path as string) ?? target;
    return path ? `Editing ${path}` : 'Editing file';
  }


  if (lower === 'grep' || lower === 'search' || lower === 'glob' || lower === 'find') {
    const pattern = (payload.pattern as string) ?? (input.pattern as string) ?? target;
    return pattern ? `Searching for ${pattern}` : `Running ${toolName}`;
  }


  if (lower === 'ls' || lower === 'list' || lower === 'dir') {
    const path = (payload.path as string) ?? (input.path as string) ?? target;
    return path ? `Listing ${path}` : 'Listing directory';
  }


  if (lower === 'pytest' || lower === 'test' || lower === 'verify' || lower === 'lint' || lower === 'check') {
    const args = (payload.args as string[]) ?? (input.args as string[]) ?? [];
    const targetStr = Array.isArray(args) && args.length ? args.join(' ') : target;
    return targetStr ? `Testing ${targetStr}` : `Running ${toolName}`;
  }


  if (lower === 'git') {
    const sub = (payload.subcommand as string) ?? (input.subcommand as string) ?? ((payload.args as string[]) ?? [])[0] ?? '';
    return sub ? `Git ${sub}` : 'Running git';
  }


  if (lower === 'browse' || lower === 'web' || lower === 'fetch' || lower === 'http' || lower === 'web_search') {
    const url = (payload.url as string) ?? (input.url as string) ?? target;
    return url ? `Browsing ${url}` : `Running ${toolName}`;
  }


  if (lower === 'memory' || lower === 'recall' || lower === 'vault' || lower === 'archive') {
    const query = (payload.query as string) ?? (input.query as string) ?? target;
    return query ? `Recalling ${query}` : `Running ${toolName}`;
  }


  if (target) {
    return `${toolName} ${target}`.slice(0, 120);
  }

  return `Using ${toolName}`;
}

function resultSummaryFrom(payload: Record<string, unknown>): string {


  const isError = payload.is_error === true || payload.error || payload.failed === true;
  if (isError) {
    const msg = String(payload.error ?? payload.output ?? payload.message ?? 'Tool failed').slice(0, 160);
    return `Error: ${msg}`;
  }
  const out = payload.output ?? payload.result ?? payload.content;
  if (typeof out === 'string') return out.length > 160 ? out.slice(0, 157) + '…' : out;
  try {
    const s = JSON.stringify(out);
    return s.length > 160 ? s.slice(0, 157) + '…' : s;
  } catch {
    return String(out).slice(0, 160) || 'Tool finished';
  }
}

export function categorizeEvent(event: {
  type: string;
  payload?: Record<string, unknown>;
  task_id?: string | null;
  sequence?: number;
  timestamp?: string;
}): { role: Role; category: BubbleCategory; content: BubbleContent } | null {
  const type = event.type;
  const payload = event.payload || {};
  const taskId = event.task_id || undefined;
  const sequence = event.sequence;
  const now = Date.now();


  if (type === 'hermes.tool_use') {
    const toolName = toolNameFrom(payload);
    const toolTarget = toolTargetFrom(payload);

    const role: Role = 'coordinator';
    const functionalCategory = determineFunctionalCategoryForTool(toolName);


    const id = typeof payload.tool_call_id === 'string' ? payload.tool_call_id : undefined;

    return {
      role,
      category: 'tool',
      content: {
        id,
        headline: redactSensitive(toolHeadlineFrom(toolName, payload)),
        details: toolTarget ? redactSensitive(toolTarget) : undefined,
        toolName,
        toolTarget: redactSensitive(toolTarget),
        functionalCategory,
        status: 'running',
        startTime: now,
        taskId,
        sequence,
      },
    };
  }


  if (type === 'hermes.tool_result') {
    const toolName = toolNameFrom(payload);
    const toolTarget = toolTargetFrom(payload);


    const role: Role = 'coordinator';
    const functionalCategory = determineFunctionalCategoryForTool(toolName);
    const isError = payload.is_error === true || payload.error || payload.failed === true;
    const id = typeof payload.tool_call_id === 'string' ? payload.tool_call_id : undefined;

    const resultSummary = resultSummaryFrom(payload);
    const headline = isError
      ? `Failed: ${toolName}`
      : (id ? `${toolName} returned` : `Completed: ${toolName}`);

    return {
      role,
      category: isError ? 'error' : 'success',
      content: {
        id,
        headline,
        details: resultSummary ? redactSensitive(resultSummary) : undefined,
        toolName,
        toolTarget: redactSensitive(toolTarget),
        functionalCategory,
        status: isError ? 'failed' : 'completed',
        startTime: now,
        endTime: now,
        taskId,
        sequence,
      },
    };
  }

  if (type === 'hermes.text') {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text) return null;

    return {
      role: 'coordinator',
      category: 'thought',
      content: {
        headline: text.length > 120 ? text.slice(0, 117) + '…' : text,
        details: text, // Single fragment; controller will accumulate
        status: 'running',
        startTime: now,
        taskId,
        sequence,

        _streamFragment: text,
      },
    };
  }

  if (type === 'hermes.result') {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    const exit = payload.exit_code;
    const headline = text
      ? (text.split(/\r?\n/).find(l => l.trim()) || text).slice(0, 120)
      : 'Task completed';
    return {
      role: 'coordinator',
      category: 'success',
      content: {
        headline: headline + (text.length > 120 ? '…' : ''),
        details: text.slice(0, 800) || (exit === 0 ? 'Result delivered cleanly' : `Result exit_code=${String(exit)}`),
        status: exit === 0 || exit === undefined ? 'completed' : 'failed',
        startTime: now,
        endTime: now,
        taskId,
        sequence,
      },
    };
  }

  if (type === 'hermes.system') {
    return null;
  }


  if (type === 'task.queued') {
    return {
      role: 'coordinator',
      category: 'waiting',
      content: {
        headline: 'Task queued',
        details: 'Waiting to start',
        status: 'running',
        startTime: now,
        taskId,
        sequence,
      },
    };
  }

  if (type === 'task.started') {
    return {
      role: 'coordinator',
      category: 'execution',
      content: {
        headline: 'Task started',
        details: 'Hermes is working',
        status: 'running',
        startTime: now,
        taskId,
        sequence,
      },
    };
  }

  if (type === 'task.completed') {
    return {
      role: 'coordinator',
      category: 'success',
      content: {
        headline: 'Task completed',
        details: 'Result available',
        status: 'completed',
        startTime: now,
        endTime: now,
        taskId,
        sequence,
      },
    };
  }

  if (type === 'task.failed') {
    return {
      role: 'coordinator',
      category: 'error',
      content: {
        headline: 'Task failed',
        details: 'See the task record for the error',
        status: 'failed',
        startTime: now,
        endTime: now,
        taskId,
        sequence,
      },
    };
  }


  const workflowRole = mapWorkflowEventToRole(type);
  if (workflowRole) {
    const activity = mapEventToActivity(type, payload);
    const category = activityToCategory(activity);
    const label = formatEventLabel(type, payload);

    return {
      role: workflowRole,
      category,
      content: {
        headline: label,
        status: activity === 'working' ? 'running' : activity === 'completed' ? 'completed' : activity === 'failed' ? 'failed' : 'running',
        startTime: now,
        endTime: activity !== 'working' ? now : undefined,
        taskId,
        sequence,
      },
    };
  }

  return null;
}

export function mergeContent(oldC: BubbleContent, fresh: BubbleContent): BubbleContent {
  const merged: Record<string, unknown> = { ...oldC };
  for (const k of Object.keys(fresh) as (keyof BubbleContent)[]) {
    const v = fresh[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v === '') continue;
    if (k === 'id' && oldC.id) continue;


    if (k === 'details' && typeof v === 'string' && fresh._streamFragment) {
      const existing = merged.details as string | undefined;
      const fragment = fresh._streamFragment as string;

      let shouldAppend = true;
      if (existing) {
        if (existing.endsWith(fragment) ||
            fragment.startsWith(existing) ||
            existing.startsWith(fragment) ||
            existing === fragment) {
          shouldAppend = false;
        }
      }
      if (shouldAppend) {
        merged[k] = (existing ? existing + fragment : fragment).slice(0, 4000); 
      } else {

        merged[k] = fragment.startsWith(existing || '') ? fragment : (existing || fragment);
      }

      merged.headline = fragment.length > 120 ? fragment.slice(0, 117) + '…' : fragment;
      continue;
    }

    if (k === 'headline' && fresh.status && (fresh.status === 'completed' || fresh.status === 'failed')) {

      continue;
    }
    if (k === 'toolTarget' && fresh.status && (fresh.status === 'completed' || fresh.status === 'failed')) {

      continue;
    }
    if (k === 'toolName' && fresh.status && (fresh.status === 'completed' || fresh.status === 'failed')) {

      continue;
    }
    if (k === 'startTime' && fresh.status && (fresh.status === 'completed' || fresh.status === 'failed')) {

      continue;
    }

    merged[k] = v;
  }
  return merged as unknown as BubbleContent;
}

function determineFunctionalCategoryForTool(toolName: string): string | undefined {
  const lower = (toolName || '').toLowerCase();


  if (/read_file|read_file|grep|glob|search|docs?|web|browse|fetch|arxiv|source|study|^cat$|^ls$|find|read_\b/.test(lower)) {
    return 'research';
  }

  if (/pytest|^test|verify|evaluate|benchmark|ctest|check|^lint/.test(lower)) {
    return 'testing';
  }

  if (/memory|recall|vault|reflect|personality|lesson|archive|^note/.test(lower)) {
    return 'memory';
  }


  if (/review|approve|reject/.test(lower)) {
    return 'review';
  }


  if (/plan|goal|formulate|criteria/.test(lower)) {
    return 'planning';
  }

  if (/write_file|edit|patch(\b|$)|apply|git|compile|build|make|npm|cargo|revision|write_|create/.test(lower)) {
    return 'development';
  }

  return undefined;
}

function mapWorkflowEventToRole(type: string): Role | null {

  if (/^(task|autonomy|decision|maintenance)\./.test(type)) return 'coordinator';

  if (/^(goal|discovery|curiosity|study)\./.test(type)) return 'researcher';

  if (/^(formulation|investigation)\./.test(type)) return 'planner';

  if (/^implementation\.(started|environment_|revision_started|revision_completed|revision_failed)\./.test(type)) return 'builder';
  if (/^implementation\.(applied|apply_)/.test(type)) return 'builder';
  if (/^verification\.(auto_revision_queued|auto_revision_failed)/.test(type)) return 'builder';

  if (/^implementation\.review_/.test(type)) return 'reviewer';

  if (/^implementation\.(evaluated|reevaluation_)/.test(type)) return 'tester';
  if (/^verification\./.test(type)) return 'tester';

  if (/^implementation\./.test(type)) return 'builder';


  if (/^(memory|reflection|personality)\./.test(type)) return 'archivist';

  return null;
}

function mapEventToActivity(type: string, payload: Record<string, unknown> = {}): Activity {

  const candidateState = (payload.state as string) ?? (payload.disposition as string) ?? (payload.status as string);
  if (candidateState) {
    const norm = candidateState.toLowerCase();
    if (/pass|verified|success|completed|accepted|corrected|applied|ready|recorded|hydrated/.test(norm)) return 'completed';
    if (/fail|cancel|interrupt|reject|rolled_back|stopped|error|blocked/.test(norm)) return 'failed';
    if (/queue|requested|pending|enabled|selected|reopened|retry/.test(norm)) return 'queued';
  }

  const tail = type.split('.').pop() || '';
  if (/(started|running)$/.test(tail)) return 'working';
  if (/(failed|error|blocked|interrupted|recovery_required|rolled_back|stopped|evaluated)$/.test(tail)) return 'failed';
  if (/(queued|requested|created|proposed|selected|enabled|reopened|retry|pending)$/.test(tail)) return 'queued';
  if (/(completed|summary|recorded|decided|applied|compiled|ready|passed|corrected|pruned|deleted|resumed|hydrated)$/.test(tail)) return 'completed';
  return 'unknown';
}

function activityToCategory(activity: Activity): BubbleCategory {
  switch (activity) {
    case 'working': return 'execution';
    case 'queued': return 'waiting';
    case 'completed': return 'success';
    case 'failed':
    case 'blocked': return 'error';
    default: return 'execution';
  }
}

function formatEventLabel(type: string, payload: Record<string, unknown>): string {
  const labels: Record<string, string> = {
    'task.queued': 'Task queued',
    'task.started': 'Running the requested task',
    'task.completed': 'Task finished',
    'task.failed': 'Task failed',
    'goal.queued': 'Investigation queued',
    'goal.selected': 'Chose the next goal',
    'discovery.scan_completed': 'Project scan finished',
    'discovery.proposed': 'Finding proposed',
    'curiosity.investigation_requested': 'Curiosity question promoted',
    'formulation.started': 'Formulating a proposal',
    'formulation.proposed': 'Proposal drafted',
    'investigation.plan_started': 'Writing the investigation plan',
    'investigation.plan_completed': 'Plan drafted',
    'investigation.plan_approved': 'Plan approved',
    'implementation.started': 'Implementing in the isolated workspace',
    'implementation.environment_ready': 'Workspace prepared',
    'implementation.evaluated': 'Candidate evaluated',
    'implementation.failed': 'Build failed',
    'implementation.review_decided': 'Review decision recorded',
    'implementation.revision_queued': 'Revision queued',
    'implementation.revision_started': 'Revising the candidate',
    'implementation.revision_completed': 'Revision finished',
    'implementation.revision_failed': 'Revision failed',
    'implementation.applied': 'Applied to the host project',
    'implementation.apply_blocked': 'Host apply blocked',
    'verification.started': 'Verifying acceptance criteria',
    'verification.completed': 'Verification finished',
    'verification.failed': 'Verification failed',
    'verification.criteria_compiled': 'Criteria compiled',
    'memory.extraction_summary': 'Memory extracted',
    'memory.extraction_failed': 'Memory extraction failed',

    'memory.vault_changed': 'Vault note changed',
    'memory.projection_written': 'Memory note written',
    'memory.projection_status': 'Memory note updated',
    'memory.projection_external_edit': 'Vault note edited by hand',
    'memory.theme_recorded': 'Recurring theme recorded',
    'memory.verification_changed': 'Memory verification changed',
    'memory.disputed': 'Memory disputed',
    'memory.superseded': 'Memory superseded',
    'memory.evidence_classified': 'Memory evidence classified',
    'memory.relation_recorded': 'Memory linked',
    'memory.retrieval_audited': 'Retrieval audited',
    'reflection.recorded': 'Reflection recorded',
    'personality.profile_corrected': 'Profile corrected',
  };

  const base = labels[type] || type.split('.').pop()!.replace(/_/g, ' ');
  const project = typeof payload.project === 'string' && payload.project ? ` · ${payload.project}` : '';
  return base + project;
}

export class BubbleController {
  private config: BubbleConfig;
  private bubbles = new Map<Role, BubbleState[]>();
  private history: BubbleState[] = [];
  private renderer: TownRenderer | null = null;
  private host: HTMLElement | null = null;
  private overlay: HTMLElement | null = null;

  private mediaQuery: MediaQueryList | null = null;
  private mediaHandler: (() => void) | null = null;
  private animationFrame: number | null = null;
  private reducedMotion = false;
  private bubbleElements = new Map<string, HTMLElement>();
  


  private timers = new Map<string, number>();

  private hoverTimers = new Map<string, number>();
  private hoverRevealed = new Set<string>();

  private overflow = new Map<Role, { count: number; samples: string[] }>();
  


  private lastSequence = 0;

  constructor(config: Partial<BubbleConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.reducedMotion = prefersReducedMotion();
  }


  initialize(host: HTMLElement, renderer: TownRenderer): void {
    this.host = host;
    this.renderer = renderer;


    this.overlay = document.createElement('div');
    this.overlay.id = 'town-bubbles';
    this.overlay.className = 'town-bubbles';
    this.overlay.setAttribute('aria-live', 'polite');
    this.overlay.setAttribute('aria-label', 'Agent activity bubbles');
    host.appendChild(this.overlay);


    this.mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.mediaHandler = () => {
      this.reducedMotion = this.mediaQuery?.matches ?? false;
    };
    this.mediaQuery.addEventListener('change', this.mediaHandler);

    this.startPositionLoop();
  }


  processEvent(event: {
    type: string;
    payload?: Record<string, unknown>;
    task_id?: string | null;
    sequence?: number;
    timestamp?: string;
    

    historical?: boolean;
  }): void {
    try {


      if (typeof event.sequence === 'number') {
        if (event.sequence <= this.lastSequence) return;
        this.lastSequence = event.sequence;
      }

      if (event.historical) return;

      const categorized = categorizeEvent(event);
      if (!categorized) return;

      if (event.type === 'task.queued' || event.type === 'task.started') {
        this.resetPerTaskBubbles(event.task_id || null);
      }

      const { role, category, content } = categorized;
      this.addOrUpdateBubble(role, category, content, event.task_id || null);
    } catch (err) {

      console.warn('bubble: failed to process event', event?.type, err);
    }
  }

  


  private resetPerTaskBubbles(taskId: string | null) {
    if (!taskId) return;
    const drop: string[] = [];
    for (const role of this.bubbles.keys()) {
      const next: BubbleState[] = [];
      for (const b of this.bubbles.get(role) || []) {
        if (b.content.taskId === taskId && b.category === 'thought') {
          drop.push(b.id);
        } else {
          next.push(b);
        }
      }
      this.bubbles.set(role, next);
    }
    for (const id of drop) {
      const el = this.bubbleElements.get(id);
      if (el) {
        el.classList.add('exiting');
        window.setTimeout(() => this.removeBubbleElement(id), this.config.fadeDuration);
      }
      this.timers.delete(id);
      this.hoverTimers.delete(id);
      this.hoverRevealed.delete(id);
    }
  }

  


  private addOrUpdateBubble(role: Role, category: BubbleCategory, content: BubbleContent, taskId: string | null) {
    const roleBubbles = this.bubbles.get(role) || [];

    let existingIndex = -1;
    if (content.id) {
      existingIndex = roleBubbles.findIndex(b => b.content.id === content.id);
    }
    if (existingIndex === -1 && category === 'thought' && taskId) {
      existingIndex = roleBubbles.findIndex(b => b.category === 'thought' && b.content.taskId === taskId);
    }

    let bubble: BubbleState;
    if (existingIndex >= 0) {
      bubble = roleBubbles[existingIndex];
      bubble.content = mergeContent(bubble.content, content);
      bubble.animationState = 'visible';
    } else {
      bubble = {
        id: `${role}-${category}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role,
        category,
        content,
        createdAt: Date.now(),
        visible: true,
        expanded: false,
        animationState: 'entering',
      };
      roleBubbles.unshift(bubble);

      while (roleBubbles.length > this.config.maxPerResident) {
        const removed = roleBubbles.pop();
        if (removed) {
          const rec = this.overflow.get(role) || { count: 0, samples: [] };
          rec.count += 1;
          const sample = removed.content.headline || removed.category;
          rec.samples.unshift((removed.category === 'error' ? '✗ ' : '') + sample);
          if (rec.samples.length > 5) rec.samples.length = 5;
          this.overflow.set(role, rec);
          this.timers.delete(removed.id);
          const el = this.bubbleElements.get(removed.id);
          if (el) {
            el.classList.add('exiting');
            window.setTimeout(() => this.removeBubbleElement(removed.id), this.config.fadeDuration);
          }
        }
      }
    }

    this.bubbles.set(role, roleBubbles);
    this.addToHistory(bubble);
    if (!this.overlay) return;
    this.renderBubble(bubble);
  }


  private addToHistory(bubble: BubbleState): void {
    this.history.unshift({ ...bubble });
    if (this.history.length > this.config.maxHistory) {
      this.history.pop();
    }
  }


  private renderBubble(bubble: BubbleState): void {
    if (!this.overlay) return;

    let element = this.bubbleElements.get(bubble.id);
    const isNew = !element;

    if (isNew) {
      element = this.createBubbleElement(bubble);
      this.bubbleElements.set(bubble.id, element);
      this.overlay.appendChild(element);
    } else if (element) {
      this.updateBubbleElement(element, bubble);
    }


    if (element) {
      this.positionBubble(element, bubble.role);


      if (isNew && !this.reducedMotion) {
        element.classList.add('entering');
        window.setTimeout(() => element.classList.remove('entering'), this.config.fadeDuration);
      }

      this.scheduleDismissal(bubble);
    }
  }


  private createBubbleElement(bubble: BubbleState): HTMLElement {
    const element = document.createElement('div');
    element.className = `town-bubble town-bubble--${bubble.category} town-bubble--${bubble.role}`;
    element.dataset.bubbleId = bubble.id;
    element.dataset.role = bubble.role;
    element.dataset.category = bubble.category;

    const roleInfo = ROSTER[bubble.role];
    const accentColor = roleInfo.accent;


    element.style.setProperty('--bubble-accent', accentColor);

    const icon = this.getCategoryIcon(bubble.category);
    const roleLabel = roleInfo.name;
    const roleTitle = roleInfo.title;

    const parts: string[] = [];
    parts.push('<div class="town-bubble__pointer"></div>');
    parts.push('<div class="town-bubble__header">');
    parts.push(`<span class="town-bubble__icon" aria-hidden="true">${icon}</span>`);
    parts.push(`<span class="town-bubble__role" title="${this.escapeHtml(roleTitle)}">${this.escapeHtml(roleLabel)}</span>`);
    parts.push(`<span class="town-bubble__category">${this.getCategoryLabel(bubble.category)}</span>`);

    parts.push('<span class="town-bubble__functional" hidden></span>');
    parts.push('</div>');
    parts.push('<div class="town-bubble__content">');
    parts.push(`<span class="town-bubble__headline"></span>`);
    if (bubble.content.details) {
      parts.push('<span class="town-bubble__details" hidden></span>');
    }
    if (bubble.content.toolName) {
      parts.push(`<span class="town-bubble__tool"></span>`);
    }
    if (bubble.content.toolTarget) {
      parts.push('<span class="town-bubble__target"></span>');
    }
    parts.push('</div>');


    parts.push('<span class="town-bubble__overflow" hidden></span>');
    if (bubble.content.startTime) {


      parts.push('<span class="town-bubble__times" hidden></span>');
    }
    if (bubble.content.status) {
      parts.push(`<div class="town-bubble__status town-bubble__status--${bubble.content.status}" aria-label="Status: ${bubble.content.status}"></div>`);
    }
    parts.push('<span class="town-bubble__expand" aria-hidden="true">more ▾</span>');


    parts.push('<button type="button" class="town-bubble__nav" hidden>Open in Results →</button>');

    element.innerHTML = parts.join('');

    this.updateBubbleElement(element, bubble);

    const navButton = element.querySelector('.town-bubble__nav') as HTMLButtonElement | null;
    navButton?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (bubble.content.taskId) this.navigateToTask(bubble.content.taskId);
    });

    element.addEventListener('click', () => {
      this.toggleExpand(bubble.id);
      if (bubble.content.taskId) navButton?.removeAttribute('hidden');

      window.dispatchEvent(new CustomEvent('hermes:bubble-select', {
        detail: { id: bubble.id, role: bubble.role, category: bubble.category, createdAt: bubble.createdAt, content: { ...bubble.content } },
      }));
    });
    element.addEventListener('mouseenter', () => this.onHover(bubble.id, true));
    element.addEventListener('mouseleave', () => this.onHover(bubble.id, false));

    return element;
  }


  private updateBubbleElement(element: HTMLElement, bubble: BubbleState): void {
    element.className = `town-bubble town-bubble--${bubble.category} town-bubble--${bubble.role}`;
    element.dataset.category = bubble.category;

    const functional = element.querySelector('.town-bubble__functional') as HTMLElement | null;
    if (functional) {
      if (bubble.content.functionalCategory) {
        functional.textContent = bubble.content.functionalCategory;
        functional.hidden = false;
      } else {
        functional.hidden = true;
        functional.textContent = '';
      }
    }

    const headline = element.querySelector('.town-bubble__headline');
    if (headline) headline.textContent = bubble.content.headline;

    const details = element.querySelector('.town-bubble__details') as HTMLElement | null;
    if (details) {
      if (bubble.content.details) {
        details.textContent = bubble.content.details;
        details.hidden = !this.detailOpen(bubble);
      } else {
        details.remove();
      }
    }

    const tool = element.querySelector('.town-bubble__tool');
    if (tool) {
      if (bubble.content.toolName) {
        tool.textContent = `Tool: ${bubble.content.toolName}`;
      } else {
        tool.remove();
      }
    }

    const target = element.querySelector('.town-bubble__target');
    if (target) {
      if (bubble.content.toolTarget) {
        target.textContent = bubble.content.toolTarget;
      } else {
        target.remove();
      }
    }

    const status = element.querySelector('.town-bubble__status');
    if (status && bubble.content.status) {
      status.className = `town-bubble__status town-bubble__status--${bubble.content.status}`;
      status.setAttribute('aria-label', `Status: ${bubble.content.status}`);
    } else if (status && !bubble.content.status) {
      status.remove();
    }

    const times = element.querySelector('.town-bubble__times') as HTMLElement | null;
    if (times) {
      const start = bubble.content.startTime;
      const end = bubble.content.endTime;
      if (start && end) {
        const fmt = (t: number) => new Date(t).toLocaleTimeString();
        times.textContent = `Started ${fmt(start)} · Finished ${fmt(end)}`;
      } else if (start) {
        times.textContent = `Started ${new Date(start).toLocaleTimeString()}`;
      }
      times.hidden = !this.detailOpen(bubble);
    }

    const queued = element.querySelector('.town-bubble__overflow') as HTMLElement | null;
    if (queued) {
      const rec = this.overflow.get(bubble.role);
      if (rec && rec.count > 0) {
        queued.textContent = `+${rec.count} more queued event${rec.count === 1 ? '' : 's'}`;
        queued.hidden = false;
        if (bubble.expanded) {
          const list = document.createElement('div');
          list.className = 'town-bubble__overflow-list';
          for (const s of rec.samples) {
            const line = document.createElement('div');
            line.className = 'town-bubble__overflow-item';
            line.textContent = s;
            list.appendChild(line);
          }
          queued.appendChild(list);
        }
      } else {
        queued.hidden = true;
        queued.textContent = '';
      }
    }

    element.style.setProperty('--bubble-accent', ROSTER[bubble.role].accent);
  }

  


  private setBubbleHidden(element: HTMLElement, hidden: boolean): void {
    element.style.opacity = hidden ? '0' : '';
  }


  private positionBubble(element: HTMLElement, role: Role): void {
    if (!this.renderer || !this.host) return;

    const positions = this.renderer.positions();
    const residentPos = positions.find(p => p.role === role);
    if (!residentPos) {

      this.setBubbleHidden(element, true);
      return;
    }
    this.setBubbleHidden(element, false);

    const canvas = this.host.querySelector('canvas');
    const overlay = this.overlay;
    if (!canvas || !overlay) return;
    const canvasRect = canvas.getBoundingClientRect();
    const overlayRect = overlay.getBoundingClientRect();


    const scaleX = canvasRect.width / 800;
    const scaleY = canvasRect.height / 425;

    const anchorX = residentPos.headX ?? residentPos.x;
    const anchorY = residentPos.headY ?? (residentPos.y - 58);
    let x = anchorX * scaleX + canvasRect.left - overlayRect.left;
    let y = (anchorY - 8) * scaleY + canvasRect.top - overlayRect.top;

    const margin = 8;
    const halfW = (element.offsetWidth || 220) / 2;
    if (canvasRect.width < halfW * 2 + margin * 2) {
      element.style.maxWidth = `${Math.max(120, canvasRect.width - margin * 2)}px`;
      x = canvasRect.width / 2;
    } else {
      element.style.maxWidth = '';
      x = Math.max(halfW + margin, Math.min(canvasRect.width - halfW - margin, x));
    }

    y = clampAnchorTop(y, element.offsetHeight || 110, canvasRect.height, margin);

    element.style.left = `${Math.round(x)}px`;
    element.style.top = `${Math.round(y)}px`;
    element.style.transform = 'translateX(-50%) translateY(-100%)';
  }


  private updateAllPositions(): void {
    if (!this.overlay || !this.renderer) return;


    if (document.hidden) return;

    for (const [id, element] of this.bubbleElements) {
      const bubble = this.findBubbleById(id);
      if (bubble && bubble.visible && bubble.animationState !== 'exiting') {
        this.positionBubble(element, bubble.role);
      }
    }
    this.resolveOverlaps();
  }

  

  private resolveOverlaps(): void {
    const overlay = this.overlay;
    if (!overlay || this.bubbleElements.size < 2) return;
    const rects: Array<{
      id: string; left: number; top: number; width: number; height: number; createdAt: number;
    }> = [];
    for (const [id, element] of this.bubbleElements) {
      const bubble = this.findBubbleById(id);
      if (!bubble || !bubble.visible || bubble.animationState === 'exiting') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      rects.push({ id, left: rect.left, top: rect.top, width: rect.width, height: rect.height, createdAt: bubble.createdAt });
    }
    if (rects.length < 2) return;
    rects.sort((a, b) => a.createdAt - b.createdAt);

    const margin = 8;
    const oRect = overlay.getBoundingClientRect();
    const bounds = { top: oRect.top + margin, bottom: oRect.bottom - margin };
    const plan = planOverlapAdjustments(rects, margin, bounds);
    for (const { id, deltaTop } of plan) {
      const element = this.bubbleElements.get(id);
      if (!element) continue;
      const current = parseFloat(element.style.top);
      if (Number.isNaN(current)) continue;


      const top = clampAnchorTop(current + deltaTop, element.offsetHeight, oRect.height, margin);
      element.style.top = `${Math.round(top)}px`;
    }
  }


  private findBubbleById(id: string): BubbleState | undefined {
    for (const bubbles of this.bubbles.values()) {
      const found = bubbles.find(b => b.id === id);
      if (found) return found;
    }
    return undefined;
  }


  private startPositionLoop(): void {
    const tick = () => {
      this.updateAllPositions();
      this.animationFrame = requestAnimationFrame(tick);
    };
    this.animationFrame = requestAnimationFrame(tick);
  }


  stopPositionLoop(): void {
    if (this.animationFrame) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
    }
  }


  private scheduleDismissal(bubble: BubbleState): void {
    const existing = this.timers.get(bubble.id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const duration = bubble.content.status === 'completed' || bubble.content.status === 'failed'
      ? this.config.terminalDuration
      : this.config.defaultDuration;

    const handle = window.setTimeout(() => {
      this.timers.delete(bubble.id);
      this.dismissBubble(bubble.id);
    }, duration);
    this.timers.set(bubble.id, handle);
  }


  dismissBubble(id: string): void {
    const bubble = this.findBubbleById(id);
    if (!bubble) return;
    const element = this.bubbleElements.get(id);


    const timer = this.timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.timers.delete(id);
    }
    const hover = this.hoverTimers.get(id);
    if (hover !== undefined) {
      sooner(hover);
      this.hoverTimers.delete(id);
    }
    this.hoverRevealed.delete(id);

    bubble.animationState = 'exiting';
    bubble.visible = false;

    if (element) {
      if (!this.reducedMotion) {
        element.classList.add('exiting');
        window.setTimeout(() => this.removeBubbleElement(id), this.config.fadeDuration);
      } else {
        this.removeBubbleElement(id);
      }
    }


    const roleBubbles = this.bubbles.get(bubble.role);
    if (roleBubbles) {
      const index = roleBubbles.findIndex(b => b.id === id);
      if (index >= 0) roleBubbles.splice(index, 1);


      if (roleBubbles.length === 0) this.overflow.delete(bubble.role);
    }
  }


  private removeBubbleElement(id: string): void {
    const element = this.bubbleElements.get(id);
    if (element) {
      element.remove();
      this.bubbleElements.delete(id);
    }
  }

  

  private toggleExpand(id: string): void {
    const bubble = this.findBubbleById(id);
    if (!bubble) return;

    bubble.expanded = !bubble.expanded;
    this.syncExpansion(id);
    const expand = this.bubbleElements.get(id)?.querySelector('.town-bubble__expand');
    if (expand) expand.textContent = bubble.expanded ? 'less ▴' : 'more ▾';
  }


  private detailOpen(bubble: BubbleState): boolean {
    return bubble.expanded || this.hoverRevealed.has(bubble.id);
  }

  

  private syncExpansion(id: string): void {
    const bubble = this.findBubbleById(id);
    if (!bubble) return;
    const open = this.detailOpen(bubble);
    const element = this.bubbleElements.get(id);
    if (!element) return;
    element.classList.toggle('expanded', open);
    const details = element.querySelector('.town-bubble__details') as HTMLElement | null;
    if (details) details.hidden = !open;
    const times = element.querySelector('.town-bubble__times') as HTMLElement | null;
    if (times) times.hidden = !open;
  }


  private navigateToTask(taskId: string): void {
    if (!taskId) return;
    window.dispatchEvent(new CustomEvent('hermes:open-task', { detail: { id: taskId } }));
  }

  

  private onHover(id: string, entering: boolean): void {
    const element = this.bubbleElements.get(id);
    if (element) element.classList.toggle('hovered', entering);
    const pending = this.hoverTimers.get(id);
    if (pending !== undefined) {
      sooner(pending);
      this.hoverTimers.delete(id);
    }
    if (!entering) {
      this.hoverRevealed.delete(id);
      this.syncExpansion(id);
      return;
    }
    this.hoverTimers.set(id, later(() => {
      this.hoverTimers.delete(id);
      this.hoverRevealed.add(id);
      this.syncExpansion(id);
    }, HOVER_REVEAL_DELAY));
  }


  private getCategoryIcon(category: BubbleCategory): string {
    switch (category) {
      case 'thought': return '💭';
      case 'tool': return '⚙';
      case 'execution': return '⚡';
      case 'success': return '✓';
      case 'error': return '✗';
      case 'waiting': return '⏳';
    }
  }


  private getCategoryLabel(category: BubbleCategory): string {
    return CATEGORY_LABELS[category];
  }

  

  private escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]!));
  }


  getBubbles(): BubbleState[] {
    const all: BubbleState[] = [];
    for (const bubbles of this.bubbles.values()) {
      all.push(...bubbles);
    }
    return all;
  }


  getHistory(): BubbleState[] {
    return [...this.history];
  }

  

  renderHistoryInto(host: HTMLElement, limit = 20): void {
    host.replaceChildren();
    const rows = formatHistoryRows(this.history, limit);
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'town-bubble-history__empty';
      empty.textContent = 'No bubble activity recorded yet this session.';
      host.append(empty);
      return;
    }
    for (const row of rows) {
      const item = document.createElement('div');
      item.className = 'town-bubble-history__row';
      const time = document.createElement('span');
      time.className = 'town-bubble-history__time';
      time.textContent = row.time;
      const role = document.createElement('strong');
      role.textContent = `${row.roleName} · ${row.categoryLabel}`;
      role.title = row.roleTitle;
      const detail = document.createElement('span');
      detail.className = 'town-bubble-history__detail';
      detail.textContent = [row.tool, row.headline, row.status].filter(Boolean).join(' — ');
      item.append(time, role, detail);
      if (row.taskId) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'town-bubble-history__open';
        open.textContent = `task ${row.taskId.slice(0, 8)}`;
        open.addEventListener('click', () => this.navigateToTask(row.taskId!));
        item.append(open);
      }
      host.append(item);
    }
  }


  destroy(): void {
    this.stopPositionLoop();
    if (this.mediaQuery && this.mediaHandler) {
      this.mediaQuery.removeEventListener('change', this.mediaHandler);
    }
    this.mediaQuery = null;
    this.mediaHandler = null;
    this.bubbleElements.forEach((_, id) => this.removeBubbleElement(id));
    this.bubbles.clear();
    this.history.length = 0;
    for (const handle of this.timers.values()) window.clearTimeout(handle);
    this.timers.clear();
    for (const handle of this.hoverTimers.values()) sooner(handle);
    this.hoverTimers.clear();
    this.hoverRevealed.clear();
    this.overlay?.remove();
    this.overlay = null;
    this.host = null;
    this.renderer = null;
  }
}

export const CATEGORY_LABELS: Record<BubbleCategory, string> = {
  thought: 'Thought',
  tool: 'Tool',
  execution: 'Executing',
  success: 'Success',
  error: 'Error',
  waiting: 'Waiting',
};

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function later(fn: () => void, ms: number): number {
  const host = typeof window !== 'undefined' ? window : globalThis;
  return host.setTimeout(fn, ms) as unknown as number;
}
function sooner(handle: number): void {
  const host = typeof window !== 'undefined' ? window : globalThis;
  host.clearTimeout(handle);
}

export interface HistoryRowDescriptor {
  time: string;
  roleName: string;
  roleTitle: string;
  categoryLabel: string;
  tool?: string;
  headline: string;
  status?: string;
  taskId?: string;
}


export function formatHistoryRows(history: BubbleState[], limit = 20): HistoryRowDescriptor[] {
  return history.slice(0, Math.max(1, limit)).map(b => ({
    time: new Date(b.createdAt).toLocaleTimeString(),
    roleName: ROSTER[b.role].name,
    roleTitle: ROSTER[b.role].title,
    categoryLabel: CATEGORY_LABELS[b.category],
    tool: b.content.toolName,
    headline: b.content.headline,
    status: b.content.status,
    taskId: b.content.taskId,
  }));
}

export function planOverlapAdjustments(
  items: Array<{ id: string; left: number; top: number; width: number; height: number }>,
  margin = 8,
  bounds?: { top: number; bottom: number },
): Array<{ id: string; deltaTop: number }> {
  const adjusted = new Map<string, number>();
  const placed: Array<{ id: string; left: number; top: number; width: number; height: number }> = [];
  for (const item of items) {
    let top = item.top + (adjusted.get(item.id) ?? 0);
    for (const p of placed) {
      const pTop = p.top + (adjusted.get(p.id) ?? 0);
      const horizontalOverlap =
        item.left < p.left + p.width + margin &&
        p.left < item.left + item.width + margin;
      const verticalOverlap =
        top < pTop + p.height + margin &&
        pTop < top + item.height + margin;
      if (horizontalOverlap && verticalOverlap) {


        const above = pTop - item.height - margin;
        if (bounds && above < bounds.top) {
          top = Math.min(pTop + p.height + margin, bounds.bottom - item.height);
        } else {
          top = above;
        }
      }
    }
    if (bounds) top = Math.max(bounds.top, Math.min(bounds.bottom - item.height, top));
    adjusted.set(item.id, top - item.top);
    placed.push(item);
  }
  return [...adjusted.entries()]
    .filter(([, delta]) => delta !== 0)
    .map(([id, deltaTop]) => ({ id, deltaTop }));
}

export function clampAnchorTop(top: number, bodyHeight: number, height: number, margin = 8): number {
  return Math.max(bodyHeight + margin, Math.min(height - margin, top));
}