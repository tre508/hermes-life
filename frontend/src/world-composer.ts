// Home world composer: routes prompt submissions to the chat panel, remembers the home thread and handles enter/finish sessions.
import { setHomeThread } from './home-slot.ts';


function homeSession(action: 'enter' | 'finish'): void {
    window.dispatchEvent(new CustomEvent('hermes:home-session', { detail: { action } }));
}

const $ = (id: string): HTMLElement | null => document.getElementById(id);

function handoff(detail: { prefill?: string; submit?: boolean; conversation_id?: string; new_conversation?: boolean }): void {
    window.dispatchEvent(new CustomEvent('hermes:open-in-chat', { detail }));
}

function setStatus(text: string): void {
    const el = $('world-composer-status');
    if (el) el.textContent = text;
}

export function initWorldComposer(): void {
    const form = $('world-composer') as HTMLFormElement | null;
    if (!form) return;
    const input = $('world-composer-input') as HTMLInputElement | null;

    const sendBtn = $('world-composer-send') as HTMLButtonElement | null;
    const stopBtn = $('world-composer-stop') as HTMLButtonElement | null;
    let chatRunning = false;

    let homeSendPending = false;
    let lastHomeText = '';


    window.addEventListener('hermes:chat-submit-failed', (ev: Event) => {
        if (!homeSendPending) return;
        homeSendPending = false;
        const message = (ev as CustomEvent<{ message?: string }>).detail?.message ?? 'unknown error';
        if (input && !input.value) input.value = lastHomeText;
        setStatus(`Not sent: ${message}. Your text is back in the box — send it again when Hermes is free.`);
    });
    const newButton = $('world-composer-new') as HTMLButtonElement | null;
    window.addEventListener('hermes:chat-conversation', (ev: Event) => {
        const id = (ev as CustomEvent<{ conversation_id?: string }>).detail?.conversation_id;
        if (!homeSendPending || !id) return;
        setHomeThread(id);
        homeSession('enter');
        homeSendPending = false;
    });
    newButton?.addEventListener('click', () => {
        if (chatRunning) {
            setStatus('Hermes is still working — stop the task first, then start a new conversation.');
            return;
        }
        homeSession('finish');
        setStatus('Next message starts a new conversation.');
    });


    window.addEventListener('hermes:chat-running', (ev: Event) => {
        chatRunning = !!(ev as CustomEvent<{ running?: boolean }>).detail?.running;
        if (!chatRunning) homeSendPending = false;
        if (sendBtn) sendBtn.hidden = chatRunning;
        if (stopBtn) stopBtn.hidden = !chatRunning;
    });
    stopBtn?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('hermes:chat-stop')));

    form.addEventListener('submit', ev => {
        ev.preventDefault();
        const text = (input?.value || '').trim();
        if (!text) return;

        if (chatRunning) {
            setStatus('Hermes is still working — stop the task first, or wait for it to finish.');
            return;
        }

        homeSendPending = true;
        lastHomeText = text;


        setHomeThread('');
        handoff({ prefill: text, submit: true, new_conversation: true });
        homeSession('enter');
        if (input) input.value = '';


        setStatus('Sent — the reply streams into the live conversation on the left.');
    });


    $('world-composer-attach')?.addEventListener('click', () => {
        handoff({});
        setStatus('Opening the conversation panel — attach files there.');
        window.setTimeout(() => ($('hc415-files-button') as HTMLElement | null)?.click(), 60);
    });
    $('world-composer-workspace')?.addEventListener('click', () => {
        handoff({});
        setStatus('Opening the conversation panel — choose the working directory there.');
        window.setTimeout(() => ($('hc415-ws-selector') as HTMLElement | null)?.click(), 60);
    });
}

initWorldComposer();
