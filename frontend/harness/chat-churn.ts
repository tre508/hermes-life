// Dev-only measurement harness: drives the REAL hermes-chat.ts with a mocked API and a
// replayed run, and counts DOM mutations per element. No login, no backend, not in the build.
import '../src/hermes-chat';

const RUN_MS = 10000;
const EVENTS_PER_SEC = 10;
const TASK = 't1';
const CONV = 'c1';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : (input as Request).url;
  const path = new URL(url, location.origin).pathname;
  if (path === '/api/tasks' && init?.method === 'POST') return json({ id: TASK, conversation_id: CONV, state: 'queued', prompt: 'harness' });
  if (path === `/api/tasks/${TASK}`) return json({ id: TASK, state: 'running', prompt: 'harness', conversation_id: CONV, result: null });
  if (path === `/api/conversations/${CONV}`) return json({ turns: [{ role: 'user', content: 'harness', task_id: TASK }] });
  if (path === '/api/conversations') return json({ conversations: [{ id: CONV, title: 'harness' }] });
  if (path === '/api/chat/models') return json({ models: [{ provider: 'p', model: 'm', label: 'M' }], default: { provider: 'p', model: 'm' } });
  if (path === '/api/chat/balance') return json({ available: false });
  if (path.startsWith('/api/chat/trace/')) return json({ steps: traceSteps });
  return json({});
};

const traceSteps: Array<Record<string, unknown>> = []; // grows during the run, like the real transcript
const counts: Record<string, number> = {};
const key = (node: Node): string => {
  const e = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const withId = e?.closest('[id]');
  if (withId) return '#' + withId.id;
  const cls = e?.getAttribute('class') ?? '';
  return (e?.tagName ?? '?') + (cls ? '.' + cls.split(' ')[0] : '');
};

function report(out: unknown): void {
  const pre = document.getElementById('result') ?? document.body.appendChild(Object.assign(document.createElement('pre'), { id: 'result' }));
  pre.textContent = JSON.stringify(out, null, 2);
}

async function run(): Promise<void> {
  // Let the chat mount and load its model list before the run starts.
  await new Promise(r => setTimeout(r, 800));
  const box = document.getElementById('hc-input') as HTMLTextAreaElement | null;
  const form = document.getElementById('hc-form') as HTMLFormElement | null;
  if (!box || !form) { report({ error: 'chat not mounted', hasBox: !!box, hasForm: !!form }); return; }

  const observer = new MutationObserver(records => {
    for (const r of records) { const k = key(r.target); counts[k] = (counts[k] ?? 0) + 1; }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });

  box.value = 'harness run';
  form.dispatchEvent(new Event('submit', { cancelable: true }));

  // Replay a run: usage telemetry and streamed text, as the CLI emits them.
  let seq = 0;
  const started = Date.now();
  const interval = setInterval(() => {
    seq += 1;
    const tokens = 1000 + seq * 37;
    const type = seq % 3 === 0 ? 'hermes.text' : 'hermes.session_usage';
    const payload = type === 'hermes.text'
      ? { text: 'streamed token ' + seq + ' ' }
      : { context_anchor_tokens: tokens, context_window: 200000, input_tokens: tokens, output_tokens: seq * 4, estimated_cost_usd: 0.001 * seq };
    if (type === 'hermes.text') traceSteps.push({ kind: 'text', text: 'streamed token ' + seq + ' ' });
    if (seq % 6 === 0) traceSteps.push({ kind: 'tool', label: 'read_file', args: { path: 'x' + seq }, result: 'ok', ms: 12 });
    window.dispatchEvent(new CustomEvent('hermes:event', {
      detail: { task_id: TASK, sequence: seq, type, payload, timestamp: new Date().toISOString() },
    }));
    if (Date.now() - started >= RUN_MS) {
      clearInterval(interval);
      setTimeout(() => {
        observer.disconnect();
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([where, changes]) => ({ where, changes, perSec: +(changes / (RUN_MS / 1000)).toFixed(1) }));
        report({ runMs: RUN_MS, eventsSent: seq, totalMutations: total, mutationsPerSec: +(total / (RUN_MS / 1000)).toFixed(1), top });
      }, 300);
    }
  }, 1000 / EVENTS_PER_SEC);
}

void run();
