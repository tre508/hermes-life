// World view camera controls: overview and focus buttons dispatch camera events, plus home-view fullscreen toggle.


const byId = (id: string) => document.getElementById(id);

let lastRoom: string | null = null;
const overviewBtn = byId('world-overview') as HTMLButtonElement | null;
const focusBtn = byId('world-focus') as HTMLButtonElement | null;
const fullscreenBtn = byId('world-fullscreen') as HTMLButtonElement | null;
const homeView = byId('workspace-home');

function emit(detail: { action: 'overview' | 'focus'; room?: string }) {
    window.dispatchEvent(new CustomEvent('hermes:world-camera', { detail }));
}

window.addEventListener('hermesha:room:select', (event: Event) => {
    const room = (event as CustomEvent<{ room?: string }>).detail?.room;
    if (!room) return;
    lastRoom = room;
    if (focusBtn) {
        focusBtn.disabled = false;
        focusBtn.title = `Focus the ${room} room`;
    }
});

overviewBtn?.addEventListener('click', () => emit({ action: 'overview' }));
focusBtn?.addEventListener('click', () => {
    if (lastRoom) emit({ action: 'focus', room: lastRoom });
});

fullscreenBtn?.addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void homeView?.requestFullscreen?.().catch(() => { /* not permitted here */ });
});


document.addEventListener('fullscreenchange', () => {
    if (!fullscreenBtn) return;
    const on = document.fullscreenElement !== null;
    fullscreenBtn.textContent = on ? 'Exit fullscreen' : 'Fullscreen';
    fullscreenBtn.setAttribute('aria-pressed', String(on));
});
