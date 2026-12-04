// Conversation composer: mounts the text area, persists drafts per conversation and submits with in-flight locking. Also exports draft read/write helpers.


const DRAFT_KEY_PREFIX = 'hermes.conv.draft.';
const DRAFT_KEY_NIL = 'hermes.conv.draft.__new';
const SUBMITTED_KEY = 'hermes.conv.draft.submitted.';
const MAX_LEN = 8000;

export interface ComposerOptions {
  

  textarea: HTMLTextAreaElement;
  submitButton: HTMLButtonElement;

  submitLabel?: string;

  counter?: HTMLElement;

  feedback?: HTMLElement;
  

  getConversationId(): string | null;
  

  submit(prompt: string): Promise<{ task_id: string; conversation_id?: string | null }>;
  

  onChange?(value: string, opts: { draftRestored: boolean }): void;
}

const PENDING = new Map<string, Promise<unknown>>();

function draftKey(conv: string | null): string {
  return conv ? `${DRAFT_KEY_PREFIX}${conv}` : DRAFT_KEY_NIL;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function lockText(text: string): { value: string; atMax: boolean } {
  if (text.length > MAX_LEN) text = text.slice(0, MAX_LEN);
  return { value: text, atMax: text.length >= MAX_LEN };
}

export function mountComposer(opts: ComposerOptions) {
  const ta = opts.textarea;
  const btn = opts.submitButton;
  const counter = opts.counter || null;
  const fb = opts.feedback || null;
  const DEFAULT_LABEL = opts.submitLabel || 'Send to Hermes';

  let draftRestored = false;
  let lastConv = opts.getConversationId();

  const restoreDraft = () => {
    const conv = opts.getConversationId();
    const key = draftKey(conv);
    const stored = asString(localStorage.getItem(key));
    if (stored && stored !== ta.value) {
      ta.value = stored;
      draftRestored = true;
    } else {
      draftRestored = false;
    }
    if (conv && conv !== lastConv) {

      localStorage.removeItem(SUBMITTED_KEY + lastConv);
      lastConv = conv;
    }
    paint();
    opts.onChange?.(ta.value, { draftRestored });
  };

  const persistDraft = () => {
    const conv = opts.getConversationId();
    const key = draftKey(conv);
    if (ta.value) localStorage.setItem(key, ta.value);
    else localStorage.removeItem(key);
  };

  const paint = () => {
    const cur = ta.value;
    counter && (counter.textContent = cur.length >= MAX_LEN ? `${cur.length} / ${MAX_LEN}` : `${cur.length}`);
    btn.disabled = cur.trim().length === 0;
    const connLabel = (() => {
      const cid = opts.getConversationId();
      if (!cid) return 'New conversation';
      const rid = cid.slice(0, 8);
      return `Continuing ${rid}`;
    })();
    btn.textContent = connLabel === 'New conversation' ? 'Send to Hermes' : 'Reply in conversation';
    btn.title = connLabel;
  };

  const showFeedback = (msg: string, kind: 'error' | 'ok') => {
    if (!fb) return;
    fb.textContent = msg;
    fb.dataset.kind = kind;
  };

  ta.addEventListener('input', () => {
    const locked = lockText(ta.value);
    if (locked.value !== ta.value) ta.value = locked.value;
    persistDraft();
    paint();
    opts.onChange?.(ta.value, { draftRestored: false });
  });

  btn.addEventListener('click', async () => {
    const prompt = ta.value.trim();
    if (!prompt) return;
    const conv = opts.getConversationId();
    fb && (fb.textContent = '');
    btn.disabled = true;
    const pendingKey = (conv || '__new') + ':' + Date.now();
    PENDING.set(pendingKey, opts.submit(prompt).catch(async (err: unknown) => {
      showFeedback(`Could not send: ${asString((err as Error)?.message) || 'unknown error'}`, 'error');
      throw err;
    }));
    try {
      const result = (await PENDING.get(pendingKey)) as { task_id?: string; conversation_id?: string | null } | undefined;

      const key = draftKey(conv);
      localStorage.removeItem(key);
      if (result && result.conversation_id) {
        localStorage.setItem(SUBMITTED_KEY + result.conversation_id, String(result.task_id || ''));
      }
      ta.value = '';
      paint();
      showFeedback(`Task accepted: ${String(result?.task_id || '').slice(0, 8)}`, 'ok');
      opts.onChange?.('', { draftRestored: false });
    } catch {
      // Submit hook already wrote the error; nothing else to do.
    } finally {
      PENDING.delete(pendingKey);
      paint();
    }
  });

  return {
    rebind(): void { restoreDraft(); },
    clear(): void {
      const conv = opts.getConversationId();
      localStorage.removeItem(draftKey(conv));
      localStorage.removeItem(SUBMITTED_KEY + conv);
      ta.value = ''; paint();
    },
    setConversationId(conv: string | null): void {
      lastConv = conv;
      restoreDraft();
    },

    wasDraftRestored(): boolean { return draftRestored; },
  };
}

export function readDraft(conv: string | null): string {
  return asString(localStorage.getItem(draftKey(conv)));
}

export function writeDraft(conv: string | null, text: string): void {
  const key = draftKey(conv);
  if (text) localStorage.setItem(key, text);
  else localStorage.removeItem(key);
}


export function clearDraft(conv: string | null): void {
  localStorage.removeItem(draftKey(conv));
  localStorage.removeItem(SUBMITTED_KEY + conv);
}

export const composerConstants = { DRAFT_KEY_PREFIX, DRAFT_KEY_NIL, SUBMITTED_KEY, MAX_LEN };
