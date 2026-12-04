// Tests the V2 chat layout audit: workspace-style page, composer areas, scroll bounds, header thread naming, and composer controls.


import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const layout = readFileSync(join(src, 'unified-layout.css'), 'utf8');
const chat = readFileSync(join(src, 'hermes-chat.ts'), 'utf8');
const chatCss = readFileSync(join(src, 'hermes-chat.css'), 'utf8');
const clarity = readFileSync(join(src, 'chat-clarity.css'), 'utf8');

const focusRoot = () => {
    const at = layout.indexOf('#hermes-chat-root.in-focus-host {');
    return layout.slice(at, layout.indexOf('}', at));
};

test('§1 the Conversations page is the workspace, not a capped floating window', () => {
    assert.match(focusRoot(), /max-width:\s*none/, 'the focus surface must not be width-capped');
    assert.ok(!/max-width:\s*960px/.test(focusRoot()), 'the 960px floating-window cap must be gone');
});

test('§1 prose keeps a reading measure while technical output breaks out', () => {

    assert.match(clarity, /\.hc-body[^{]*\{[^}]*max-width:\s*76ch/);

    assert.match(clarity, /:has\(pre\)[^{]*\{[^}]*max-width:\s*min\(100%,\s*1180px\)/);
    assert.match(clarity, /\.hc-body pre\s*\{[^}]*overflow-x:\s*auto/);
});

test('§2 the composer is three areas: text entry / tools row / action row (V2 audit §3)', () => {

    assert.match(chat, /class="hc-composer-actions"/);
    assert.match(chat, /id="hc-model-button"/);
    assert.match(chat, /id="hc-usage-chip"/);


    assert.match(chat, /id="hc-attach-chips"/);
    assert.ok(!/hc-project-slot/.test(chat), 'the project slot is gone from the chat');

    assert.ok(!/hc-composer-foot/.test(chat), 'the foot is replaced by the action row');
    assert.ok(!/hc-composer-hint/.test(chat), 'the keyboard hint moved to the Send tooltip');
    assert.ok(!/hc-composer-context/.test(chat), 'the project pill is replaced by the Project selector');
    assert.ok(!/hc-model-row/.test(chat) && !/hc-context-row/.test(chat), 'no dashboard rows');

    assert.match(chat, /modelBar\.hidden=true/);
    assert.equal((chat.match(/id="hc-provider"/g) || []).length, 1);


    assert.match(chatCss, /#hc-model-popover\[hidden\],#hc-usage-popover\[hidden\]\{display:none!important\}/);

    assert.match(chatCss, /#hc-attach-menu\[hidden\]\{display:none!important\}/);
    assert.match(chatCss, /#hc-attach-chips\[hidden\]\{display:none!important\}/);
});

test('§3 the scroll region has a floor and the event log can shrink', () => {
    assert.match(chatCss, /#hc-messages\s*\{[^}]*min-height:\s*140px/);
    assert.match(chatCss, /#hc-events\s*\{[^}]*flex:\s*0 1 auto/);
});

test('§4/§5 the head names the thread and paints it when the thread changes', () => {
    assert.match(chat, /id="hc-thread-title"/);
    assert.match(chat, /function paintThreadTitle\(\)/);

    assert.match(chat, /restoreChatSelection\(\);paintThreadTitle\(\)/);
    assert.match(chat, /const thread=conversationId;\s*paintThreadTitle\(\)/);

    assert.ok(!/<strong>Hermes<\/strong>/.test(chat), 'the head must not lead with the product name');
});

test('§7 account actions live in the global topbar (V2 audit #11)', () => {
    assert.ok(!/hc-account/.test(chat), 'the chat header Account menu is gone');
    const html = readFileSync(join(dirname(src), 'index.html'), 'utf8');
    assert.match(html, /id="topbar-logout"/, 'Logout is topbar furniture');
    assert.match(html, /id="topbar-passkey"/, 'Passkey enrolment moved to the topbar too');

    assert.match(chat, /getElementById\('topbar-passkey'\)/);
});

test('§7/§8 Close and Expand are gone, not merely hidden', () => {

    assert.ok(!/id="hc-close"/.test(chat), 'the Close control must not exist');
    assert.ok(!/id="hc415-expand"/.test(chat), 'the Expand control must not exist');
    assert.ok(!/hc415-expand/.test(readFileSync(join(src, 'project-tab.ts'), 'utf8')),
        'the Expand control must not be created either');
    assert.ok(!/hc-close/.test(layout) && !/hc415-expand/.test(layout),
        'no rule may mention the retired controls');
    assert.ok(!/hc415-fullscreen/.test(readFileSync(join(src, 'workspace-panels.css'), 'utf8')),
        'the fullscreen presentation must be gone');
});

test('§9 the composer is a box with a tools row and an action row', () => {
    assert.match(chat, /class="hc-composer-box"/);
    assert.match(chat, /class="hc-composer-tools"/);
    assert.match(chat, /class="hc-composer-actions"/);
    assert.match(chatCss, /\.hc-composer-box\s*\{[^}]*flex-direction:\s*column/);
});

test('§9A/§9B the input grows with the prompt and is capped', () => {
    assert.match(chat, /function autogrow\(\)/);
    assert.match(chat, /addEventListener\('input',\(\)=>\{saveChatDraft\(\);autogrow\(\)\}\)|addEventListener\('input',autogrow\)/);

    assert.match(chat, /Math\.min\(box\.scrollHeight,\s*cap\)/);


    assert.match(chat, /Shift\+Enter adds a new line/);
    assert.match(chat, /e\.key==='Enter'&&!e\.shiftKey/);
});

test('§9F Send becomes Stop while a task runs, and Stop is clickable', () => {
    const at = chat.indexOf('function setRunning(');
    const fn = chat.slice(at, chat.indexOf('\n}', at));
    assert.match(fn, /dataset\.mode=running\?'stop':'send'/);
    assert.match(fn, /send\.disabled=false/, 'Stop must not be disabled');
    assert.match(chat, /dataset\.mode==='stop'[\s\S]{0,80}hc-stop'\)\.click\(\)/);
});

test('§9D/§9E one project control, one model selector, one usage chip', () => {

    assert.match(chat, /import \{ initChatAttach, chatAttachmentBlock, clearChatAttachments \} from '\.\/chat-attach'/);
    assert.match(chat, /initChatAttach\(\)/);
    assert.match(chat, /chatAttachmentBlock\(\)/, 'the send path prepends the attachment references');
    assert.match(chat, /clearChatAttachments\(\)/, 'attachments clear after a successful send');
    assert.ok(!/hc-attach'\)\.onclick[\s\S]{0,90}hc415-files-button/.test(chat), 'no Attach→project-tab handoff');
    assert.ok(!/hc-composer-context'/.test(chat), 'the delegating pill is gone');
    const project = readFileSync(join(src, 'project-tab.ts'), 'utf8');
    assert.ok(!/hc-project-slot/.test(project), 'project-tab no longer mounts into the chat composer');

    assert.equal((chat.match(/id="hc-model"/g) || []).length, 1);
});

test('§9 the composer offers no control for a capability that does not exist', () => {

    assert.ok(!/\/ Commands/.test(chat), 'do not expose a non-existent command menu');
    assert.ok(!/id="hc-commands"/.test(chat));
});

test('§9D the composer chips resolve class-only controls', () => {


    assert.match(chat, /document\.querySelector<HTMLElement>\('\.'\+id\)/);
    const project = readFileSync(join(src, 'project-tab.ts'), 'utf8');
    assert.match(project, /b\.className=className/, 'the helper assigns className');
    assert.match(project, /button\('🗂 Files','hc415-files-button'\)/);
});

test('§6 conversation history is a column, not a button', () => {
    assert.ok(!/id="hc-history"/.test(chat), 'the history toggle must be gone');
    assert.ok(!/hc-history/.test(chat), 'and its handler with it');
    assert.match(chat, /id="hc-thread-sidebar"/);
    assert.match(chat, /id="hc-thread-filter"/);
    assert.match(chat, /id="hc-new"/, 'New chat moves into the column that owns history');

    const at = layout.indexOf('#hermes-chat-root.in-focus-host #hc-panel {');
    const rule = layout.slice(at, layout.indexOf('}', at));
    assert.match(rule, /flex-direction:\s*row/);
    assert.match(layout, /#hc-thread-sidebar\s*\{[^}]*flex:\s*0 0 280px/);
    assert.match(layout, /\.hc-main\s*\{[^}]*flex-direction:\s*column/);
});

test('§6 threads are grouped by day, marked when current, and filtered locally', () => {


    const groupsSrc = readFileSync(join(src, 'thread-groups.ts'), 'utf8');
    assert.match(groupsSrc, /function dayBucket\(/);
    assert.match(groupsSrc, /return 'Today'/);
    assert.match(groupsSrc, /return 'Yesterday'/);
    assert.match(chat, /groupThreads\(threadCache,/);
    assert.match(chat, /hc-thread-group/);
    assert.match(chat, /setAttribute\('aria-current','true'\)/);

    assert.match(chat, /hc-thread-filter'\)\.addEventListener\('input',renderThreadList\)/);
});

test('§6 project files are the Project tab, not a cramped chat sidebar', () => {

    const html = readFileSync(join(src, '..', 'index.html'), 'utf8');
    assert.ok(!/id="conv-tab-chat"/.test(html), 'Chat tab button removed — Chat/Project tab bar gone');
    assert.ok(!/id="conv-tab-project"/.test(html), 'Project tab button removed — IDE is the primary layout');
    assert.match(html, /id="project-focus-host"/);
    const ui = readFileSync(join(src, 'project-tab.ts'), 'utf8');
    assert.match(ui, /ideBody\.append\(activity,sidebar,mainCol\)/, 'title bar above · activity bar | rail | editor');

    assert.match(ui, /getElementById\('status-ide-slot'\)\?\.append\(ideStatus\)/,
      'the workspace row reports from the single app status strip');
    assert.ok(!/grid-template-rows:minmax\(0,1fr\) 22px/.test(
      readFileSync(join(src, 'workspace-panels.css'), 'utf8')),
      'the IDE grid no longer reserves a second status row');
    for (const id of ['hc415-activity','hc415-views','hc415-view-explorer','hc415-view-search','hc415-view-scm',
                      'hc415-view-settings','hc415-main','hc415-tabs','hc415-bottom','hc415-ide-status',
                      'hc415-breadcrumb','hc415-rowmenu']) {
      assert.match(ui, new RegExp(`id='${id}'`), `${id} is a region of the IDE shell`);
    }

    assert.match(ui, /let openDocs:string\[\]=\[\]/, 'the editor keeps an open-document list');
    assert.match(ui, /function closeDoc\(path:string\)/, 'a single tab can be closed');
    assert.match(ui, /function renderBreadcrumb\(\)/, 'the active document has a breadcrumb');

    assert.match(ui, /sbTree\.addEventListener\('contextmenu'/, 'rows carry a context menu');
    assert.match(ui, /wsSelect\.append\(wsHead,wsList,wsInfo,registerPanel,projectList,wsActions\)/,
      'the workspace dialog owns registration, not the permanent rail');
    assert.match(ui, /function showProjectTab\(on:boolean\)/);
    assert.ok(!/getElementById\('conv-tab-project'\)/.test(ui),
      'Phase 1: tab button event listeners removed — no conv-tab-project reference in JS');
    assert.match(ui, /filesBtn\.onclick=\(\)=>showProjectTab\(true\)/);
    assert.ok(!/panel\.append\(sidebar\)/.test(ui), 'the sidebar no longer wedges into the chat panel');
    assert.ok(!/panel\.append\(drawer\)/.test(ui), 'the drawer overlay is retired');
    assert.ok(!/hc-side-open/.test(ui), 'no layout-mode class machine');
});

test('§6 the history column is protected at the SOURCE, not by defensive resets', () => {

    assert.match(layout, /#hc-thread-sidebar \{[^}]*flex: 0 0 280px/);
    const at = layout.indexOf('#hc-thread-sidebar {');
    const col = layout.slice(at, layout.indexOf('.hc-thread-head', at));
    assert.ok(!/max-height: none/.test(col), 'the 520px clamp is fixed at the source now');

    const style = readFileSync(join(src, 'style.css'), 'utf8');
    assert.match(style, /aside:where\(:not\(#hermes-chat-root \*\):not\(#project-focus-host \*\)\)\{height:calc\(100vh - 112px\);min-height:520px/,
        'the prototype aside sizing must be scoped away from the chat AND the project rail');
});

test('§6 the list rule outranks the runtime-injected stylesheet', () => {

    assert.match(layout, /#hc-thread-sidebar #hc-threads\s*\{/);
    assert.ok(!/^#hc-threads\s*\{/m.test(layout), 'a bare rule would lose the cascade');
    const chatCss = readFileSync(join(src, 'hermes-chat.css'), 'utf8');
    assert.match(chatCss, /#hc-threads\{[^}]*max-height:195px/, 'the rule being outranked');
});

test('§6 the panel columns stretch to a common height', () => {
    const at = layout.indexOf('#hermes-chat-root.in-focus-host #hc-panel {');
    const rule = layout.slice(at, layout.indexOf('}', at));
    assert.match(rule, /align-items:\s*stretch/);
});

test('§5/§7 the header Chat button cannot wrap, and marks itself current', () => {
    const at = layout.indexOf('#app .header-chat-btn {');
    const rule = layout.slice(at, layout.indexOf('}', at));


    assert.match(rule, /white-space:\s*nowrap/);
    assert.match(rule, /flex:\s*0 0 auto/);
    assert.match(layout, /\.header-chat-btn\[aria-current="page"\]/);
    const main = readFileSync(join(src, 'main.v2.ts'), 'utf8');
    assert.match(main, /chatBtn\.setAttribute\('aria-current', 'page'\)/,
        'it must mark the workspace it points at, or it reads as inert');
});

test('§6 the prototype stylesheet cannot leak into the chat', () => {

    const style = readFileSync(join(src, 'style.css'), 'utf8');
    const guard = ':where(:not(#hermes-chat-root *))';
    assert.ok(style.includes(guard), 'bare prototype rules must carry the guard');


    const doubleGuard = style.match(/:where\(:not\(#hermes-chat-root \*\):not\(#project-focus-host \*\)\)/g) || [];
    assert.ok(doubleGuard.length >= 3, 'every aside rule must also exclude the project host');


    const bare = style.match(/(?:^|[}{;,])\s*(aside|section|button|textarea|h1|h2|p|main|header)\s*[{,]/m);
    assert.equal(bare, null, `bare-element selector still present: ${bare && bare[0]}`);

    assert.ok(!/:not\(#hermes-chat-root \*\)/.test(
        style.replace(/:where\(:not\(#hermes-chat-root \*\):not\(#project-focus-host \*\)\)/g, '')
             .replace(/:where\(:not\(#hermes-chat-root \*\)\)/g, '')),
        'the guard must never be used outside :where()');

    assert.match(style, /button:where\(:not\(#hermes-chat-root \*\)\)\{background:#65cbaa/);
});

test('§15 tool activity renders as statements, never as the wire payload', () => {

    assert.ok(!/hc-tool-detail/.test(chat), 'the raw-payload <pre> must be gone');
    assert.ok(!/hc-tool-detail/.test(chatCss), 'and its rule with it');
    assert.ok(!/toolDetail\(/.test(chat), 'no argument serialisation in the transcript');
    assert.match(chat, /toolAction\(step\.label,step\.args\)/);
    assert.match(chat, /className='hc-tool-cmd'/);
    assert.match(chat, /className='hc-tool-out'/);

    assert.match(chat, /resultSummary\(step\.result\)/);
    assert.match(chat, /hasMoreDetail\(step\.result\)/);

    assert.match(chat, /Working — \$\{last\}/);
    assert.match(chat, /worked|· \$\{n\} steps/);
});

test('§15a failed tool steps announce themselves in red', () => {

    assert.match(chat, /className='hc-tool-out'\+\(summary\.startsWith\('failed · '\)\?' hc-tool-failed':''\)/);
    assert.match(chatCss, /\.hc-tool-failed\{color:#f28b82;border-left:2px solid #b3261e;padding-left:8px\}/);


    const harness = readFileSync(join(here, '..', 'harness', 'trace-display.html'), 'utf8');
    assert.match(harness, /hc-tool-failed/);
});

test('opening a thread refreshes its usage metrics', () => {

    const renderFn = chat.slice(chat.indexOf('async function render('));
    assert.match(renderFn, /refreshChatUsage\(activeTask\|\|newestTask\|\|''\)/);
    assert.match(renderFn, /find\(t=>t\.task_id\)/);
    assert.match(renderFn, /void refreshChatUsage\(''\)/,
        'a new conversation must reset the meters rather than keep the last thread\'s');
});

test('§10 the composer names the working context as the Project (V2 audit #41)', () => {
    const project = readFileSync(join(src, 'project-tab.ts'), 'utf8');
    assert.match(project, /'Project: General chat'/);
    assert.match(project, /selectorBtn\.textContent='Project: '\+\(p\?p\.name:'General chat'\)/);
    assert.ok(!/'Working Directory: /.test(project),
        'a working directory is a filesystem path; "General chat" is not one');
});

test('§13 the stream stays reachable: jump-to-latest + contained code blocks', () => {

    assert.match(chat, /id="hc-jump-latest"/);
    assert.match(chat, /messages\.addEventListener\('scroll'/);
    assert.match(chatCss, /#hc-jump-latest\[hidden\]\{display:none!important\}/);

    const clarity = readFileSync(join(src, 'chat-clarity.css'), 'utf8');
    assert.match(clarity, /\.hc-body pre \{ max-width:100%; overflow-x:auto; \}/);
});

test('the persistent resource toolbar shares the action row with the model selector', () => {

    assert.match(chat, /id="hc-usage-chip" type="button" class="hc-metrics-toolbar"/);
    for (const id of ['hc-metric-context', 'hc-metric-tokens', 'hc-metric-cost', 'hc-metric-balance']) {
        assert.match(chat, new RegExp(`id="${id}"`), `${id} is part of the inline toolbar`);
    }

    assert.match(chatCss, /#hc-usage-chip\{display:inline-flex;align-items:center;max-width:none;padding:0;border:none;background:none/);
    assert.match(chatCss, /\.hc-metric-sep\{/);

    assert.match(chat, /usageChip\.onclick=/);
});

test('G2: the action row carries a Tools menu and a Mic control, keeping the model selector + usage metrics', () => {

    assert.match(chat, /id="hc-tools-button"/, 'Tools menu button present');
    assert.match(chat, /id="hc-mic"/, 'Mic control present');
    assert.match(chat, /id="hc-tools-popover"/, 'Tools menu popover present');

    assert.match(chat, /id="hc-model-button"/);
    assert.match(chat, /id="hc-usage-chip"/);

    assert.match(chat, /SpeechRecognition/, 'Web Speech dictation wired');

    assert.match(chatCss, /#hc-tools-popover\[hidden\]\{display:none!important\}/);
});

test('the model popover shows CLI-style price columns and never throws on a null price', () => {

    assert.match(chat, /In \$\/M/);
    assert.match(chat, /Out \$\/M/);
    assert.match(chat, /Cache \$\/M/);
    assert.match(chat, /class="hc-col hc-col-in"/);
    assert.match(chat, /class="hc-col hc-col-cache"/);

    assert.match(chat, /n\*1e6\)\.toFixed\(2\)/);


    assert.match(chat, /typeof pricing\.cache_read==='number'/);

    assert.match(chat, /modelPopover\.hidden=false;\s*modelButton\.setAttribute\('aria-expanded','true'\);\s*try\{renderModelPopover\(\)\}/);
});

test('balance resolves for the active provider and never fakes a zero', () => {

    assert.match(chat, /chatProvider\(\)\.value\|\|defaultChatModel\.provider/);

    assert.match(chat, /Balance not supported/);
    assert.match(chat, /Balance temporarily unavailable/);

    assert.match(chat, /void refreshChatBalance\(\);\}\}catch\(err\)/);
    assert.match(chat, /setInterval\(\(\)=>\{if\(!document\.hidden\)void refreshChatBalance\(\)\},60000\)/);
});

test('Chat and Projects are two equal, top-level workspaces — not nested', () => {
    const html = readFileSync(join(src, '..', 'index.html'), 'utf8');
    const convAt = html.indexOf('id="workspace-conversations"');
    const projAt = html.indexOf('id="workspace-projects"');
    assert.ok(convAt > 0 && projAt > convAt, 'Projects is its own workspace section');


    assert.ok(html.indexOf('</section>', convAt) < projAt,
        'Projects must NOT be nested inside the chat workspace');
    assert.match(html, /id="chat-focus-host"/, 'the chat host lives in the chat workspace');
    assert.match(html, /id="project-focus-host"/, 'the project host lives in its own workspace');
    const ns = readFileSync(join(src, 'navigation-state.ts'), 'utf8');
    assert.match(ns, /'conversations' \| 'projects'/, 'projects is a first-class workspace id');
    const main = readFileSync(join(src, 'main.v2.ts'), 'utf8');
    assert.match(main, /'conversations', 'projects'/, 'main.v2 routes the new workspace');
});

test('Projects is reachable from the shared navigation and owns its own state', () => {
    const html = readFileSync(join(src, '..', 'index.html'), 'utf8');
    assert.match(html, /data-workspace="projects"/, 'the nav rail carries Projects');
    assert.match(html, /id="header-project-open"/, 'the header carries a Projects shortcut');
    const ui = readFileSync(join(src, 'project-tab.ts'), 'utf8');


    assert.match(ui, /hermes:open-projects/, 'the project UI delegates navigation');
    assert.ok(!/chatHost\.hidden=/.test(ui), 'the IDE no longer hides a sibling chat host');
    const main = readFileSync(join(src, 'main.v2.ts'), 'utf8');
    assert.match(main, /addEventListener\('hermes:open-projects'/, 'navigation has exactly one owner');

    assert.match(ui, /hermes:workspace-shown/, 'the status row follows the active workspace');
    const projStart = html.indexOf('<section id="workspace-projects"');
    const projBody = html.slice(projStart, html.indexOf('</section>', projStart));
    assert.ok(!/workspace-heading|<h2/.test(projBody),
        'the Projects workspace carries no enclosing heading (brief §4)');
});

test('§7 the editor empty state is contextual, not one instruction line', () => {
    const ui = readFileSync(join(src, 'project-tab.ts'), 'utf8');
    assert.match(ui, /function renderStageEmpty\(\)/, 'the stage empty state is state-driven');
    assert.match(ui, /if\(!hasWorkspace\)/, 'no-workspace is distinguished from workspace-loaded');
    assert.match(ui, /'No workspace selected'/, 'the no-workspace state is named');
    assert.match(ui, /'No file open'/, 'the workspace-loaded state is named');
    assert.match(ui, /id='hc415-empty-open'/, 'the no-workspace state offers a door, not a dead end');

    assert.ok(!/stageEmpty\.textContent=/.test(ui),
        'the static paragraph is gone — the state is rendered, not hard-coded');
    assert.match(ui, /renderStageEmpty\(\);/, 'the state is rendered on selection change');
  });

test('mid-turn trace re-reads rebuild ONCE, then update in place', () => {

  assert.match(chat, /flowSource/, 'the renderer tracks what the step list came from');
  assert.match(chat, /if\(redraw&&flowSource!=='read'\)/,
      'the rebuild is conditional on the list not already being a transcript read');
  assert.ok(!/if\(redraw\)\{box\.replaceChildren/.test(chat),
      'the unconditional rebuild is gone');
});

test('the live bubble does not repeat reasoning the trace already shows', () => {

  assert.match(chat, /function liveBubbleText/);
  assert.match(chat, /function paintLiveBubble/);
  assert.match(chat, /liveText\+=delta;paintLiveBubble\(taskId\)/,
      'every delta repaints through the trimming path');
  assert.match(chat, /paintLiveBubble\(taskId\);?\}/,
      'a landed transcript read repaints the bubble immediately');
});

test('the chat reuses the ONE event stream and never replays history as live', () => {

  assert.match(chat, /addEventListener\('hermes:event'/, 'the chat subscribes to the shared fan-out');
  assert.match(chat, /if\(!e\|\|e\.historical\)return/, 'replayed history is never rendered as live');
  assert.ok(!/new WebSocket\(/.test(chat), 'the chat opens no socket of its own');

  assert.match(chat, /e\.sequence<=lastSeq\)return/, 'duplicate/replayed sequences are dropped');
});

test('finishing a turn must not force the scroll position', () => {

  const start = chat.indexOf('async function renderFinished');
  assert.ok(start > -1, 'renderFinished exists');
  const body = chat.slice(start, chat.indexOf('\n}', start));
  assert.ok(!/render\(true\)/.test(body),
      'renderFinished must not force the bottom — it yanks the reader');
  assert.match(body, /await render\(\)/);

  assert.match(chat, /const topBefore=messages\.scrollTop/);
  assert.match(chat, /if\(follow\)\{messages\.scrollTop=messages\.scrollHeight;return;\}/);
});

test('the message list scrolls instantly; only "jump to latest" animates', () => {

  const start = chatCss.indexOf('#hc-messages{');
  assert.ok(start > -1, 'the #hc-messages rule exists');
  const body = chatCss.slice(start, chatCss.indexOf('}', start));
  assert.match(body, /scroll-behavior:auto/, 'the message list must scroll instantly');
  assert.ok(!/scroll-behavior:smooth/.test(body),
      'no smooth scrolling on the message list — it is scrolled programmatically');
  assert.match(chat, /scrollTo\(\{top:messages\.scrollHeight,behavior:'smooth'\}\)/,
      'the explicit jump to latest keeps its smooth animation');
});

test('a thread rebuild must not let each bubble scroll the reader down', () => {

  assert.match(chat, /let rebuildingThread=false/);
  assert.match(chat, /const stick=!rebuildingThread&&followBottom\(\)/);
  assert.match(chat, /rebuildingThread=true;[\s\S]{0,140}finally\{rebuildingThread=false;\}/,
      'the flag is set around the rebuild loop and always cleared');
});

test('a rebuild re-finds the reader\'s content instead of restoring a pixel offset', () => {

  assert.match(chat, /function scrollAnchor\(\):ScrollAnchor\|null/);
  assert.match(chat, /function applyAnchor\(a:ScrollAnchor\|null\):boolean/);
  assert.match(chat, /const anchor=scrollAnchor\(\)/);
  assert.match(chat, /if\(!applyAnchor\(anchor\)\)messages\.scrollTop=topBefore/);
  assert.ok(!/messages\.scrollTop=follow\?messages\.scrollHeight:topBefore/.test(chat),
      'the raw pixel-offset restore must be gone');
});

test('reasoning is re-read promptly, because the live stream never labels it', () => {

  assert.match(chat, /if\(now-traceReadAt<3000\)return/);
  assert.ok(!/now-traceReadAt<15000/.test(chat), 'the 15s reasoning gate must be gone');
});

test('a trace re-read must never empty its box', () => {

  assert.ok(!/box\.replaceChildren\(\)/.test(chat), 'the trace box must never be emptied');
  assert.match(chat, /flowEls\.forEach\(\(el,i\)=>\{if\(i>=t\.steps\.length\)/,
      'surplus trace rows are removed individually instead');
  assert.match(chat, /if\(redraw&&flowSource!=='read'\)flowSource='read'/);
});

test('re-asserting the chat must not force the reader to the bottom', () => {

  assert.match(chat, /let hcRenderedThread=''/);
  assert.match(chat, /const threadChanged=thread!==hcRenderedThread/);
  assert.match(chat, /const follow=\(forceBottom&&threadChanged\)\|\|followBottom\(\)/);
  assert.match(chat, /messages\.replaceChildren\(\);[\s\S]{0,200}hcRenderedThread=thread;/);
});

test('a trace update puts a scrolled-up reader back on their own content', () => {

  assert.match(chat, /const keepAnchor=followBottom\(\)\?null:scrollAnchor\(\)/);
  assert.match(chat, /if\(keepAnchor\)applyAnchor\(keepAnchor\);else messages\.scrollTop=messages\.scrollHeight;/);
});

test('the message list must opt OUT of the browser\'s scroll anchoring', () => {

  const start = chatCss.indexOf('#hc-messages{');
  const body = chatCss.slice(start, chatCss.indexOf('}', start));
  assert.match(body, /overflow-anchor:none/,
      'the app owns the scroll position; the browser must not drag it');
});

test('a rebuild must set the scroll position synchronously, not only in a rAF', () => {

  const s = chat.indexOf('async function render(');
  const body = chat.slice(s, chat.indexOf('const threadTitles', s));
  assert.match(body, /if\(follow\)messages\.scrollTop=messages\.scrollHeight;\s*\n\s*else if\(!applyAnchor\(anchor\)\)messages\.scrollTop=topBefore;/,
      'the position is applied synchronously after the rebuild');
  assert.match(body, /restore\(\);/);
});

