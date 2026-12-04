// Renders the conversation thread: turns, grouped tool activity and event-driven updates with debounce.


import { groupToolActivity, renderToolGroups, type ToolGroup } from './tool-group.ts';

export interface Turn {
  id: number | string;
  role: 'user' | 'assistant' | string;
  content: string;
  created_at?: string;
  task_id?: string | null;
}

export interface ThreadOptions {
  host: HTMLElement;

  getConversation(): Promise<{ title?: string; conversation_id: string } | null>;

  getFilterTaskId(): string | null;

  onTaskClick?: (taskId: string) => void;

  onRunClick?: (toolCallId: string) => void;

  onActivityClick?: (taskId: string) => void;

  debounceMs?: number;

  emptyText?: string;
}

const DEBOUNCE_DEFAULT = 250;

export function mountThread(opts: ThreadOptions) {
  const host = opts.host;
  let lastRefresh = 0;
  let pendingTimer: number | null = null;
  let lastConvId: string | null = null;

  const debounce = (fn: () => void) => {
    if (pendingTimer !== null) window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(fn, opts.debounceMs ?? DEBOUNCE_DEFAULT);
  };

  async function refresh() {
    try {
      const conv = await opts.getConversation();
      if (!conv) {
        host.replaceChildren();
        host.append(makeHint(opts.emptyText || 'Select a task to see its conversation.'));
        return;
      }
      const res = await fetch(`/api/conversations/${encodeURIComponent(conv.conversation_id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const turnsRaw: Turn[] = Array.isArray(data?.turns) ? data.turns : [];
      const filterId = opts.getFilterTaskId();
      const turns = filterId ? turnsRaw.filter(t => String(t.task_id || '') === String(filterId)) : turnsRaw;


      let groups: ToolGroup[] = [];
      if (filterId) {
        try {
          const er = await fetch(`/api/events?tail=500&correlation_id=${encodeURIComponent(filterId)}`);
          if (er.ok) {
            const raw = await er.json() as Array<Record<string, unknown>>;
            groups = groupToolActivity(raw, filterId);
          }
        } catch { /* events optional */ }
      }
      render(conv, turns, groups);
      lastConvId = conv.conversation_id;
    } catch (err) {
      host.replaceChildren();
      host.append(makeHint(`Conversation unavailable: ${(err as Error)?.message || err}`));
    }
  }

  function render(conv: { conversation_id: string; title?: string }, turns: Turn[], groups: ToolGroup[]) {
    host.replaceChildren();
    const head = document.createElement('header');
    head.className = 'conv-thread-head';
    const title = document.createElement('h3');
    title.textContent = conv.title && conv.title !== conv.conversation_id ? conv.title : `Conversation ${conv.conversation_id.slice(0, 8)}`;
    head.append(title);
    const idPill = document.createElement('small');
    idPill.textContent = `${conv.conversation_id.slice(0, 8)} · ${turns.length} turn${turns.length === 1 ? '' : 's'} · ${groups.reduce((n, g) => n + g.callCount, 0)} tool call${groups.reduce((n, g) => n + g.callCount, 0) === 1 ? '' : 's'}`;
    head.append(idPill);


    const openInChat = document.createElement('button');
    openInChat.type = 'button';
    openInChat.className = 'conv-thread__open-chat';
    openInChat.textContent = 'Open in Chat →';
    openInChat.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('hermes:open-in-chat', { detail: { conversation_id: conv.conversation_id } }));
    });
    head.append(openInChat);
    host.append(head);

    if (!turns.length && !groups.length) {
      host.append(makeHint('No turns yet. Use "Open in Chat →" to start this thread in Hermes Chat.'));
      return;
    }

    if (groups.length) {
      const toolsHost = document.createElement('section');
      toolsHost.className = 'conv-thread__tools';
      renderToolGroups({
        host: toolsHost,
        groups,
        expandFirst: true,
        onRunClick: opts.onRunClick
          ? (toolCallId) => opts.onRunClick?.(toolCallId)
          : undefined,
      });
      host.append(toolsHost);
    }

    const list = document.createElement('ol');
    list.className = 'conv-thread';
    for (const t of turns) list.append(renderTurn(t));
    host.append(list);
  }

  function renderTurn(t: Turn) {
    const li = document.createElement('li');
    li.className = `conv-turn conv-turn--${t.role}`;
    li.dataset.turnId = String(t.id);
    if (t.task_id) li.dataset.taskId = String(t.task_id);

    const header = document.createElement('div');
    header.className = 'conv-turn__head';
    const role = document.createElement('span');
    role.className = `conv-turn__role`;
    role.textContent = t.role === 'user' ? 'You' : (t.role === 'assistant' ? 'Hermes' : (t.role || 'system'));
    header.append(role);
    if (t.created_at) {
      const ts = document.createElement('time');
      const iso = t.created_at;
      const d = new Date(iso);
      ts.dateTime = iso;
      ts.title = iso;
      ts.textContent = isNaN(d.getTime()) ? iso : d.toLocaleString();
      header.append(ts);
    }
    if (t.task_id) {
      const taskLink = document.createElement('button');
      taskLink.type = 'button';
      taskLink.className = 'conv-turn__task';
      taskLink.textContent = `task ${t.task_id.slice(0, 8)}`;
      taskLink.title = `Open task ${t.task_id}`;
      taskLink.addEventListener('click', () => opts.onTaskClick?.(String(t.task_id)));
      header.append(taskLink);
    }
    li.append(header);

    const body = document.createElement('div');
    body.className = 'conv-turn__body';
    const text = String(t.content || '');
    const SHORT = 280;
    if (text.length > SHORT) {
      const head = document.createElement('span');
      head.textContent = text.slice(0, SHORT).replace(/\s+/g, ' ').trim() + '…';
      body.append(head);
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'conv-turn__more';
      more.textContent = 'expand';
      const full = document.createElement('span');
      full.className = 'conv-turn__full';
      full.hidden = true;
      full.textContent = text;
      body.append(more, full);
      more.addEventListener('click', () => {
        const open = full.hidden;
        full.hidden = !open;
        more.textContent = open ? 'collapse' : 'expand';
      });
    } else {
      body.textContent = text;
    }
    li.append(body);
    return li;
  }

  function makeHint(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'conv-thread__empty';
    p.textContent = text;
    return p;
  }

  function onEvent(evt: Event) {
    const detail = (evt as CustomEvent).detail;
    if (!detail || detail.task_id === undefined) return;

    debounce(() => {
      if (Date.now() - lastRefresh < (opts.debounceMs ?? DEBOUNCE_DEFAULT)) {

        return;
      }
      lastRefresh = Date.now();
      void refresh();
    });
  }

  window.addEventListener('hermes:event', onEvent);

  void refresh();
  return {
    refresh: () => refresh(),
    dispose() {
      window.removeEventListener('hermes:event', onEvent);
      if (pendingTimer !== null) window.clearTimeout(pendingTimer);
    },
    lastConversationId: () => lastConvId,
  };
}
