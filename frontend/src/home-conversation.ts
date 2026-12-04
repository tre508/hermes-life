// Manages the home conversation slot: enter, resume, minimize and finish, synced with chat events.


import { hostChatRootIn } from './hermes-chat.ts';
import { getCurrentWorkspace, onNavigationChange, openWorkspace } from './navigation-state.ts';
import { getHomeThread, setHomeThread } from './home-slot.ts';

const MIN_KEY = 'hl-home-minimized';
const $ = (id: string) => document.getElementById(id);

let minimized = localStorage.getItem(MIN_KEY) === '1';

let live = getHomeThread() !== '';

function setMinimized(value: boolean): void {
    minimized = value;
    if (value) localStorage.setItem(MIN_KEY, '1');
    else localStorage.removeItem(MIN_KEY);
}


function enterLive(): void {
    live = true;
    setMinimized(false);
    sync();
}


function resume(): void {
    setMinimized(false);
    const slot = getHomeThread();
    if (slot) window.dispatchEvent(new CustomEvent('hermes:open-in-chat', { detail: { conversation_id: slot } }));
    sync();
}

function minimize(): void {
    setMinimized(true);
    sync();
}


function finish(): void {
    live = false;
    setMinimized(false);
    setHomeThread('');
    sync();
}


function sync(): void {
    const onHome = getCurrentWorkspace() === 'home';
    const showPanel = live && !minimized && onHome;
    document.getElementById('app')?.classList.toggle('home-live', showPanel);
    const host = $('home-conversation-host');
    if (host) host.hidden = !showPanel;
    const body = $('home-conversation-body');
    hostChatRootIn(showPanel && body ? body : null);
    const state = $('home-conversation-state');
    if (state) state.textContent = minimized ? 'Minimized' : 'Live';
    const resumeBtn = $('world-composer-resume');
    if (resumeBtn) resumeBtn.hidden = !(live && minimized && onHome);
}

function wire(): void {
    window.addEventListener('hermes:home-session', (ev: Event) => {
        const action = (ev as CustomEvent<{ action?: string }>).detail?.action;
        if (action === 'enter') enterLive();
        else if (action === 'finish') finish();
    });
    $('home-conv-minimize')?.addEventListener('click', () => minimize());
    $('home-conv-finish')?.addEventListener('click', () => finish());
    $('home-conv-open-chat')?.addEventListener('click', () => openWorkspace('conversations'));
    $('world-composer-resume')?.addEventListener('click', () => resume());
    onNavigationChange(() => sync());
    sync();
}

wire();
