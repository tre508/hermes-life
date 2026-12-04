// Helpers to filter and group thread lists by search query and day buckets.


export interface ThreadLike {
    id: string;
    title?: string | null;
    updated_at: string;
}

export function dayBucket(iso: string, now: Date = new Date()): string {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return 'Earlier';
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const back = Math.round((midnight.getTime() - day.getTime()) / 86400000);
    if (back <= 0) return 'Today';
    if (back === 1) return 'Yesterday';
    if (back < 7) return 'This week';
    return day.toLocaleDateString(undefined, day.getFullYear() === now.getFullYear()
        ? { month: 'short', day: 'numeric' }
        : { month: 'short', day: 'numeric', year: 'numeric' });
}


export function filterThreads<T extends ThreadLike>(list: T[], query: string): T[] {
    const q = query.trim().toLowerCase();
    if (!q) return list.slice();
    return list.filter(t => (t.title || '').toLowerCase().includes(q));
}

export function groupThreads<T extends ThreadLike>(
    list: T[], query = '', now: Date = new Date(),
): { bucket: string; threads: T[] }[] {
    const out: { bucket: string; threads: T[] }[] = [];
    for (const t of filterThreads(list, query)) {
        const bucket = dayBucket(t.updated_at, now);
        const last = out[out.length - 1];
        if (last && last.bucket === bucket) last.threads.push(t);
        else out.push({ bucket, threads: [t] });
    }
    return out;
}
