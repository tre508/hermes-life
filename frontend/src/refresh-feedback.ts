// Reusable refresh feedback helper: tracks fetch phases and updates buttons and status text with content digests.


export type RefreshPhase = 'idle' | 'loading' | 'ok' | 'unchanged' | 'error';

export interface RefreshOptions {

  load: () => Promise<unknown>;

  apply: (data: unknown) => void;

  onChange: () => void;

  count?: (data: unknown) => number;

  noun?: string;
}

export function digest(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}:${hash.toString(36)}`;
}

export function makeRefresh(options: RefreshOptions) {
  const noun = options.noun || 'records';
  let phase: RefreshPhase = 'idle';
  let error = '';
  let loadedAt = '';
  let checkedAt = '';
  let count = 0;
  let last = '';
  return {
    get phase() { return phase; },
    get error() { return error; },

    get loadedAt() { return loadedAt; },

    get checkedAt() { return checkedAt; },
    get count() { return count; },

    label() { return phase === 'loading' ? 'Refreshing…' : 'Refresh'; },

    statusText() {
      if (phase === 'error') return `Refresh failed: ${error.replace(/^Error:\s*/, '')} — showing the previous data.`;
      if (phase === 'loading') return `Refreshing…`;
      if (phase === 'unchanged') return `Up to date — no changes · ${count} ${noun}`;
      if (phase === 'ok') return `Updated just now — ${count} ${noun} loaded`;
      return '';
    },
    async run() {
      phase = 'loading';
      error = '';
      options.onChange();
      try {
        const data = await options.load();
        const key = digest(data);
        checkedAt = new Date().toISOString();
        if (options.count) count = options.count(data);
        if (key !== last) {
          last = key;
          options.apply(data);
          loadedAt = new Date().toISOString();
          phase = 'ok';
        } else {
          phase = 'unchanged';
        }
      } catch (e) {

        phase = 'error';
        error = String(e);
      }
      options.onChange();
    },
  };
}
