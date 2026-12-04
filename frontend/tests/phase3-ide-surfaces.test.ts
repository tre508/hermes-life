// Tests phase-3 IDE surfaces: hidden split panes, composer-owned attach mode, markdown rendering with a source toggle, tree glyphs, resizable bottom panel, and recent workspaces.


import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const ui = readFileSync(join(src, 'project-tab.ts'), 'utf8');
const css = readFileSync(join(src, 'workspace-panels.css'), 'utf8');

test('HA-010 the split pane cannot render while hidden', () => {

    assert.match(css, /#hc415-split\{[^}]*display:flex/);
    assert.match(css, /#hc415-split\[hidden\]\{display:none!important\}/);
    assert.match(ui, /splitPane\.hidden=true/, 'the pane still mounts hidden');
});

test('HA-011 the IDE has no permanent attachment meter', () => {

    assert.ok(!/hc415-file-meter/.test(ui), 'the meter is not created or mounted');
    assert.ok(!/hc415-file-meter/.test(css), 'and its rules are gone too');
    assert.ok(!/sbMeter/.test(ui), 'no meter node');
    assert.ok(!/renderModeChips/.test(ui), 'no mode-chip chrome');
    assert.ok(!/setMode/.test(ui), 'no mode setter — the composer owns the control');
    assert.ok(!/renderAttachments/.test(ui), 'no meter renderer');


    assert.match(ui, /function verLabel\(\)/);
    assert.match(ui, /· mode A\]/);
    assert.match(ui, /· mode B\]/);
    assert.match(ui, /· mode C\]/);


    assert.match(ui, /sbAttachToggle=button\('＋ Attach','hc415-preview-attach'\)/);
    assert.match(ui, /items\.push\(item\(attached\.has\(path\)\?'Detach':'Attach',\(\)=>\{void toggleFile\(path\)\}\)\)/);
    assert.doesNotMatch(ui, /attach\.onclick=\(ev\)=>\{ev\.stopPropagation\(\);void toggleFile\(node\.path\)\}/);
    assert.match(ui, /sbAttachToggle\.onclick=\(\)=>\{const p=openFileState\?\.path;if\(!p\)return;void toggleFile\(p\)\.then\(syncPreviewAttach\)\}/);
});

test('HA-011 attachMode(name) reads the shared composer-owned mode map', () => {

    assert.match(ui, /MODE_KEY='hermes-life-chat-attach-mode'/);
    assert.match(ui, /function attachMode\(scope:string\):AttachMode\{/);
    assert.ok(!/function attachMode\(\)/.test(ui), 'the zero-arg contract is gone');
    assert.match(ui, /modeMap\[scope\|\|''\]\|\|'A'/, 'scope-keyed lookup with default A');
    assert.match(ui, /localStorage\.getItem\(MODE_KEY\)/, 'reads the shared key shape');
    assert.match(ui, /const m=attachMode\(name\)/, 'the submit injection passes the scope');
});

test('HA-040 .md files render through the safe Markdown renderer with a Source toggle', () => {
    assert.match(ui, /import \{renderHermesMarkdown\} from '\.\/chat-markdown\.ts'/);
    assert.match(ui, /function paintMdView\(\)/);
    assert.ok(ui.includes('renderHermesMarkdown(sbMd,sbEditor.value)'),
        'rendered into the preview container via the existing safe renderer');


    assert.ok(ui.includes(String.raw`/\.md$/i.test(openFileState?.path||'')`),
        'the toggle is wired per extension');
    assert.match(ui, /sbViewToggle\.textContent=mdRendered\?'Source':'Preview'/);
    assert.match(ui, /sbViewToggle\.onclick=\(\)=>\{mdRendered=!mdRendered;paintMdView\(\)\}/);
    assert.ok(ui.includes('mdRendered=true; // HA-040'),
        'a freshly opened .md starts on the rendered preview');

    assert.match(ui, /catch\{sbMd\.hidden=true;sbPreview\.hidden=false\}/);

    const readMode = ui.slice(ui.indexOf('function previewReadMode('), ui.indexOf('function paintMdView('));
    assert.match(readMode, /paintMdView\(\);/);
    assert.match(ui, /id='hc415-md-view'/);
    assert.match(ui, /id='hc415-md-toggle'/);
    assert.match(css, /#hc415-md-view\{/);
    assert.match(css, /#hc415-md-view\[hidden\]\{display:none!important\}/);
});

test('HA-041 tree rows carry per-extension glyphs', () => {

    assert.match(ui, /chevron\.textContent=node\.isDir\?\(expanded\.has\(node\.path\)\?'▾':'▸'\):''/);
    assert.match(ui, /icon\.textContent=node\.isDir\?'📁':fileGlyph\(node\.path\);/);
    assert.match(ui, /function fileGlyph\(p:string\)/);
    assert.ok(!/attached\.has\(node\.path\)\?'✓':'·'/.test(ui), 'the generic dot is gone');
});

test('HA-042 the bottom panel is resizable and remembers its height', () => {


    assert.match(ui, /bottomGrip\.id='hc415-bottom-grip'/);
    assert.match(ui, /bottom\.insertBefore\(bottomGrip,bottomTabs\)/, 'the grip sits above the tabs');
    assert.match(ui, /bottomGrip\.addEventListener\('pointerdown'/);
    assert.match(ui, /BOTTOM_H_KEY='hermes-life-ide-bottom-h'/);
    assert.match(ui, /localStorage\.setItem\(BOTTOM_H_KEY,String\(h\)\)/, 'the height persists');
    assert.match(ui, /localStorage\.getItem\(BOTTOM_H_KEY\)/, 'and is restored');
    assert.match(css, /#hc415-bottom-grip\{[^}]*cursor:row-resize/);
});

test('HA-043 the workspace dialog offers Recent Workspaces (MRU)', () => {


    assert.match(ui, /RECENT_KEY='hermes-life-recent-workspaces'/);
    assert.match(ui, /wsSelect\.insertBefore\(wsRecent,wsList\)/, 'the MRU list is at the top of the dialog');
    assert.match(ui, /'Recent Workspaces'/);
    assert.match(ui, /\.slice\(0,5\)/, 'the list is capped at five');
    assert.match(ui, /b\.onclick=\(\)=>\{closeWsSelect\(\);if\(choice\(\)!==n\)selectProject\(n\)\}/,
        'clicking a recent workspace selects it');
    assert.match(ui, /rememberRecent\(name\)/, 'opened workspaces are recorded');
    assert.match(ui, /function renderSelector\(\)\{\s*renderSelectorLabel\(\);\s*renderRecent\(\);/,
        'the dialog repaints the list when it opens');
    assert.match(css, /#hc415-ws-recent/);
});
