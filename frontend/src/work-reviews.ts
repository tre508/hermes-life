/**
 * Work → Reviews (redesign §10) — the dedicated decision workspace.
 *
 * No longer a redirect to Builds: this page classifies implementation runs by
 * their authoritative review state (Awaiting decision / Accepted / Rejected /
 * Revision requested) and opens the candidate-review engine IN PLACE. The
 * engine itself — openReview/renderReview, the revision mutation, apply-to-host
 * — remains single-owned by phase415-review.ts; this module only fetches the
 * queue, shapes it and asks that engine to host its section in
 * #reviews-detail. Read-only on its own: it fetches, it does not mutate.
 */
import { recordRow, tabStrip, emptyState, sectionHeading, type TabDef } from './work-records.ts';
import { openReviewInReviews } from './phase415-review.ts';

const $ = (id: string): HTMLElement | null => document.getElementById(id);
const s = (x: unknown): string => (typeof x === 'string' ? x : x == null ? '' : String(x));

export interface Run { id?: unknown; project?: unknown; state?: unknown; created_at?: unknown; updated_at?: unknown }

const REVIEWABLE = new Set(['candidate_passed', 'candidate_failed', 'evaluation_error']);

/** Pure: newest-first runs that need a review decision. */
export function selectReviewable(runs: Run[]): Run[] {
    return runs
        .filter(r => REVIEWABLE.has(s(r.state)))
        .sort((a, b) => s(b.created_at).localeCompare(s(a.created_at)));
}

async function read<T>(path: string): Promise<T | null> {
    try { const r = await fetch('/api' + path); return r.ok ? await r.json() as T : null; }
    catch { return null; }
}

interface QueueEntry {
    run: Run;
    /** Authoritative review-state decision, or null while none is recorded. */
    decision: Record<string, unknown> | null;
}

/** Which tab a run belongs to, derived ONLY from the backend decision record. */
function decisionGroup(entry: QueueEntry): 'awaiting' | 'accepted' | 'rejected' | 'revision' {
    const d = entry.decision ? s(entry.decision.decision) : '';
    if (d === 'accepted') return 'accepted';
    if (d === 'rejected') return 'rejected';
    if (d === 'revision_requested') return 'revision';
    return 'awaiting';
}

/** Row/queue label: the decision when recorded, else the run's review state. */
function queueLabel(entry: QueueEntry): string {
    const d = entry.decision ? s(entry.decision.decision) : '';
    if (d === 'accepted') return s(entry.run.state) === 'applied' ? 'Applied to host' : 'Accepted';
    if (d === 'rejected') return 'Rejected';
    if (d === 'revision_requested') return 'Revision requested';
    if (s(entry.run.state) === 'candidate_passed') return 'Awaiting decision';
    if (s(entry.run.state) === 'candidate_failed') return 'Candidate failed';
    return 'Evaluator error';
}

let queue: QueueEntry[] = [];
let tab = 'awaiting';
let error = '';

async function load(): Promise<void> {
    const runs = await read<Run[]>('/implementations') || [];
    const entries = await Promise.all(runs.map(async (run): Promise<QueueEntry> => {
        const decision = await read<Record<string, unknown>>(`/implementations/${encodeURIComponent(s(run.id))}/review-state`);
        return { run, decision: decision && s(decision.decision) ? decision : null };
    }));
    // Awaiting = live candidate states (passed/failed/evaluator error). A run
    // with a recorded decision stays on the queue EVEN when its state has since
    // left the reviewable set (applied) — otherwise Accepted/Rejected/Revision
    // tabs silently drop their own records after Apply (§10 queueLabel already
    // reports applied runs as "Applied to host"). Undecided non-candidate states
    // (preparing/implementing/…) never enter the queue.
    queue = entries.filter(e => REVIEWABLE.has(s(e.run.state)) || Boolean(e.decision));
}

function render(): void {
    const list = $('reviews-list');
    const status = $('reviews-status');
    if (!list) return;
    list.replaceChildren();
    if (status) {
        status.textContent = error
            ? `Could not load the review queue: ${error.replace(/^Error:\s*/, '')} — showing the previous data.`
            : `${queue.filter(e => decisionGroup(e) === 'awaiting').length} run(s) awaiting a review decision.`;
    }
    // Detail host for the shared review engine (created once, kept across renders).
    let detail = $('reviews-detail');
    if (!detail) {
        detail = document.createElement('div');
        detail.id = 'reviews-detail';
        list.insertAdjacentElement('afterend', detail);
    }
    const tabs: TabDef[] = [
        { id: 'awaiting', label: 'Awaiting decision' },
        { id: 'accepted', label: 'Accepted' },
        { id: 'rejected', label: 'Rejected' },
        { id: 'revision', label: 'Revision requested' },
        { id: 'all', label: 'All', count: queue.length },
    ];
    for (const t of tabs) { if (t.count === undefined) t.count = queue.filter(e => decisionGroup(e) === (t.id as 'awaiting' | 'accepted' | 'rejected' | 'revision')).length; }
    const strip = tabStrip(tabs, tab, id => { tab = id; render(); });
    const toolbar = sectionHeading('Candidates', strip);
    list.append(toolbar);
    const visible = queue.filter(e => tab === 'all' || decisionGroup(e) === tab);
    if (!visible.length) {
        list.append(emptyState(
            tab === 'awaiting' ? 'No candidates are awaiting a decision.' : 'No candidates in this view.',
            'Runs appear here once their isolated evaluation finishes and a decision is still open.',
        ));
        return;
    }
    for (const entry of visible) {
        const id = s(entry.run.id);
        list.append(recordRow({
            title: s(entry.run.project) || 'Implementation run',
            meta: `Candidate #${id.slice(0, 8)} · started ${s(entry.run.created_at) || '—'}`,
            state: queueLabel(entry),
            onSelect: () => openReviewInReviews(entry.run as unknown as Record<string, unknown>),
        }));
    }
}

export async function loadReviews(): Promise<void> {
    await load();
    render();
}

let wired = false;
export function initReviews(): void {
    if (wired) return;
    wired = true;
    $('reviews-refresh')?.addEventListener('click', () => { void loadReviews(); });
    void loadReviews();
    window.addEventListener('hermes:event', () => { void loadReviews(); });
}

initReviews();
