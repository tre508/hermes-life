// Formats tool calls for chat traces: parses arguments, humanises tool names and summarizes results, durations and errors.


export interface ToolAction {

    icon: string;

    text: string;

    name: string;
}

const TOOL_ICON = '⏺';


export function parseArgs(raw: unknown): Record<string, unknown> | null {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string' && raw.trim()) {
        try {
            const v = JSON.parse(raw);
            if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
        } catch { /* not JSON — fall through */ }
    }
    return null;
}


export function humanise(label: string): string {
    return (label || 'tool').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const oneLine = (s: string, max = 160): string => {
    const flat = s.replace(/\s+/g, ' ').trim();
    return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');


const firstLine = (v: unknown): string => str(v).split('\n').map(l => l.trim()).find(Boolean) || '';

export function toolAction(label: string, rawArgs: unknown): ToolAction {
    const a = parseArgs(rawArgs) || {};
    const key = humanise(label).toLowerCase().replace(/\s+/g, '');
    const pick = (...keys: string[]): string => {
        for (const k of keys) { const v = a[k]; if (typeof v === 'string' && v) return v; }
        return '';
    };
    const path = pick('path', 'file_path', 'filename', 'file', 'target');
    const query = pick('pattern', 'query', 'q', 'regex');
    const url = pick('url', 'href') || (Array.isArray(a.urls) ? str((a.urls as unknown[])[0]) : '');

    const shell = pick('command', 'cmd', 'script', 'code');
    if (['terminal', 'bash', 'shell', 'exec', 'run', 'runcommand', 'execute'].includes(key)) {
        return { icon: '$', name: 'terminal', text: oneLine(shell || firstLine(a.code) || humanise(label)) };
    }
    if (['readfile', 'read', 'cat', 'openfile', 'view'].includes(key)) {
        const limit = typeof a.limit === 'number' ? ` (first ${a.limit} lines)` : '';
        return { icon: TOOL_ICON, name: 'read file', text: `${oneLine(path || '(unknown path)', 120)}${limit}` };
    }
    if (['writefile', 'write', 'create', 'savefile'].includes(key)) {
        return { icon: TOOL_ICON, name: 'write file', text: oneLine(path || '(unknown path)', 120) };
    }
    if (['patch', 'edit', 'editfile', 'applypatch', 'strreplace', 'replace'].includes(key)) {
        return { icon: TOOL_ICON, name: 'edit file', text: oneLine(path || '(unknown path)', 120) };
    }
    if (['grep', 'searchfiles', 'search', 'find', 'glob'].includes(key)) {
        const where = path || str(a.file_glob) || '';
        return { icon: TOOL_ICON, name: 'search files', text: `"${oneLine(query || '(blank)')}"${where ? ` in ${oneLine(where, 80)}` : ''}` };
    }
    if (['websearch', 'searchweb'].includes(key)) {
        return { icon: TOOL_ICON, name: 'web search', text: `"${oneLine(query || '(blank)')}"` };
    }
    if (['webextract', 'fetch', 'browse', 'readurl', 'http'].includes(key)) {
        return { icon: TOOL_ICON, name: 'fetch page', text: oneLine(url || '(no url)', 140) };
    }
    if (['browserexec', 'browser'].includes(key)) {

        const intent = firstLine(str(a.code).replace(/^#\s*/gm, '# ')).replace(/^#\s*/, '')
            || firstLine(shell).replace(/^#\s*/, '');
        return { icon: TOOL_ICON, name: 'browser', text: oneLine(intent || 'driving the browser', 130) };
    }
    if (['todolist', 'plan', 'task'].includes(key)) return { icon: TOOL_ICON, name: 'plan', text: 'the remaining steps' };
    if (['imagegenerate', 'imagegen'].includes(key)) return { icon: TOOL_ICON, name: 'image gen', text: query ? oneLine(query, 90) : 'an image' };
    if (['delegatetask', 'delegate', 'subagent'].includes(key)) {
        const goal = pick('goal', 'prompt', 'task');
        return { icon: TOOL_ICON, name: 'delegate', text: goal ? oneLine(goal, 110) : 'to a subagent' };
    }

    const hint = path || query || url || oneLine(shell, 90);
    return { icon: TOOL_ICON, name: humanise(label), text: hint ? oneLine(hint, 120) : '' };
}

const ERRORISH = /^(error|failed|failure|traceback|exception|no such|operationalerror|syntaxerror|cannot|unable|fatal)\b/i;
const TRACEBACK = /Traceback \(most recent call last\)/;

export function resultSummary(text: string): string {
    const body = (text ?? '').replace(/\r/g, '');
    const lines = body.split('\n').filter(l => l.trim());
    if (!lines.length) return 'no output';
    const first = oneLine(lines[0], 150);
    const failed = lines.slice(0, 5).some(l => ERRORISH.test(l.trim())) || TRACEBACK.test(body);
    const tail = lines.length > 1 ? ` · ${lines.length} lines` : '';
    return (failed ? 'failed · ' : '') + first + tail;
}


export function hasMoreDetail(text: string): boolean {
    const body = text ?? '';
    const lines = body.split('\n').filter(l => l.trim());


    return lines.length > 1 || body.length > 200;
}


export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
}
