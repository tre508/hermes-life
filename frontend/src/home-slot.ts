// Tiny localStorage wrapper for the pinned home conversation thread id.


const SLOT_KEY = 'hl-home-conversation';

export function getHomeThread(): string {
    return localStorage.getItem(SLOT_KEY) || '';
}

export function setHomeThread(id: string): void {
    if (id) localStorage.setItem(SLOT_KEY, id);
    else localStorage.removeItem(SLOT_KEY);
}
