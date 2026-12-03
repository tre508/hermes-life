/** Hermesha chat — canonical conversation surface. ChatGPT-style visual layer:
 *  ./chat-gpt.css loads after hermes-chat.css and re-skins every surface below
 *  without touching behaviour. */
import './hermes-chat.css';
import './chat-upgrade.css';
import './chat-clarity.css';
// ChatGPT-style visual layer: loaded LAST so it wins the cascade over every
// older chat stylesheet without touching behaviour.
import './chat-gpt.css';
import { renderHermesMarkdown } from './chat-markdown';
import { initChatAttach, chatAttachmentBlock, clearChatAttachments } from './chat-attach';
import { gateLogout, gateRegisterPasskey } from './gate';
import { groupThreads } from './thread-groups';
import { toolAction, resultSummary, hasMoreDetail, formatDuration } from './trace-format';
// D7 (review.md): the chat composer joins the ONE draft ledger conv-composer
// already implements — a half-typed message survives conversation switches and
// reloads, and clears only after the backend acknowledges the send.
import { readDraft, writeDraft, clearDraft } from './conv-composer';

type Turn={id:number;role:'user'|'assistant';content:string;created_at:string;task_id:string|null};
type Conversation={id:string;title:string;updated_at:string};
type Task={id:string;state:string;result?:string;error?:string};
type Evt={sequence:number;task_id:string|null;type:string;payload:Record<string,unknown>;timestamp:string};
const stored='hermes-life-chat-conversation';
let conversationId=localStorage.getItem(stored)||'';
let pendingRevision:{id:number;content:string}|null=null;
let activeTask='';let activeState='idle';let lastSeq=0;
// PHASE47_STREAMING: incremental assistant output is never inserted into durable history.
let liveTask='';let liveText='';let liveBubble:HTMLElement|null=null;

const root=document.createElement('div');root.id='hermes-chat-root';
root.innerHTML=`<section id="hc-panel" role="region" aria-label="Hermes conversation">
 <aside id="hc-thread-sidebar" aria-label="Conversation history">
  <div class="hc-thread-head"><strong>Conversations</strong><button id="hc-sidebar-collapse" type="button" title="Collapse the conversation history" aria-label="Collapse the conversation history" aria-pressed="false"><span aria-hidden="true">⇤</span></button><button id="hc-new" type="button" title="Start a new conversation"><span aria-hidden="true">＋</span> New chat</button></div>
  <input id="hc-thread-filter" type="search" placeholder="Search threads" aria-label="Search conversations" autocomplete="off">
  <nav id="hc-threads" aria-label="Previous conversations"></nav>
 </aside>
 <div class="hc-main">
 <header class="hc-head"><button id="hc-sidebar-expand" type="button" title="Show the conversation history" aria-label="Show the conversation history"><span aria-hidden="true">☰</span></button><div class="hc-brand"><span class="hc-logo" aria-hidden="true">✦</span><div class="hc-brand-copy"><strong id="hc-thread-title">New conversation</strong><small id="hc-state">Hermesha · connected</small></div></div><span class="hc-actions" aria-hidden="true"></span></header>
 <main id="hc-messages" aria-live="polite"><div class="hc-empty">What can I help you with?<br><span>Messages, tasks and hosted files share the same thread.</span></div><button id="hc-jump-latest" type="button" title="Jump to the latest messages" hidden>↓ Latest</button></main>
 <div id="hc-progress" hidden><span id="hc-progress-label">Hermes is working…</span><button id="hc-details">Activity ▾</button><button id="hc-stop" type="button" title="Stop current task">Stop</button></div>
 <div id="hc-events" hidden></div>
 <div id="hc-feedback" role="status"></div>
 <form id="hc-form"><div class="hc-composer-box"><div id="hc-attach-chips" class="hc-attach-chips" hidden></div><textarea id="hc-input" rows="1" placeholder="Ask Hermes anything…" aria-label="Message Hermesha"></textarea><div class="hc-composer-tools"><button id="hc-attach" type="button" title="Attach files, folders, images or a URL to this message"><span aria-hidden="true">＋</span> Attach</button></div><div class="hc-composer-actions"><button id="hc-tools-button" type="button" aria-haspopup="dialog" aria-expanded="false" title="Message tools — file access mode for attachments"><span class="hc-tools-label">Tools</span><span class="hc-caret" aria-hidden="true"> ▾</span></button><button id="hc-model-button" type="button" aria-haspopup="dialog" aria-expanded="false" title="Change the chat model — provider and catalogue inside"><span id="hc-model-button-label">Worker default</span><span class="hc-caret" aria-hidden="true"> ▾</span></button><button id="hc-mic" type="button" title="Dictate your message with the microphone"><span aria-hidden="true">🎤</span> Mic</button><button id="hc-send" type="submit" title="Send message (Enter) · Shift+Enter adds a new line"><span aria-hidden="true">➤</span> Send</button></div><div id="hc-tools-popover" class="hc-popover" hidden role="dialog" aria-label="Message tools"></div></div><div id="hc-telemetry" class="hc-telemetry-strip"><button id="hc-usage-chip" type="button" class="hc-metrics-toolbar" aria-haspopup="dialog" aria-expanded="false" title="Live model usage — click for the detail panel"><span class="hc-metric hc-metric-context" id="hc-metric-context">Context: —</span><span class="hc-metric-sep" aria-hidden="true">|</span><span class="hc-metric hc-metric-tokens" id="hc-metric-tokens">Tokens: —</span><span class="hc-metric-sep" aria-hidden="true">|</span><span class="hc-metric hc-metric-cost" id="hc-metric-cost">Cost: —</span><span class="hc-metric-sep" aria-hidden="true">|</span><span class="hc-metric hc-metric-balance" id="hc-metric-balance">Balance: —</span></button></div></form>
 </div>
</section>`;
/* Chat audit §8: the floating assistant is RETIRED. There is exactly ONE chat
   presentation — the full-page Conversations workspace — so the single chat
   root mounts straight into #chat-focus-host and never moves again. The
   workspace's own hidden state governs when it is on screen; there is no
   launcher to reveal it and no Close to hide it, so the workspace can never
   become a dead end (the failure mode the old toggle/Close pair created). */
root.classList.add('in-focus-host');
(document.getElementById('chat-focus-host')||document.body).append(root);
const el=(id:string)=>document.getElementById(id)!;
const panel=el('hc-panel'),messages=el('hc-messages'),feedback=el('hc-feedback');

// HL-CHAT-002B: visual roles are based on actual event provenance.
// Do not infer private model thoughts from ordinary assistant text.
function makeHermeshaLabel(kind:'response'|'thought'):HTMLElement {
 const label=document.createElement('div');
 label.className='hc-message-role hc-message-role--'+kind;
 const icon=document.createElement('span');icon.setAttribute('aria-hidden','true');
 icon.textContent=kind==='thought'?'💭':'✨';
 const name=document.createElement('strong');
 name.textContent=kind==='thought'?"Hermesha's Thoughts":"Hermesha's Response";
 label.append(icon,name); return label;
}
// PHASE49_TRACE: ChatGPT-style reasoning/tool traces. Transient stream DOM is
// presentation only (PHASE47 rule: never durable history); the trace content
// is kept per task in-memory so render() can re-attach it under the finished
// assistant turn. A reload clears the live capture — but the CLI session store
// records every step, so /api/chat/trace rehydrates finished turns from there.
type TraceEntry={kind:'tool';label:string;args:unknown;result?:string;startedAt:number;ms?:number};
type TraceStep={kind:'thought';text:string}|{kind:'text';text:string}|TraceEntry;
// Reasoning interleaves: the CLI shows a thinking block, then the call it produced,
// then the next block. Consecutive reasoning deltas merge into the open thought
// block; a tool call closes it and the next delta starts a new one.
const traces=new Map<string,{steps:TraceStep[];open:boolean}>();
function traceOf(taskId:string){let t=traces.get(taskId);if(!t){t={steps:[],open:true};traces.set(taskId,t);if(traces.size>30){const oldest=traces.keys().next().value;if(oldest)traces.delete(oldest);}}return t;}
function toolName(p:Record<string,unknown>):string{return String(p.tool??p.name??p.function_name??'tool');}
/** The tool's ARGUMENTS stay structured; they are turned into a readable
 *  statement at render time (trace-format.toolAction) instead of being
 *  serialised here as the JSON blob the transcript used to show. */
function toolArgs(p:Record<string,unknown>):unknown{return p.arguments??p.input??p.args??p.params??null;}
function toolResultRaw(p:Record<string,unknown>):string{const raw=p.text??p.output??p.result??p.content??p;const s=typeof raw==='string'?raw:JSON.stringify(raw);return s||'';}
/* In-flow trace (the CLI transcript's shape): each reasoning block and tool
   call is its OWN element inside the message flow, appended as it arrives and
   updated in place. Nothing accumulates in a block at the bottom — the thread
   reads like the CLI: thought, call, call, narration, answer. */
let flowEls=new Map<number,HTMLElement>();let flowTask='';let flowBox:HTMLElement|null=null;
/* What the currently-rendered step list came FROM. The live capture and a
   transcript read are DIFFERENT lists — the read interleaves the reasoning the
   worker never labels — so the first read has to rebuild the box. Every read
   after that is a superset of the previous one, so it updates in place. */
let flowSource:'live'|'read'='live';
function clearFlow(){flowEls.clear();flowTask='';flowBox=null;flowSource='live';}
/* The live trace lives in ONE wrapper placed immediately before the answer
   bubble (or at the end while the answer has not started). A wrapper — rather
   than elements appended straight into the thread — is what lets the trace be
   REPLACED wholesale: the worker's stream carries tool activity and answer text
   but does NOT label its reasoning, so the live capture is a wall of tool rows.
   The CLI store has the interleaved transcript, and re-reading it means
   swapping the whole trace, not patching it step by step. */
function ensureFlowBox():HTMLElement{
 if(flowBox&&flowBox.isConnected)return flowBox;
 flowBox=document.createElement('div');flowBox.className='hc-trace-flow';
 const anchor=liveBubble&&liveBubble.isConnected?liveBubble:null;
 if(anchor)anchor.before(flowBox);else messages.append(flowBox);
 return flowBox;
}
function traceSummary(t:{steps:TraceStep[];open:boolean}):string{
 const tools=t.steps.filter((s):s is TraceEntry=>s.kind==='tool');
 const n=tools.length;
 const lastTool=tools[n-1];
 const last=lastTool?toolAction(lastTool.label,lastTool.args).text:'';
 const thought=t.steps.some(s=>s.kind==='thought');
 return thought&&!n?'💭 Thinking…':last?`Working — ${last}${n>1?` · ${n} steps`:''}`:'💭 Reasoning & tool activity';
}
/* Chat audit §15 / PHASE49_TRACE: one readable STATEMENT per tool call, the way
   the Hermes CLI prints it — `$ cd /x && ls`, `read hermes_life/app.py` — with a
   summarised result line and the full output behind a disclosure. The wire
   payload is never shown raw: it is the event format, not something a person
   reads. */
/* One in-flow element per step. Live sync updates existing elements in place
   (a tool row gains its ✓ and result when the result event lands; a thought
   block grows as deltas stream). Done re-attach builds a fresh fragment —
   those steps are final and go straight into the thread after their turn. */
function renderTraceInto(host:HTMLElement,t:{steps:TraceStep[]},live:boolean):void{
 // Numbered continuously across the whole turn — a thought block does NOT
 // restart the count. Restarting per block made every row read "1." in the
 // common case (one call, think, one call), which looks broken.
 let toolIdx=0;
 t.steps.forEach((step,i)=>{
  // Skip rows whose step did not change since the last pass. A redraw runs every ~3s
  // during a run; re-writing every row (each thought re-renders its markdown) is the
  // steady churn in the thread. The signature includes the tool number, so a shifted
  // numbering still rewrites the row.
  const sig=JSON.stringify([step,step.kind==='tool'?toolIdx+1:0]);
  const prev=flowEls.get(i);
  if(prev&&prev.isConnected&&prev.dataset.sig===sig){if(step.kind==='tool')toolIdx++;return;}
  if(step.kind==='thought'){
   let d=flowEls.get(i) as HTMLDetailsElement|null;
   if(!d||!d.isConnected||!d.classList.contains('hc-trace-thought')){
    const stick=followBottom();
    d=document.createElement('details');d.className='hc-trace-thought';d.open=true;
    host.append(d);flowEls.set(i,d);
    if(stick)messages.scrollTop=messages.scrollHeight;
   }
   let s=d.querySelector('summary') as HTMLElement|null;
   if(!s){s=document.createElement('summary');d.prepend(s);}
   s.textContent='💭 '+step.text.split('\n')[0].slice(0,90)+(step.text.length>90?'…':'');
   let b=d.querySelector('.hc-body') as HTMLElement|null;
   if(!b){b=document.createElement('div');b.className='hc-body';d.append(b);}
   renderHermesMarkdown(b,step.text);
   d.dataset.sig=sig;
   return;
  }
  if(step.kind==='text'){
   // Mid-turn narration the CLI spoke between calls — muted, not a bubble.
   let n=flowEls.get(i);
   if(!n||!n.isConnected||n.className!=='hc-trace-note'){n=document.createElement('div');n.className='hc-trace-note';host.append(n);flowEls.set(i,n);}
   n.textContent=step.text;n.dataset.sig=sig;return;
  }
  // Tool step: one row. No call numbering — ChatGPT-style rows are identified
  // by their action name, not an index (user brief, 2026-12-03).
  toolIdx++;
  const act=toolAction(step.label,step.args);
  let row=flowEls.get(i);
  if(!row||!row.isConnected||row.className!=='hc-tool'){
   const stick=followBottom();
   row=document.createElement('div');row.className='hc-tool';
   const line=document.createElement('div');line.className='hc-tool-line';
   const status=document.createElement('span');status.className='hc-tool-status hc-tool-live';status.textContent='●';
   const pill=document.createElement('span');pill.className='hc-tool-name';pill.textContent=act.name;
   const cmd=document.createElement('code');cmd.className='hc-tool-cmd';cmd.textContent=act.text;
   line.append(status,pill,cmd);row.append(line);
   host.append(row);flowEls.set(i,row);
   if(stick)messages.scrollTop=messages.scrollHeight;
  }
  const line=row.querySelector('.hc-tool-line')!;
  const status=line.querySelector('.hc-tool-status')!;
  status.className='hc-tool-status'+(step.ms===undefined?' hc-tool-live':'');
  status.textContent=step.ms===undefined?'●':'✓';
  row.querySelector('.hc-tool-name')!.textContent=act.name;
  row.querySelector('.hc-tool-cmd')!.textContent=act.text;
  let ms=line.querySelector('.hc-tool-ms');
  if(step.ms!==undefined){if(!ms){ms=document.createElement('span');ms.className='hc-tool-ms';line.append(ms);}ms.textContent=formatDuration(step.ms);}
  else ms?.remove();
  const summary=step.result?resultSummary(step.result):null;
  let out=row.querySelector('.hc-tool-out');
  if(summary){
   if(!out){out=document.createElement('div');row.append(out);}
   out.className='hc-tool-out'+(summary.startsWith('failed · ')?' hc-tool-failed':'');
   out.textContent='→ '+summary;
  }else out?.remove();
  let more=row.querySelector('.hc-tool-more');
  if(step.result&&hasMoreDetail(step.result)){
   if(!more){more=document.createElement('details');more.className='hc-tool-more';const s2=document.createElement('summary');s2.textContent='output';const pre=document.createElement('pre');pre.className='hc-tool-result';more.append(s2,pre);row.append(more);}
   (more.querySelector('pre') as HTMLElement).textContent=step.result;
  }else more?.remove();
  row.dataset.sig=sig;
 });
}
/** A finished turn's trace as a detached fragment for insertion after its
    bubble in the thread. Fresh elements — these steps are final. */
function traceFragment(t:{steps:TraceStep[]}):DocumentFragment{
 const saved=new Map(flowEls);flowEls=new Map();
 const box=document.createElement('div');
 renderTraceInto(box,t,false);
 const frag=document.createDocumentFragment();
 while(box.firstChild)frag.append(box.firstChild);
 flowEls=saved;
 return frag;
}
function refreshTrace(taskId:string,redraw=false):void{
 const t=traceOf(taskId);
 if(flowTask!==taskId){flowEls.clear();flowTask=taskId;flowSource='live';}
 const box=ensureFlowBox();
 // Capture the reader's content BEFORE touching the box. Nothing in the app
 // assigns the bottom here — measured, the only large scrollTop assignment was
 // the reader's own — yet the view jumped 20,000px to the bottom when the trace
 // grew: the browser's scroll anchoring moves the scroll when content above the
 // anchor changes size, and a rehydrated trace adds thousands of px. So if the
 // reader is NOT at the bottom, put them back on their own content afterwards.
 const keepAnchor=followBottom()?null:scrollAnchor();
 // A re-hydrated trace REPLACES the live capture ONCE: the steps are a
 // different list (the reasoning the stream never labelled), so patching
 // element by element against the live capture would leave stale rows behind.
 // BUT never destroy the box to do it: emptying it collapses the content above
 // the reader, the browser cannot anchor across destroyed nodes, and the scroll
 // position is thrown — that is the "it scrolls to the top of the convo when it
 // finishes" report, and it gets worse the longer the thread because there is
 // more above the reader to collapse. Reconcile in place instead and let the
 // surplus-row cleanup below drop anything the shorter list no longer wants.
 if(redraw&&flowSource!=='read')flowSource='read';
 renderTraceInto(box,t,true);
 // The transcript list and the live capture differ in length; drop any rows
 // left past the end of the new list. Done AFTER the pass so the box is never
 // empty, and in-place row rebuilds (a thought becoming a tool row) are already
 // handled inside renderTraceInto.
 flowEls.forEach((el,i)=>{if(i>=t.steps.length){el.remove();flowEls.delete(i);}});
 if(keepAnchor)applyAnchor(keepAnchor);else messages.scrollTop=messages.scrollHeight;
 // The progress line says what is happening right now, not just "working".
 // Turn awareness (user brief, 2026-12-03): after a tool result the model is
 // thinking about its next move — that dead air is provider TTFT, so name it:
 // "Turn N · thinking" instead of an undifferentiated working label.
 const label=el('hc-progress-label');
 if(label&&!el('hc-progress').hidden){
   const toolsN=t.steps.filter(s=>s.kind==='tool').length;
   const last=t.steps[t.steps.length-1];
   let prefix='';
   if(last&&last.kind==='tool'){
     prefix=last.result===undefined?'running tool — ':`Turn ${toolsN+1} · thinking — `;
   }else if(last&&last.kind==='thought'&&toolsN){
     prefix=`Turn ${toolsN+1} · thinking — `;
   }
   label.textContent=prefix+traceSummary(t);
 }
}
function showExplicitThought(taskId:string,delta:string):void {
 if(taskId!==activeTask||!delta)return;
 const t=traceOf(taskId);
 const last=t.steps[t.steps.length-1];
 // Interleave (the CLI's shape): consecutive deltas extend the open thought
 // block; after a tool call the next delta starts a NEW block before it.
 // The CLI shows the model's extended thinking as full prose; the rolling
 // window threw that away. Keep the start, cap at a runaway guard only.
 if(last&&last.kind==='thought')last.text=(last.text+delta).slice(0,200000);
 else t.steps.push({kind:'thought',text:delta.slice(0,200000)});
 if(t.steps.length>400)t.steps.splice(0,t.steps.length-400);
 refreshTrace(taskId);
}
/** Durable traces: a finished turn whose live capture is gone (reload, other
 *  device) gets its steps back from the CLI session store via the backend —
 *  the same interleaved shape, so reasoning still sits between the calls. */
function hydrateTrace(taskId:string,force=false,rerender=true):void{
 void hydrateTraceNow(taskId,force,rerender);
}
/** Same read, awaitable — so a caller can fill the trace BEFORE it renders
 *  instead of rendering and then rendering again when the trace lands. */
function hydrateTraceNow(taskId:string,force=false,rerender=true):Promise<void>{
 const live=traces.get(taskId);
 if(live&&!force)return Promise.resolve(); // one fetch per task per page load unless explicitly refreshed
 const placeholder:{steps:TraceStep[];open:boolean}={steps:[],open:false};
 traces.set(taskId,placeholder);
 // The live capture stays the fallback: if the store has nothing yet (the turn
 // has not written its transcript, or the read fails) we must not blank a trace
 // that is already on screen.
 const restore=()=>{if(live&&!placeholder.steps.length&&traces.get(taskId)===placeholder)traces.set(taskId,live);};
 return fetch('/api/chat/trace/'+encodeURIComponent(taskId))
  .then(r=>r.ok?r.json():null)
  .then((data:{steps?:unknown}|null)=>{
   if(!data||!Array.isArray(data.steps)){restore();return;}
   const steps:TraceStep[]=[];
   for(const raw of data.steps as Array<Record<string,unknown>>){
    if(raw.kind==='thought'&&typeof raw.text==='string'&&raw.text.trim())steps.push({kind:'thought',text:raw.text});
    else if(raw.kind==='text'&&typeof raw.text==='string'&&raw.text.trim())steps.push({kind:'text',text:raw.text});
    else if(raw.kind==='tool')steps.push({kind:'tool',label:String(raw.label||'tool'),args:raw.args??null,
     result:typeof raw.result==='string'?raw.result:undefined,startedAt:0,
     ms:typeof raw.ms==='number'&&raw.ms>0?raw.ms:undefined});
   }
   if(!steps.length){restore();return;}
   placeholder.steps=steps;
   // The 3s poll re-reads the same steps most ticks; a redraw then is pure churn.
   if(live&&JSON.stringify(live.steps)===JSON.stringify(steps)){placeholder.open=live.open;return;}
   // A live turn redraws its own trace in place (the wrapper sits before the
   // answer bubble); a finished thread is redrawn whole — unless the caller is
   // about to render anyway, in which case a second render here is pure churn.
   if(activeTask===taskId){refreshTrace(taskId,true);paintLiveBubble(taskId);}
   else if(!activeTask&&rerender)void render();
  })
  .catch(restore);
}
function hasExplicitThoughtMarker(payload:Record<string,unknown>):boolean {
 // Only explicit public runtime annotations qualify, never guessed from prose.
 const marker=String(payload.channel??payload.content_type??payload.message_type??'').toLowerCase();
 return ['thought','thinking','reasoning','analysis','commentary'].includes(marker);
}


// HL-CHAT-002: provider/model choice is a per-turn override, not a global worker mutation.
// V2 chat audit §3/#13/#14/#17/#18: the composer is THREE areas — text entry, a tools
// row, an action row. Model configuration and usage detail live behind compact
// controls on the action row; the dashboard rows are gone. The <select>s stay in the
// DOM as hidden state holders (the phase412 picker pattern) so every change-handler
// and persistence path keeps working untouched.
const modelBar=document.createElement('div'); modelBar.id='hc-model-controls'; modelBar.hidden=true;
modelBar.innerHTML=`<label class="hc-hidden-control">Provider <select id="hc-provider" aria-label="Chat provider" tabindex="-1"><option value="">Default</option></select></label>
<label class="hc-hidden-control">Model <select id="hc-model" aria-label="Chat model" tabindex="-1"><option value="">Worker default</option></select></label>`;
const composerBox=panel.querySelector('.hc-composer-box')!;
composerBox.append(modelBar);

// The persistent resource toolbar lives inside #hc-usage-chip in the composer
// MARKUP (hermes-chat.ts panel template): Model/provider is the #hc-model-button
// beside it, then Context | Tokens | Cost | Balance on the SAME action row, so
// the user never opens a popover for the basics. Clicking it opens the detail
// panel (#hc-usage-popover, created below).

// ONE model selector (audit #13): provider, catalogue and context windows behind a
// single control. Pricing appears only when the catalogue reports it — never invented.
const modelPopover=document.createElement('div');modelPopover.id='hc-model-popover';modelPopover.hidden=true;modelPopover.setAttribute('role','dialog');modelPopover.setAttribute('aria-label','Chat model selection');
composerBox.append(modelPopover);
const retryModels=document.createElement('button');retryModels.type='button';retryModels.id='hc-retry-models';retryModels.textContent='↻ Reload catalogue';retryModels.title='Reload provider and model catalog';modelPopover.append(retryModels);
retryModels.onclick=()=>void initializeChatModels();

// The usage popover (audit #14/#15/#16): detailed breakdown behind the metrics toolbar.
// Same records, same element ids, new home.
const usagePopover=document.createElement('div');usagePopover.id='hc-usage-popover';usagePopover.hidden=true;usagePopover.setAttribute('role','dialog');usagePopover.setAttribute('aria-label','Usage details');
usagePopover.innerHTML=`<div class="hc-usage-meter"><span class="hc-metric" id="hc-context-label">Context: unavailable</span><progress id="hc-context-bar" max="100" value="0" hidden></progress></div>
<div class="hc-usage-grid"><span class="hc-metric" id="hc-tokens-label" title="Input + output tokens of the most recent request">Tokens: unavailable</span><span class="hc-metric" id="hc-cost-label">Cost: unavailable</span><span class="hc-metric" id="hc-balance-label">Balance: unavailable</span></div>
<div class="hc-context-details" id="hc-context-details">
<div class="hc-context-details-row"><span>Component</span><span>Tokens</span></div>
<div class="hc-context-details-row"><span>System instructions</span><span class="hc-unavailable">unavailable</span></div>
<div class="hc-context-details-row"><span>Conversation history</span><span class="hc-unavailable">unavailable</span></div>
<div class="hc-context-details-row"><span>Retrieved memory</span><span class="hc-unavailable">unavailable</span></div>
<div class="hc-context-details-row"><span>Project knowledge</span><span class="hc-unavailable">unavailable</span></div>
<div class="hc-context-details-row"><span>Tool content</span><span class="hc-unavailable">unavailable</span></div>
<div class="hc-context-details-row hc-context-details-note">The runtime does not report a per-component breakdown; only the measured total above is shown.</div>
</div>`;
composerBox.append(usagePopover);
type ChatModel={provider:string;model:string;label:string;context_window:number|null;pricing?:{prompt:number;completion:number;cache_read?:number|null;cache_write?:number|null}};
let allowedChatModels:ChatModel[]=[];
let defaultChatModel:{provider:string|null;model:string|null}={provider:null,model:null};
const chatProvider=()=>el('hc-provider') as HTMLSelectElement;
const chatModel=()=>el('hc-model') as HTMLSelectElement;
function chatModelSelection():{provider?:string;model?:string}{
 const provider=chatProvider().value,model=chatModel().value;
 return provider&&model?{provider,model}:{};
}
// HL-CHAT-004: selection belongs to the conversation; different conversations may use different models.
function chatSelKey(kind:'provider'|'model'){return conversationId?`hl-chat-${kind}:${conversationId}`:`hl-chat-${kind}`;}
function saveChatSelection(){
 localStorage.setItem('hl-chat-provider',chatProvider().value);
 localStorage.setItem('hl-chat-model',chatModel().value);
 if(conversationId){localStorage.setItem(chatSelKey('provider'),chatProvider().value);localStorage.setItem(chatSelKey('model'),chatModel().value);}
}
function restoreChatSelection(){
 const scopedP=conversationId?localStorage.getItem(chatSelKey('provider')):null;
 const scopedM=conversationId?localStorage.getItem(chatSelKey('model')):null;
 const p=scopedP??localStorage.getItem('hl-chat-provider')??'';
 const m=scopedM??localStorage.getItem('hl-chat-model')??'';
 if(p&&Array.from(chatProvider().options).some(x=>x.value===p))chatProvider().value=p;
 refreshModelChoices();
 if(m&&Array.from(chatModel().options).some(x=>x.value===m))chatModel().value=m;
}
// HL-CHAT-004: compact token formatting (42.8K), exactly like the spec's example.
function fmtTokens(n:number){return n>=1000?(n/1000).toFixed(1).replace(/\.0$/,'')+'K':String(n);}
// The provider publishes PER-TOKEN rates (3e-06); the CLI shows USD per MILLION
// tokens ($3.00), so the value is scaled ×1e6 here. Never invents a price: a
// non-number (null for cache-less models) renders as an em dash.
function fmtPricePerMillion(n:number){return typeof n==='number'&&Number.isFinite(n)?'$'+(n*1e6).toFixed(2):'—';}
function refreshModelChoices(){
 const provider=chatProvider().value,previous=chatModel().value;
 // Rebuild only when the list actually changed: this runs on every thread restore, and
 // replacing an identical <select> is pure DOM churn.
 const wanted=[{value:'',label:'Worker default'},...allowedChatModels.filter(x=>x.provider===provider).map(c=>({value:c.model,label:c.label}))];
 const current=Array.from(chatModel().options).map(o=>({value:o.value,label:o.textContent??''}));
 if(JSON.stringify(current)!==JSON.stringify(wanted)){
   chatModel().replaceChildren();
   for(const w of wanted){const option=document.createElement('option');option.value=w.value;option.textContent=w.label;chatModel().append(option);}
 }
 if(Array.from(chatModel().options).some(x=>x.value===previous))chatModel().value=previous;
 chatModel().disabled=!provider;
 updateModelButtonLabel();
 void refreshChatBalance();
}
async function initializeChatModels(){
 try{
   const data=await request<{models:ChatModel[];default:{provider:string|null;model:string|null}}>('/api/chat/models');
   chatProvider().replaceChildren(new Option('Default',''));
   allowedChatModels=data.models||[];
   defaultChatModel=data.default||{provider:null,model:null};
   el('hc-context-label').textContent=allowedChatModels.length?'Context: unavailable':'No models configured · backend HERMES_LIFE_CHAT_MODELS';
   const providers=[...new Set(allowedChatModels.map(x=>x.provider))];
   for(const provider of providers){const option=document.createElement('option');option.value=provider;option.textContent=provider;chatProvider().append(option);}
   restoreChatSelection();
   chatProvider().onchange=()=>{saveChatSelection();localStorage.removeItem('hl-chat-model');refreshModelChoices();};
   chatModel().onchange=()=>{saveChatSelection();void refreshChatBalance();};
 }catch(err){el('hc-context-label').textContent='Model API error: '+String(err).slice(0,100);}
}
// V2 audit #13: the model button shows the ACTIVE model; the popover groups the real
// catalogue by provider with each model's context window. "Worker default" clears the
// override — the same state the hidden selects hold.
function updateModelButtonLabel(){
 const option=chatModel().selectedOptions[0];
 const explicit=!!(option&&option.value);
 const label=explicit?(option!.textContent||'Worker default'):'Worker default';
 el('hc-model-button-label').textContent=label;
 // "Worker default" must name the EFFECTIVE model wherever it is known — the
 // button tooltip carries it (the button itself stays short).
 const btn=el('hc-model-button');
 if(btn){
   if(explicit){
     btn.title='Selected model: '+label;
   }else{
     const def=defaultChatModel;
     btn.title=def.model
       ?'Worker default — resolved to '+def.provider+'/'+def.model
       :'Worker default model (not yet resolved)';
   }
 }
}
function renderModelPopover(){
 modelPopover.replaceChildren();
 // Search input
 const search=document.createElement('input');
 search.type='search';
 search.placeholder='Search models…';
 search.className='hc-model-search';
 search.setAttribute('aria-label','Filter models by name or provider');
 modelPopover.append(search);
 // "Worker default" row
 const none=document.createElement('button');none.type='button';none.className='hc-popover-model';
 const def=defaultChatModel;
 if(def.model){
   none.innerHTML=`<span class="hc-popover-model-name">Worker default</span><span class="hc-popover-model-meta">${def.provider}/${def.model}</span>`;
 }else{
   none.textContent='Worker default — no override';
 }
 if(!chatModel().value)none.classList.add('hc-popover-selected');
 none.onclick=()=>{chatProvider().value='';chatModel().value='';saveChatSelection();refreshModelChoices();updateModelButtonLabel();closePopovers();};
 modelPopover.append(none);
 const providers=[...new Set(allowedChatModels.map(x=>x.provider))];
 if(!providers.length){
   const note=document.createElement('p');note.className='hc-popover-empty';
   note.textContent='No models configured · backend HERMES_LIFE_CHAT_MODELS';
   modelPopover.append(note);
 }
 // Column header row (CLI-style: USD per million tokens)
 const header=document.createElement('div');
 header.className='hc-popover-header';
 header.innerHTML=`<span class="hc-col hc-col-name">Model</span><span class="hc-col hc-col-ctx">Ctx</span><span class="hc-col hc-col-in" title="Input price, USD per 1M tokens">In $/M</span><span class="hc-col hc-col-out" title="Output price, USD per 1M tokens">Out $/M</span><span class="hc-col hc-col-cache" title="Cached-input price, USD per 1M tokens">Cache $/M</span>`;
 modelPopover.append(header);
 // Build all model rows for search filtering
 const allRows:HTMLButtonElement[]=[];
 for(const provider of providers){
   const group=document.createElement('div');group.className='hc-popover-group';
   const head=document.createElement('div');head.className='hc-popover-group-head';head.textContent=provider;
   group.append(head);
   for(const choice of allowedChatModels.filter(x=>x.provider===provider)){
     const row=document.createElement('button');row.type='button';
     row.className='hc-popover-model'+(chatProvider().value===provider&&chatModel().value===choice.model?' hc-popover-selected':'');
     // CLI-style column-aligned layout: Model | Ctx | In | Out | Cache
     const name=document.createElement('span');name.className='hc-col hc-col-name';name.textContent=choice.label;
     const ctx=document.createElement('span');ctx.className='hc-col hc-col-ctx';
     ctx.textContent=choice.context_window?fmtTokens(choice.context_window):'—';
     const pricing=choice.pricing;
     const inCol=document.createElement('span');inCol.className='hc-col hc-col-in';
     const outCol=document.createElement('span');outCol.className='hc-col hc-col-out';
     const cacheCol=document.createElement('span');cacheCol.className='hc-col hc-col-cache';
     if(pricing){
       inCol.textContent=fmtPricePerMillion(pricing.prompt);
       outCol.textContent=fmtPricePerMillion(pricing.completion);
       // The provider publishes cache_read as null when caching is unsupported —
       // null is NOT a price. typeof guards it (null.toFixed would throw and the
       // popover would never open).
       cacheCol.textContent=typeof pricing.cache_read==='number'?fmtPricePerMillion(pricing.cache_read):'—';
     }else{
       inCol.textContent='—';outCol.textContent='—';cacheCol.textContent='—';
     }
     row.append(name,ctx,inCol,outCol,cacheCol);
     row.onclick=()=>{chatProvider().value=provider;refreshModelChoices();chatModel().value=choice.model;saveChatSelection();updateModelButtonLabel();void refreshChatBalance();closePopovers();};
     group.append(row);
     allRows.push(row);
   }
   modelPopover.append(group);
 }
 modelPopover.append(retryModels);
 // Search filter
 search.addEventListener('input',()=>{
   const q=search.value.trim().toLowerCase();
   for(const row of allRows){
     const name=row.querySelector('.hc-col-name')?.textContent?.toLowerCase()||'';
     const meta=row.querySelector('.hc-col-ctx')?.textContent?.toLowerCase()||'';
     const inTxt=row.querySelector('.hc-col-in')?.textContent?.toLowerCase()||'';
     const outTxt=row.querySelector('.hc-col-out')?.textContent?.toLowerCase()||'';
     const cacheTxt=row.querySelector('.hc-col-cache')?.textContent?.toLowerCase()||'';
     const group=row.closest('.hc-popover-group');
     const head=group?.querySelector('.hc-popover-group-head')?.textContent?.toLowerCase()||'';
     const match=!q||name.includes(q)||meta.includes(q)||inTxt.includes(q)||outTxt.includes(q)||cacheTxt.includes(q)||head.includes(q);
     row.hidden=!match;
   }
   // Hide empty groups
   for(const group of Array.from(modelPopover.querySelectorAll('.hc-popover-group')) as HTMLElement[]){
     const visible=group.querySelector('.hc-popover-model:not([hidden])');
     group.hidden=!visible;
   }
 });
}
// One popover at a time; outside clicks and Escape close both (audit #17's rule —
// the action row stays a compact strip, not an always-open panel).
const modelButton=el('hc-model-button'),usageChip=el('hc-usage-chip'),toolsButton=el('hc-tools-button') as HTMLButtonElement,toolsPopover=el('hc-tools-popover') as HTMLElement;
function closePopovers(){
 modelPopover.hidden=true;usagePopover.hidden=true;toolsPopover.hidden=true;
 modelButton.setAttribute('aria-expanded','false');usageChip.setAttribute('aria-expanded','false');toolsButton.setAttribute('aria-expanded','false');
}
modelButton.onclick=()=>{
 const wasOpen=!modelPopover.hidden;
 closePopovers();
 if(!wasOpen){
   // Open FIRST, then render: a build error inside the catalogue can never
   // again leave the popover invisible (it did — null cache_read threw, the
   // click handler died before hidden=false, and the menu "did nothing").
   modelPopover.hidden=false;
   modelButton.setAttribute('aria-expanded','true');
   try{renderModelPopover()}catch(err){console.error('model popover render failed',err)}
 }
};
usageChip.onclick=()=>{const wasOpen=!usagePopover.hidden;closePopovers();if(!wasOpen){usagePopover.hidden=false;usageChip.setAttribute('aria-expanded','true');}};
if(toolsButton&&toolsPopover){toolsButton.onclick=()=>{const wasOpen=!toolsPopover.hidden;closePopovers();if(!wasOpen){toolsPopover.hidden=false;toolsButton.setAttribute('aria-expanded','true');try{renderToolsPopover()}catch(err){console.error('tools popover render failed',err)}}};}
document.addEventListener('click',(ev)=>{
 const target=ev.target as Node;
 if(!modelPopover.hidden&&!modelPopover.contains(target)&&!modelButton.contains(target))closePopovers();
 else if(!usagePopover.hidden&&!usagePopover.contains(target)&&!usageChip.contains(target))closePopovers();
 else if(toolsPopover&&!toolsPopover.hidden&&!toolsPopover.contains(target)&&toolsButton&&!toolsButton.contains(target))closePopovers();
});
document.addEventListener('keydown',(ev)=>{if(ev.key==='Escape')closePopovers();});
// ── G2: Tools ▾ menu + Mic (voice dictation) on the composer action row ─────
// Tools ▾ hosts the REAL file-access mode control, consolidated out of the
// composer tools row (chat-attach.ts mountAttachMode mounts the #hc-attach-mode
// select into #hc-tools-popover). Open-then-render keeps the menu reachable even
// if a render step throws (the model-popover failure mode). Mic uses the Web
// Speech API where the engine exists and disables itself (with a tooltip) where
// it does not (e.g. Firefox), so it never presents a dead control.
function renderToolsPopover(){
 if(toolsPopover.dataset.built)return;
 toolsPopover.dataset.built='1';
 const head=document.createElement('div');head.className='hc-tools-head';head.textContent='Tools';
 const desc=document.createElement('p');desc.className='hc-tools-desc';
 desc.textContent='File access mode — how attached file references are composed into your message.';
 toolsPopover.prepend(head,desc);
}
const micBtn=document.getElementById('hc-mic') as HTMLButtonElement|null;
if(micBtn){
 const SR=(window as any).SpeechRecognition||(window as any).webkitSpeechRecognition;
 if(!SR){micBtn.disabled=true;micBtn.title='Voice dictation is not supported in this browser';}
 else{
   let recog:any=null,listening=false;
   const micInput=document.getElementById('hc-input') as HTMLTextAreaElement|null;
   micBtn.onclick=()=>{
     if(listening){if(recog){try{recog.stop()}catch{}}return;}
     try{
       const r=new SR();recog=r;r.lang='en-US';r.interimResults=true;r.continuous=false;
       let base=micInput&&micInput.value?micInput.value.replace(/\s+$/,'')+' ':'';
       r.onstart=()=>{listening=true;micBtn.setAttribute('aria-pressed','true');micBtn.classList.add('hc-rec')};
       r.onresult=(e2:any)=>{if(!micInput)return;let t='';for(let i=e2.resultIndex;i<e2.results.length;i++)t+=e2.results[i][0].transcript;micInput.value=base+t};
       const stopRec=()=>{listening=false;micBtn.removeAttribute('aria-pressed');micBtn.classList.remove('hc-rec')};
       r.onerror=stopRec;r.onend=stopRec;
       r.start();
     }catch{listening=false}
   };
 }
}
async function refreshChatUsage(taskId:string){
 const context=el('hc-context-label'),cost=el('hc-cost-label'),tokens=el('hc-tokens-label'),progress=el('hc-context-bar') as HTMLProgressElement;
 // Persistent toolbar metrics — the inline row inside #hc-usage-chip.
 const mContext=el('hc-metric-context'),mTokens=el('hc-metric-tokens'),mCost=el('hc-metric-cost'),mBalance=el('hc-metric-balance');
 context.textContent='Context: unavailable';cost.textContent='Cost: unavailable';tokens.textContent='Tokens: unavailable';
 context.title='';cost.title='';tokens.title='';
 progress.hidden=true;progress.className='';
 if(mContext)mContext.textContent='Context: —';
 if(mTokens)mTokens.textContent='Tokens: —';
 if(mCost)mCost.textContent='Cost: —';
 if(!taskId)return;
 try{
   const record=await request<{model?:string;provider?:string;context_window?:number;input_tokens?:number;output_tokens?:number;turn_input_tokens?:number;context_anchor_tokens?:number;api_call_count?:number;estimated_cost_usd?:number;cost_source?:string;model_source?:string;limitations?:string[]}>(`/api/chat/usage/${encodeURIComponent(taskId)}`);
   // HL-CHAT-004: context utilization (occupied window) vs token consumption (spend) are different measurements.
   // The CLI's `_usage_anchor` is the size of the LAST request's prompt — the context
   // actually occupied, and the only figure a meter should be drawn from. The stream's
   // counters are cumulative across a turn's calls, so they are the fallbacks, and
   // input_tokens is the session's total spend.
   const anchored=typeof record.context_anchor_tokens==='number'?record.context_anchor_tokens:null;
   const occupied=anchored!==null?anchored:(typeof record.turn_input_tokens==='number'?record.turn_input_tokens:record.input_tokens);
   // A window resolved from the worker's configuration must never read as if the
   // runtime had reported the model for this turn.
   const provenance=record.model_source==='worker_config'
     ?" The model is the worker's configured default — the runtime did not name one for this turn."
     :'';
   const calls=typeof record.api_call_count==='number'?` across ${record.api_call_count.toLocaleString()} calls`:'';
   const basis=anchored!==null
     ?"This is the last request's prompt — the context actually occupied."
     :`This turn sent ${(occupied||0).toLocaleString()} input tokens${calls} (the runtime's cumulative counter, so it can exceed one window).`;
   if(typeof record.context_window!=='number'&&typeof occupied==='number'){
      // Tokens are known but the window is not: the runtime only names the model
      // when it was overridden, so a "Worker default" run leaves it unknown.
      context.title='The runtime did not report which model ran, so its context window is unknown — pick a model to have this measured';
   }
   if(typeof occupied==='number'&&typeof record.context_window==='number'&&record.context_window>0){
      // The runtime's counter accumulates across every call inside a turn (the
      // agentic loop), so a turn CAN exceed the window — one real row reads 2.9M
      // input against a 1.0M window. A utilisation percentage is meaningless
      // there, so state the figures instead of drawing a clamped, lying bar.
      if(occupied>record.context_window){
         context.textContent=`Context: ${fmtTokens(occupied)} input · window ${fmtTokens(record.context_window)}`;
         context.title=basis+' More than the model\'s '+record.context_window.toLocaleString()+' token window, so it cannot be shown as one utilisation figure.'+provenance;
         if(mContext)mContext.textContent=`Context: ${fmtTokens(occupied)} input · window ${fmtTokens(record.context_window)}`;
      } else {
         const ratio=Math.min(100,100*occupied/record.context_window);
         context.textContent=`Context: ${fmtTokens(occupied)} / ${fmtTokens(record.context_window)} — ${ratio.toFixed(0)}%`;
         context.title=basis+' Against the model\'s '+record.context_window.toLocaleString()+' token window.'+provenance;
         progress.value=ratio;progress.hidden=false;
         // HL-CHAT-004 thresholds: 0-69% mint, 70-89% amber, 90-100% coral.
         progress.className=ratio>=90?'crit':ratio>=70?'warn':'ok';
         if(mContext)mContext.textContent=`Context: ${ratio.toFixed(0)}%`;
      }
   }
   if(typeof occupied==='number'&&mTokens){
      // SPEC §5: the TOOLBAR token figure is the CONTEXT OCCUPANCY against the model's
      // capacity ("52,430 / 163,840") — not the input/output split, which belongs to
      // the inspector. Occupancy and cumulative spend are different measurements.
      const win=typeof record.context_window==='number'?record.context_window.toLocaleString():'—';
      mTokens.textContent=`Tokens: ${occupied.toLocaleString()} / ${win}`;
      mTokens.title='Context occupancy for this turn against the model\'s window'+(provenance||'');
   }
   if(typeof record.input_tokens==='number'||typeof record.output_tokens==='number'){
      const total=(record.input_tokens||0)+(record.output_tokens||0);
      tokens.textContent=`Tokens: ${fmtTokens(total)}`;
      tokens.title=typeof record.input_tokens==='number'&&typeof record.output_tokens==='number'
        ?`Session total: ${record.input_tokens.toLocaleString()} input + ${record.output_tokens.toLocaleString()} output${record.model?` · ${record.model}`:''}`
        :'Session usage (partial report)';
   }
   if(typeof record.estimated_cost_usd==='number'){
      cost.textContent=`Session: $${record.estimated_cost_usd.toFixed(2)}`;
      const SOURCES:{[k:string]:string}={
        provider_actual:'Actual spend reported by the provider',
        provider_models_api:"Priced by the Hermes CLI from the provider's own model list",
        provider_rates:"Derived on the host from the provider's published per-token rates (the runtime reports no price)",
      };
      cost.title=(SOURCES[record.cost_source||'']||'Reported by the runtime')
        +(typeof record.api_call_count==='number'?` · ${record.api_call_count.toLocaleString()} API calls this turn`:'');
      if(mCost)mCost.textContent=`Cost: $${record.estimated_cost_usd.toFixed(2)}`;
   }
   // MEM-AT-04: the limitations of the provider/model that ran are REPORTED,
   // not left for the user to discover by hitting them.
   const limits=record.limitations||[];
   if(limits.length){
      const note=limits.join('\n');
      context.title=note;
      tokens.title=note;
      cost.title=note;
      for(const metric of [mContext,mTokens,mCost]){
         if(metric)metric.classList.add('hc-metric-limited');
      }
   }
 }catch { /* model override may not have been selected; telemetry unavailable */ }
}
async function refreshChatBalance(){
 const host=el('hc-balance-label');
 const mBalance=el('hc-metric-balance');
 // The ACTIVE provider: an explicit choice wins, otherwise the provider behind the
 // resolved worker default — so the balance is shown for what will actually run,
 // not blanked out just because the user left the model on "Worker default".
 const provider=chatProvider().value||defaultChatModel.provider||'';
 if(!provider){
   host.textContent='Local — no API balance';
   if(mBalance)mBalance.textContent='Balance: —';
   return;
 }
 host.textContent='Balance: checking…';
 if(mBalance)mBalance.textContent='Balance: checking…';
 try{
   const result=await request<{available:boolean;remaining?:number;reason?:string}>(`/api/chat/balance?provider=${encodeURIComponent(provider)}`);
   if(result.available&&typeof result.remaining==='number'){
     host.textContent=`Balance: $${result.remaining.toFixed(2)} remaining`;
     host.title='Provider-reported available credit';
     if(mBalance)mBalance.textContent=`Balance: $${result.remaining.toFixed(2)}`;
   }
   else if(/API not configured/i.test(result.reason||'')){
     host.textContent='Balance not supported';
     if(mBalance)mBalance.textContent='Balance not supported';
   }
   else if(/key not configured/i.test(result.reason||'')){
     host.textContent='Balance not configured';
     if(mBalance)mBalance.textContent='Balance not configured';
   }
   else {
     host.textContent='Balance temporarily unavailable';
     host.title=result.reason||'';
     if(mBalance)mBalance.textContent='Balance temporarily unavailable';
   }
 }catch { host.textContent='Balance temporarily unavailable'; if(mBalance)mBalance.textContent='Balance temporarily unavailable'; /* no fabricated balance */ }
}

function state(text:string){connMirrorEnabled=false;el('hc-state').textContent=text;}
/* The header subtitle must tell the truth about the connection. The footer's
   #connection-status is the authoritative signal (main.v2 owns it); mirror it
   here so the header can never claim "connected" while the socket is down.
   state() still owns execution text ('Hermes is working' etc.); the mirror
   only rewrites the header when the CONNECTION itself changes. */
let connMirrorEnabled=true;
function syncConnHeader(){
  const node=document.getElementById('connection-status');
  const stateEl=document.getElementById('hc-state');
  if(!node||!stateEl)return;
  const raw=(node.textContent||'').replace(/^Connection:\s*/i,'').trim().toLowerCase();
  if(!connMirrorEnabled)return; // an execution state is on screen
  stateEl.textContent=raw==='live'?'Hermesha · connected':'Hermesha · '+(raw||'connecting');
}
{
  const conn=document.getElementById('connection-status');
  if(conn){
    new MutationObserver(syncConnHeader).observe(conn,{childList:true,characterData:true,subtree:true});
    syncConnHeader();
  }
}
/** Audit §9F: the composer must switch Send → Stop while a task is running,
 *  instead of disabling itself and leaving Stop buried in the progress strip. */
let runningNow:boolean|null=null;
function setRunning(running:boolean){
  // The 1.5s poll calls this every tick. Rewriting the button each time is the
  // flicker, so the DOM is touched only when the state actually changes.
  if(runningNow===running)return;
  runningNow=running;
  const send=el('hc-send') as HTMLButtonElement;
  send.disabled=false;
  send.dataset.mode=running?'stop':'send';
  send.innerHTML=running?'<span aria-hidden="true">■</span> Stop':'<span aria-hidden="true">➤</span> Send';
  send.title=running?'Stop the running task':'Send message';
  el('hc-progress').hidden=!running;
  // Home mirrors the running state and asks Chat to stop (uichange.md State B).
  window.dispatchEvent(new CustomEvent('hermes:chat-running',{detail:{running}}));
}
async function request<T>(path:string,options?:RequestInit):Promise<T>{const res=await fetch(path,options);if(!res.ok){let info='';try{info=JSON.stringify(await res.json())}catch{}throw new Error(`HTTP ${res.status} ${info}`)}return await res.json() as T;}
function followBottom(){return messages.scrollHeight-messages.scrollTop-messages.clientHeight<110;}
/* While render() rebuilds the thread the container is EMPTY between
   replaceChildren() and the last bubble, so followBottom() reads
   `0 - 0 - clientHeight < 110` = "at the bottom" for EVERY bubble, and each one
   scrolls down — which is why finishing a turn dumped the reader at the bottom
   regardless of where they were reading. The rebuild's own restore() sets the
   final position; the per-bubble follow must stay out of its way. */
let rebuildingThread=false;
function addBubble(role:'user'|'assistant',content:string,at?:string,taskId?:string|null,turnId?:number){const stick=!rebuildingThread&&followBottom();const section=document.createElement('article');section.className='hc-bubble '+role;
 const body=document.createElement('div');body.className='hc-body';if(role==='assistant')renderHermesMarkdown(body, content);else body.textContent=content;
 const meta=document.createElement('small');meta.textContent=at?new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
 const actions=document.createElement('div');actions.className='hc-bubble-actions';const copy=document.createElement('button');copy.textContent='Copy';copy.onclick=()=>void navigator.clipboard.writeText(content);actions.append(copy);
 const edit=document.createElement('button');edit.textContent='Edit & rerun';
 edit.onclick=()=>{if(!turnId){feedback.textContent='Message ID unavailable; refresh first.';return;}
 const revised=window.prompt(role==='assistant'?'Write a correction to this response:':'Revise this instruction:',content);
 if(revised===null||!revised.trim())return;
 pendingRevision={id:turnId,content:revised.trim()};
 const input=el('hc-input') as HTMLTextAreaElement;
 input.value=role==='assistant'?`Correction to Hermes response (my revision is authoritative):\n${revised}`:`Revised instruction replacing turn ${turnId}:\n${revised}\nDo not automatically repeat completed external actions.`;
 input.focus();feedback.textContent='Revision linked to original turn. Review and press Send to execute; original is preserved.';
 };actions.append(edit);
 if(role==='user'&&turnId){const keep=document.createElement('button');keep.textContent='Remember';keep.onclick=async()=>{const content=window.prompt('Save lasting memory (edit for accuracy):',body.textContent||'');if(!content)return;try{await request('/api/memories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content,kind:'decision',conversation_id:conversationId,turn_id:turnId})});feedback.textContent='Saved durable memory.';}catch(e){feedback.textContent='Memory not saved: '+String(e)}};actions.append(keep);}
 if(role==='assistant')section.append(makeHermeshaLabel('response'));
 section.append(body,meta,actions);if(taskId)section.dataset.taskId=taskId;messages.append(section);if(stick)messages.scrollTop=messages.scrollHeight;
}
/* The live bubble must not repeat what the trace already shows. The worker
   labels no reasoning, so EVERY text delta — the model's extended thinking
   included — streams into the answer bubble. Once the turn's transcript has
   been read, that same reasoning is rendered as trace thought blocks, so the
   bubble shows only the part the trace does not cover. When the whole live
   text is covered (the common case: it is all reasoning so far) the bubble is
   hidden until the answer itself arrives at completion. */
function liveBubbleText(taskId:string,text:string):string{
 if(flowSource!=='read'||flowTask!==taskId||!text)return text;
 const t=traces.get(taskId);if(!t)return text;
 let covered='';
 for(const s of t.steps){if(s.kind==='thought'||s.kind==='text')covered+=s.text;}
 if(!covered)return text;
 if(text.startsWith(covered))return text.slice(covered.length).replace(/^\s+/,'');
 // Chunking between the stream and the transcript can differ slightly. Only
 // trim on an exact prefix match — anything else is left untouched rather than
 // risk cutting real answer text out of the bubble.
 return text;
}
let bubblePaintTimer:number|undefined;
function paintLiveBubble(taskId:string):void{
 if(!liveBubble)return;
 // Coalesce: this re-renders the WHOLE accumulated markdown, so doing it per
 // delta is O(n^2). Measured on one short turn: ~100 DOM operations in under a
 // second, which is the "slowly glitchy while it processes" report. One paint
 // per ~30ms is imperceptible and cuts the churn by an order of magnitude.
 if(bubblePaintTimer!==undefined)return;
 bubblePaintTimer=window.setTimeout(()=>{
  bubblePaintTimer=undefined;
  if(!liveBubble)return;
  const shown=liveBubbleText(taskId,liveText);
  const art=liveBubble.closest('.hc-bubble') as HTMLElement|null;
  if(art)art.hidden=!shown.trim();
  renderHermesMarkdown(liveBubble,shown);
 },33);
}
function streamBubble(taskId:string,delta:string){
 if(taskId!==activeTask||!delta)return;
 const stick=followBottom();
 if(liveTask!==taskId){liveTask=taskId;liveText='';liveBubble=null;}
 if(!liveBubble||!liveBubble.isConnected){
   const section=document.createElement('article');section.className='hc-bubble assistant hc-streaming';section.dataset.streamTask=taskId;
   const body=document.createElement('div');body.className='hc-body';body.setAttribute('aria-label','Hermes response streaming');
   section.append(makeHermeshaLabel('response'),body);messages.append(section);liveBubble=body;
 }
 liveText+=delta;paintLiveBubble(taskId);
 if(stick)messages.scrollTop=messages.scrollHeight;
}
function clearStream(){liveTask='';liveText='';liveBubble=null;clearFlow();}
/* A rebuild must not move the reader, and PIXELS are the wrong unit for that.
   render() rebuilds the thread from scratch, and it rehydrates the traces above
   the reader — the transcript's step list is far longer than the live capture
   (measured: the live stream labels NO reasoning at all, so every thought block
   arrives from that read). On a long thread the content above the viewport
   therefore changes height by tens of thousands of px, and restoring the old
   scrollTop drops the reader near the TOP of the thread — the longer the thread,
   the further off. So anchor on the CONTENT: remember which bubble is at the top
   of the viewport and how far into it the reader is, then re-find that same
   bubble after the rebuild. Bubbles carry data-task-id + a role class, which
   survive the rebuild; a trace element does not, so anchor on the bubble. */
type ScrollAnchor={task:string;role:'user'|'assistant';into:number};
function bubbleKey(el:HTMLElement){return el.dataset.taskId||'';}
function bubbleRole(el:HTMLElement):'user'|'assistant'{return el.classList.contains('user')?'user':'assistant';}
function bubbleList(){return Array.from(messages.querySelectorAll<HTMLElement>('article.hc-bubble[data-task-id]'));}
/** Top of `el` measured in the scrolled content, not the viewport. `messages`
 *  is position:static, so offsetTop is relative to some other ancestor — a
 *  rect delta plus the current scrollTop is the reliable conversion. */
function contentTop(el:HTMLElement):number{
  return messages.scrollTop+(el.getBoundingClientRect().top-messages.getBoundingClientRect().top);
}
function scrollAnchor():ScrollAnchor|null{
  const at=messages.scrollTop;
  for(const el of bubbleList()){
    const top=contentTop(el);
    if(top+el.offsetHeight>at)return{task:bubbleKey(el),role:bubbleRole(el),into:at-top};
  }
  return null;
}
function applyAnchor(a:ScrollAnchor|null):boolean{
  if(!a)return false;
  const el=bubbleList().find(e=>bubbleKey(e)===a.task&&bubbleRole(e)===a.role);
  if(!el)return false;
  messages.scrollTop=Math.max(0,contentTop(el)+a.into);
  return true;
}
// PHASE48_SCROLL: preserve position on refresh; follow on completion/open.
let hcRenderGeneration=0;
// The thread the DOM currently shows. A FORCED bottom is right when you open a
// thread and wrong when the chat is merely re-asserted: `hermes:chat-open` fires
// every time the chat workspace is announced as focused (main.v2.ts) and calls
// openChat() -> render(true). During a live turn that yanked the reader to the
// bottom out of what they were reading, and with the old end-of-turn double
// render it landed them at the very TOP. Only a genuine thread change may force
// the bottom; otherwise fall through to the anchor rule below.
let hcRenderedThread='';
async function render(forceBottom=false){
  const generation=++hcRenderGeneration;
  const thread=conversationId;
  paintThreadTitle();
  // The project panel keeps its selection per conversation — announce which
  // conversation is open so it can follow (General chat unless that thread
  // carries a project). The listener ignores no-op switches.
  window.dispatchEvent(new CustomEvent('hc-conversation-changed',{detail:conversationId}));
  const topBefore=messages.scrollTop;
  const anchor=scrollAnchor();
  const threadChanged=thread!==hcRenderedThread;
  const follow=(forceBottom&&threadChanged)||followBottom()||messages.querySelector('.hc-empty')!==null||messages.childElementCount===0;
  const restore=()=>{requestAnimationFrame(()=>{
    if(generation!==hcRenderGeneration||thread!==conversationId)return;
    if(follow){messages.scrollTop=messages.scrollHeight;return;}
    // Content-anchored (see scrollAnchor). The old `messages.scrollTop=topBefore`
    // put the reader near the top of a long thread: the rebuild rehydrates the
    // traces above them, so the same pixel offset now points at different
    // content. Fall back to the pixel offset only when the anchor bubble is gone.
    if(!applyAnchor(anchor))messages.scrollTop=topBefore;
  });};
  // Do not clear while the HTTP request is in flight.
  if(!conversationId){messages.innerHTML='<div class="hc-empty">What can I help you with?<br><span>Messages, tasks and hosted files share the same thread.</span></div>';void refreshChatUsage('');return;}
  try{
    const data=await request<{turns:Turn[]}>(`/api/conversations/${encodeURIComponent(thread)}`);
    if(generation!==hcRenderGeneration||thread!==conversationId)return;
    messages.replaceChildren();
    // From here the DOM belongs to `thread`; a later render of the SAME thread
    // must not treat a forced bottom as a genuine open (see hcRenderedThread).
    hcRenderedThread=thread;
    if(!data.turns.length){messages.textContent='No messages yet.';return;}
    rebuildingThread=true;
    try{for(const t of data.turns)addBubble(t.role,t.content,t.created_at,t.task_id,t.id);}
    finally{rebuildingThread=false;}
    // The metrics describe the THREAD, so opening one has to populate them. This
    // refresh previously ran only on submit and on task completion, so an existing
    // thread showed "unavailable" even for a task that did hold tokens: the turns
    // carry task_id, which is all the usage endpoint needs.
    const newestTask=[...data.turns].reverse().find(t=>t.task_id)?.task_id;
    void refreshChatUsage(activeTask||newestTask||'');
    // Re-attach reasoning/tool traces under their assistant turns: the live
    // capture when this session saw the turn, otherwise rehydrated from the
    // CLI session store (durable across reloads).
    // Re-attach reasoning/tool traces under their assistant turns: the live
    // capture when this session saw the turn, otherwise rehydrated from the
    // CLI session store (durable across reloads). In-flow: each turn's steps
    // are inserted directly after that turn's bubble, CLI-transcript style.
    for(const t of data.turns){
     if(t.role!=='assistant'||!t.task_id)continue;
     let tr=traces.get(t.task_id);
     if(!tr){hydrateTrace(t.task_id);continue}
     if(!tr.steps.length)continue;
     // Both the user's and the assistant's bubble carry the task id, so a bare
     // [data-task-id] selector matches the USER bubble first. Anchor on the
     // assistant bubble: the trace belongs between the prompt and the answer
     // (user · reasoning · tool calls · answer), never above the prompt.
     const taskId:string=t.task_id;
     const sel=(cls:string)=>messages.querySelector(`article.${cls}[data-task-id="${CSS.escape(taskId)}"]`);
     const answer=sel('assistant'),prompt=sel('user');
     const frag=traceFragment(tr);
     if(answer)answer.before(frag);
     else if(prompt)prompt.after(frag);
     else messages.append(frag);
    }
    if(activeTask&&liveTask===activeTask&&liveText){const text=liveText;clearStream();streamBubble(activeTask,text);}
    const last=data.turns[data.turns.length-1];
    if(last.role==='user'&&last.task_id&&!['completed','failed','cancelled','stopped'].includes(activeState)){
      activeTask=last.task_id;void pollTask();
    }
    // Apply the position SYNCHRONOUSLY, not only in the deferred rAF below: a
    // rebuild empties the container for a moment, and a scrollTop that is left
    // unset across that gap gets CLAMPED against the shortened content — the
    // reader then sits far above where they were ("it scrolls to the top of the
    // convo"), further the longer the thread. Setting it now, while the rebuilt
    // content is in the DOM, is what actually sticks; the rAF re-applies it once
    // layout has settled.
    if(follow)messages.scrollTop=messages.scrollHeight;
    else if(!applyAnchor(anchor))messages.scrollTop=topBefore;
    restore();
  }catch(err){feedback.textContent='History unavailable: '+String(err)}
}
const threadTitles=new Map<string,string>();
/** chat-audit §5: the head must name the thread you are reading, not the product. */
function paintThreadTitle(){const t=el('hc-thread-title');if(!t)return;const known=conversationId?threadTitles.get(conversationId):'';t.textContent=known||(conversationId?`Conversation ${conversationId.slice(0,8)}`:'New conversation');}
/* Chat audit §6: conversation history is primary navigation, not a popover.
   The list is a real column: searchable, grouped by day, and it marks the
   open thread. One fetch fills a cache; the search field filters it locally so
   typing does not re-hit the API on every keystroke. */
let threadCache:Conversation[]=[];
/** Delete one conversation, behind the user's own confirmation.
 *
 * The confirmation is the point: history is the user's surface, the delete is
 * irreversible, and a rail of rows must not let a stray click destroy a thread.
 * While a turn is running the delete is refused — the run would keep writing
 * turns into a conversation that no longer exists — and it says so rather than
 * failing silently. The row disappears only after the server confirms. */
async function deleteConversation(id:string,title:string,btn:HTMLButtonElement):Promise<void>{
  if(activeTask){feedback.textContent='A task is running — stop it before deleting this conversation.';return;}
  const label=title.trim()||'this conversation';
  if(!window.confirm(`Delete “${label}”?\n\nIts messages are removed from the history. This cannot be undone.`))return;
  btn.disabled=true;
  try{
    await request<{deleted:string}>(`/api/conversations/${encodeURIComponent(id)}`,{method:'DELETE'});
    threadTitles.delete(id);
    traces.delete(id);
    if(conversationId===id){
      conversationId='';localStorage.removeItem(stored);clearStream();paintThreadTitle();await render(true);
    }
    await refreshThreads();
    feedback.textContent='Conversation deleted.';
  }catch(err){
    btn.disabled=false;
    feedback.textContent='Delete failed: '+String(err);
  }
}
function renderThreadList(){
  const nav=el('hc-threads');
  const groups=groupThreads(threadCache,(el('hc-thread-filter') as HTMLInputElement).value);
  nav.replaceChildren();
  if(!groups.length){
    const p=document.createElement('p');p.className='hc-thread-empty';
    p.textContent=threadCache.length?'No thread matches that search.':'No conversations yet — send a message to start one.';
    nav.append(p);return;
  }
  for(const g of groups){
    const h=document.createElement('h3');h.className='hc-thread-group';h.textContent=g.bucket;nav.append(h);
    for(const t of g.threads){
      const btn=document.createElement('button');
      btn.type='button';btn.className='hc-thread-item';btn.title=t.title||'Conversation';
      const name=document.createElement('span');name.className='hc-thread-name';name.textContent=t.title||'Conversation';
      const when=document.createElement('span');when.className='hc-thread-when';
      const d=new Date(t.updated_at);
      // Two-line row (V2 audit #10): title line, then a date+time meta line — the
      // timestamp is information, not a right-aligned afterthought.
      when.textContent=isNaN(d.getTime())?'':d.toLocaleDateString(undefined,{month:'short',day:'numeric'})+' · '+d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
      btn.append(name,when);
      if(t.id===conversationId)btn.setAttribute('aria-current','true');
      btn.onclick=()=>{switchChatDraft(t.id);localStorage.setItem(stored,t.id);clearStream();activeTask='';restoreChatSelection();paintThreadTitle();void render(true);void refreshThreads()};
      // The row is a wrapper, not the button itself: a delete control nested
      // inside a button would be invalid markup and unclickable by keyboard.
      const row=document.createElement('div');row.className='hc-thread-row';
      const del=document.createElement('button');
      del.type='button';del.className='hc-thread-del';del.textContent='✕';
      del.title='Delete this conversation';
      del.setAttribute('aria-label','Delete '+(t.title||'this conversation'));
      del.onclick=(ev)=>{ev.stopPropagation();void deleteConversation(t.id,t.title||'',del)};
      row.append(btn,del);
      nav.append(row);
    }
  }
}
async function refreshThreads(){try{const data=await request<{conversations:Conversation[]}>('/api/conversations');threadCache=data.conversations||[];for(const t of threadCache)threadTitles.set(t.id,t.title||'');renderThreadList();paintThreadTitle()}catch(err){feedback.textContent=String(err)}}
async function pollTask(){if(!activeTask)return;try{const t=await request<Task>('/api/tasks/'+encodeURIComponent(activeTask));activeState=t.state;state('Task '+t.state);const running=['queued','running','pending'].includes(t.state);setRunning(running);if(running){void refreshChatUsage(activeTask);}if(!running){const finishedId=activeTask;activeTask='';window.dispatchEvent(new CustomEvent('hc-task-finished',{detail:finishedId}));await renderFinished(finishedId);void refreshChatUsage(finishedId);/* a billable request just completed — refresh the provider balance */void refreshChatBalance();}}catch(err){feedback.textContent=String(err)}}
async function renderFinished(taskId=''){
 clearStream();
 // Read the finished trace BEFORE rendering, so the thread is built ONCE with
 // the reasoning already in place. Rendering first and then re-rendering when
 // the trace arrived rebuilt the ENTIRE thread twice within ~265ms (measured),
 // which the user reads as the chat glitching and dumping a page of content at
 // the end of every turn.
 if(taskId)await hydrateTraceNow(taskId,true,false);
 // Do NOT force the bottom here: forcing it ignored where the reader was, so
 // finishing a turn yanked the view away from whatever they had scrolled back
 // to read — worse the longer the thread. Unforced, `render` falls back to its
 // own rule: follow the bottom only if the reader was already there
 // (followBottom(), within 110px), otherwise restore the exact position.
 // The old double render made this much worse — the first pass emptied the
 // container (scrollTop clamped to 0), so the second captured topBefore=0 and
 // read followBottom() as false, which is why it landed at the very TOP.
 await render();
}
/** Write text only when it changed. The usage telemetry handler runs on every
 *  session_usage event (many per second); unchanged writes still mutate the DOM. */
function setText(node:Element|null,text:string):void{if(node&&node.textContent!==text)node.textContent=text;}
/* CLI-parity (user brief, 2026-12-03): a task started OUTSIDE the app — e.g. the
   Hermes CLI on the worker — must stream live into the conversation that is on
   screen, instead of appearing only after completion. When the composer has no
   active task, adopt the newest queued/running task for the open conversation:
   its tool/reasoning events then match activeTask and the normal live trace
   path takes over. Completion is handled by the existing pollTask flow. */
let adoptCheckMs=0;
async function adoptRunningTask(){
  if(activeTask||!conversationId)return;
  const now=Date.now();if(now-adoptCheckMs<4000)return;adoptCheckMs=now;
  try{
    const rows=await request<{id:string;state:string;conversation_id?:string}[]>('/api/tasks');
    const running=rows.filter(t=>['queued','running','pending'].includes(String(t.state))&&t.conversation_id===conversationId);
    if(!running.length)return;
    const t=running[running.length-1];
    activeTask=t.id;activeState=String(t.state);lastSeq=0;
    setRunning(true);state('Hermes is executing');
    hydrateTrace(t.id);              // steps that already happened render from the trace store
    void pollTask();                 // existing live-poll + completion path owns it from here
    feedback.textContent='Streaming a running task from this conversation (started outside the app).';
  }catch{/* gated or offline — retry on the next tick */}
}
function eventItem(e:Evt){if(e.task_id!==activeTask)return;if(e.sequence<=lastSeq)return;lastSeq=e.sequence;if(e.type==='hermes.text'){const delta=e.payload?.text;if(typeof delta==='string'){if(hasExplicitThoughtMarker(e.payload))showExplicitThought(e.task_id||'',delta);else streamBubble(e.task_id||'',delta);}return;}
// Labeled reasoning channel (stream-json "reasoning" events, upstream commit 2026-12-03):
// the CLI now emits the model's thinking as its own event type, so live reasoning no
// longer depends on the transcript re-read — the trace poll becomes reload-fallback only.
if(e.type==='hermes.reasoning'){const delta=e.payload?.text;if(typeof delta==='string')showExplicitThought(e.task_id||'',delta);return;}
if(e.type==='hermes.session_usage'){
  // Real-time usage telemetry from the CLI during execution.
  // Update the persistent toolbar and popover immediately without waiting for poll.
  const u=e.payload as Record<string,unknown>||{};
  const mContext=el('hc-metric-context'),mTokens=el('hc-metric-tokens'),mCost=el('hc-metric-cost'),mBalance=el('hc-metric-balance');
  const context=el('hc-context-label'),tokens=el('hc-tokens-label'),cost=el('hc-cost-label'),progress=el('hc-context-bar') as HTMLProgressElement;
  if(typeof u.context_anchor_tokens==='number'&&typeof u.context_window==='number'&&u.context_window>0){
    const ratio=Math.min(100,100*(u.context_anchor_tokens as number)/(u.context_window as number));
    const txt=`Context: ${fmtTokens(u.context_anchor_tokens as number)} / ${fmtTokens(u.context_window as number)} — ${ratio.toFixed(0)}%`;
    if(context){setText(context,txt);context.title='Live update from running task';}
    if(mContext)setText(mContext,`Context: ${ratio.toFixed(0)}%`);
    if(progress){progress.value=ratio;progress.hidden=false;progress.className=ratio>=90?'crit':ratio>=70?'warn':'ok';}
  }else if(typeof u.context_anchor_tokens==='number'){
    const txt=`Context: ${fmtTokens(u.context_anchor_tokens as number)} input`;
    if(context){setText(context,txt);}
    if(mContext)setText(mContext,txt);
  }
  const anchor=typeof u.context_anchor_tokens==='number'?u.context_anchor_tokens as number:null;
  const win=typeof u.context_window==='number'?u.context_window as number:null;
  if(anchor!==null&&mTokens)setText(mTokens,`Tokens: ${anchor.toLocaleString()} / ${win?win.toLocaleString():'—'}`);
  if(typeof u.input_tokens==='number'||typeof u.output_tokens==='number'){
    const total=((u.input_tokens as number)||0)+((u.output_tokens as number)||0);
    if(tokens)setText(tokens,`Tokens: ${fmtTokens(total)}`);
  }
  if(typeof u.estimated_cost_usd==='number'){
    if(cost)setText(cost,`Session: $${u.estimated_cost_usd.toFixed(2)}`);
    if(mCost)setText(mCost,`Cost: $${u.estimated_cost_usd.toFixed(2)}`);
  }
  return;
}
if(e.type==='hermes.tool_use'||e.type==='hermes.tool_result'){const p=e.payload||{};const t=traceOf(e.task_id||'');if(e.type==='hermes.tool_use')t.steps.push({kind:'tool',label:toolName(p),args:toolArgs(p),startedAt:Date.parse(e.timestamp)||Date.now()});else{for(let i=t.steps.length-1;i>=0;i--){const st=t.steps[i];if(st.kind==='tool'){st.result=toolResultRaw(p);const done=Date.parse(e.timestamp);if(Number.isFinite(done)&&st.startedAt)st.ms=Math.max(0,done-st.startedAt);break}}}if(activeTask)refreshTrace(e.task_id||'');}
const events=el('hc-events');const d=document.createElement('div');d.textContent=`${new Date(e.timestamp).toLocaleTimeString()} · ${e.type} · ${JSON.stringify(e.payload).slice(0,550)}`;events.append(d);while(events.childElementCount>120)events.firstElementChild?.remove();events.scrollTop=events.scrollHeight;if(e.type==='task.completed'||e.type==='task.failed'||e.type==='task.cancelled'){void pollTask()}else if(e.type==='task.started')state('Hermes is executing');}
// D17 (review.md): ONE WebSocket. The chat used to open its OWN /ws/events
// connection (fixed 2.5s retry, its own cursor seed) while main.v2 already ran
// a connection with a watermark and exponential backoff — the spec (§3.3) says
// "reuse the existing WebSocket connection". main.v2 dispatches every event on
// the `hermes:event` DOM fan-out tagged with `historical`; the chat subscribes
// to that instead. eventItem still guards on activeTask + sequence, so replayed
// history can never render as live.
let fanoutWired=false;
function connect(){
  if(fanoutWired)return;
  fanoutWired=true;
  window.addEventListener('hermes:event',((ev:Event)=>{
    const e=(ev as CustomEvent<Evt&{historical?:boolean}>).detail;
    if(!e||e.historical)return;
    try{eventItem(e)}catch{/* a malformed record must not kill the chat */}
  }) as EventListener);
}
// (D17: the old cursor-seed + retry logic is gone with the chat's own socket —
// main.v2 owns the watermark, the seed and the reconnect backoff.)
// HL-CONV-001: Hermes Chat is the primary conversational surface. Any
// workspace (Task Board, thread views) can request a hand-off here —
// with the conversation to continue and optional prefill text. If only
// a task_id is known, we resolve its conversation via /api/tasks/{id}.
window.addEventListener('hermes:open-in-chat',(ev:Event)=>{
  const d=((ev as CustomEvent<{conversation_id?:string;task_id?:string;prefill?:string;submit?:boolean;new_conversation?:boolean}>).detail||{}) as {conversation_id?:string;task_id?:string;prefill?:string;submit?:boolean;new_conversation?:boolean};
  const open=async(convId:string|undefined)=>{
    panel.hidden=false;clearStream();activeTask='';activeState='idle';
    if(convId){switchChatDraft(convId);localStorage.setItem(stored,convId);}
    restoreChatSelection();
    void render(true);void refreshThreads();
    if(!fanoutWired)connect();
    void refreshChatUsage(d.task_id || '');
    if(d.prefill){const box=el('hc-input') as HTMLTextAreaElement;box.value=d.prefill;saveChatDraft();box.focus();if(d.submit){el('hc-form').dispatchEvent(new Event('submit',{cancelable:true}));}else{feedback.textContent='Draft opened in Chat — review and press Send.';}}
  };
  // Home asked for a new conversation: clear the slot before the open-and-submit.
  if(d.new_conversation){conversationId='';localStorage.removeItem(stored);switchChatDraft('');}
  void open(d.new_conversation?undefined:d.conversation_id);
  if(!d.conversation_id&&d.task_id){void request<Task&{conversation_id?:string}>(`/api/tasks/${encodeURIComponent(d.task_id)}`).then(t=>{if(t.conversation_id){switchChatDraft(t.conversation_id);localStorage.setItem(stored,conversationId);clearStream();activeTask='';void render(true);void refreshThreads();}else{feedback.textContent='This task has no conversation thread yet.';}}).catch(e=>{feedback.textContent=String(e)});}
});
void initializeChatModels();
/* The chat is brought to life by its workspace becoming active, never by a
   launcher. Ownership of the refresh path stays here; main.v2 only announces
   the intent, so state never changes hands. */
function openChat(){void render(true);void refreshThreads();void adoptRunningTask();if(!fanoutWired)connect()}
window.addEventListener('hermes:chat-open',()=>openChat());
// V2 audit #11: account controls are global-header furniture, not chat furniture —
// the topbar already owns Logout (main.v2.ts) and now hosts Passkey enrolment too.
// HL-AUTH-003: passkey enrolment. The button appears while the gate is
// enabled and the session is live, and STAYS visible after the first
// enrolment so additional devices (1Password etc.) can register too —
// each device gets its own credential in the store.
void (async()=>{
  const passkeyBtn=document.getElementById('topbar-passkey') as HTMLButtonElement|null;
  if(!passkeyBtn)return;
  try{
    const st=await fetch('/api/entrance/status').then(r=>r.json());
    if(st.enabled&&st.authenticated)passkeyBtn.hidden=false;
  }catch{/* gate status unknown: keep the enrol button hidden */}
  passkeyBtn.onclick=async()=>{
    passkeyBtn.disabled=true;
    try{
      const out=await gateRegisterPasskey() as {credentials?:{credential_id:string}[]};
      const n=out&&out.credentials?out.credentials.length:undefined;
      passkeyBtn.hidden=true;state(n?`Passkey registered (${n} credential${n===1?'':'s'} on file)`:'Passkey registered on this device');
    }
    catch(e){state(e instanceof Error?e.message:'Passkey registration failed');passkeyBtn.disabled=false;}
  };
})();
// D7: draft helpers. saveChatDraft writes under the CURRENT conversation (or
// the no-conversation sentinel); switchChatDraft saves the outgoing draft, then
// restores the incoming conversation's draft into the composer.
function chatDraftBox():HTMLTextAreaElement{return el('hc-input') as HTMLTextAreaElement}
function saveChatDraft(){const box=chatDraftBox();writeDraft(conversationId||null,box.value)}
function switchChatDraft(nextConversationId:string){
  saveChatDraft();
  conversationId=nextConversationId;
  const box=chatDraftBox();
  box.value=readDraft(nextConversationId||null);
  autogrow();
}
function restoreChatDraft(){const box=chatDraftBox();box.value=readDraft(conversationId||null);autogrow()}

el('hc-new').onclick=()=>{if(activeTask&&['queued','running'].includes(activeState)){feedback.textContent='Finish the active task before starting another conversation.';return;}switchChatDraft('');localStorage.removeItem(stored);activeTask='';pendingRevision=null;void render();state('New conversation')};
el('hc-thread-filter').addEventListener('input',renderThreadList);
/* Spec §4.1: the conversation-history sidebar is collapsible. The toggle lives
   in the thread-list header (the Conversations title area) and ONE class on the
   chat root collapses the aside — display:none takes it out of the panel's flex
   row, so the conversation column takes the space back. The header's reopen
   control (☰) restores it; without it a collapsed sidebar would be a dead end.
   The DOM survives the round trip, so the search text is still in the input —
   only the list's scrollTop needs help, because display:none drops it. The
   state persists next to the thread-selection key so a reload reopens exactly
   where the user left it. */
const sidebarCollapsedKey='hermes-life-chat-sidebar-collapsed';
let sidebarScroll=0;
function applySidebarCollapsed(collapsed:boolean,persist=true){
 const threads=el('hc-threads');
 const filter=el('hc-thread-filter') as HTMLInputElement;
 const keepQuery=filter.value;
 if(!root.classList.contains('hc-sidebar-collapsed'))sidebarScroll=threads.scrollTop;
 root.classList.toggle('hc-sidebar-collapsed',collapsed);
 const collapseBtn=el('hc-sidebar-collapse') as HTMLButtonElement;
 collapseBtn.setAttribute('aria-pressed',String(collapsed));
 collapseBtn.title=collapsed?'Show the conversation history':'Collapse the conversation history';
 filter.value=keepQuery;
 if(!collapsed)threads.scrollTop=sidebarScroll;
 if(persist){try{localStorage.setItem(sidebarCollapsedKey,collapsed?'1':'0')}catch{/* storage unavailable */}}
}
applySidebarCollapsed(localStorage.getItem(sidebarCollapsedKey)==='1',false);
el('hc-sidebar-collapse').onclick=()=>applySidebarCollapsed(!root.classList.contains('hc-sidebar-collapsed'));
el('hc-sidebar-expand').onclick=()=>applySidebarCollapsed(false);
// V2 audit #30: while a task streams, scrolling up unpins the follow (followBottom's
// sticky window); this chip brings you back without hunting for the scrollbar.
const jumpLatest=el('hc-jump-latest') as HTMLButtonElement;
messages.addEventListener('scroll',()=>{jumpLatest.hidden=followBottom();},{passive:true});
jumpLatest.onclick=()=>{messages.scrollTo({top:messages.scrollHeight,behavior:'smooth'});jumpLatest.hidden=true;};
el('hc-details').onclick=()=>el('hc-events').hidden=!el('hc-events').hidden;
// V2 audit #15/#16: the breakdown table lives inside the usage popover, always shown
// there — the old meter-click toggle is gone with the dashboard row.
window.addEventListener('hermes:chat-stop',()=>{el('hc-stop').click()});
el('hc-stop').onclick=async()=>{
  if(!activeTask)return;
  feedback.textContent='Stopping task…';
  try{
    await request('/api/tasks/'+encodeURIComponent(activeTask)+'/cancel',{method:'POST'});
    feedback.textContent='Task stopped';
  }catch(err){
    feedback.textContent='Stop failed: '+String(err);
  }
};
el('hc-form').addEventListener('submit',async ev=>{ev.preventDefault();const box=el('hc-input') as HTMLTextAreaElement;const typed=box.value.trim();const attachBlock=chatAttachmentBlock();const prompt=attachBlock?attachBlock+'\n\n'+typed:typed;if(!typed&&!attachBlock)return;if(!prompt||activeTask)return;const draftConv=conversationId;feedback.textContent='';setRunning(true);try{const t=await request<Task&{conversation_id:string}>('/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt,conversation_id:conversationId||null,...chatModelSelection(),...(pendingRevision?{revision_of:pendingRevision.id,revision_text:pendingRevision.content}:{})})});conversationId=t.conversation_id;localStorage.setItem(stored,conversationId);window.dispatchEvent(new CustomEvent('hermes:chat-conversation',{detail:{conversation_id:conversationId}}));clearStream();activeTask=t.id;activeState=t.state;void refreshChatUsage(t.id);box.value='';// D7: the backend acknowledged the send — the draft is spent, under both keys it could live in.
clearDraft(draftConv||null);clearDraft(t.conversation_id);clearChatAttachments();autogrow();pendingRevision=null;await render();state('Hermes is working');}catch(err){feedback.textContent='Not submitted: '+String(err);setRunning(false);window.dispatchEvent(new CustomEvent('hermes:chat-submit-failed',{detail:{message:String(err)}}))}});
(el('hc-input') as HTMLTextAreaElement).addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();el('hc-form').dispatchEvent(new Event('submit',{cancelable:true}))}});
/* Audit §9A/§9B: the composer grows with the prompt instead of staying a
   one-line box, capped so a long prompt can never swallow the conversation. */
function autogrow(){const box=el('hc-input') as HTMLTextAreaElement;box.style.height='auto';const cap=Math.round(window.innerHeight*0.42);box.style.height=Math.min(box.scrollHeight,cap)+'px';}
(el('hc-input') as HTMLTextAreaElement).addEventListener('input',()=>{saveChatDraft();autogrow()});
/* D7: a reload brings back the half-typed draft for the current conversation. */
restoreChatDraft();
window.addEventListener('resize',()=>autogrow());
/* User redesign 2026-11-25: the chat composer carries NO project control —
   the ONE project selector is phase412's, and it lives in the Project tab. */
const byClassOrId=(id:string)=>document.getElementById(id)||document.querySelector<HTMLElement>('.'+id);
/* User redesign 2026-11-25: the chat is NOT pre-attached to any project — the
   ＋ Attach control is a Hermes-Desktop-style menu (files/folders/images/URL)
   that attaches references to THIS message; the project selector lives in the
   Project tab only. No handoff to the project surface from here. */
initChatAttach();
/* Audit §9F: the same control stops a run in flight. */
(el('hc-send') as HTMLButtonElement).addEventListener('click',ev=>{
  if((el('hc-send') as HTMLButtonElement).dataset.mode==='stop'){ev.preventDefault();el('hc-stop').click();}
});
setInterval(()=>{if(activeTask)void pollTask();else void adoptRunningTask()},1500);
/* Balance refresh cadence (SPEC §7): on open, on provider change, on completion, and
   on this interval; plus when the tab regains focus after being hidden. Balances are
   account-level and change slowly, so 60s is the floor — and never while hidden. */
setInterval(()=>{if(!document.hidden)void refreshChatBalance()},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshChatBalance()});
// The worker streams tool activity and answer text but labels no reasoning, so
// the live capture can only ever be a wall of tool rows. Re-read the turn's
// transcript from the CLI store while it runs (one SSH round trip, throttled)
// so the reasoning appears BETWEEN the calls during the task, not just after.
let traceReadAt=0;
// The reasoning/tool trace is re-read from the CLI transcript because the live
// stream never labels it (measured: 241/241 hermes.text events arrived with
// channel=content_type=message_type=None, so hasExplicitThoughtMarker() is
// always false and every thought block comes from this read). The old gate was
// 15000ms, so reasoning appeared in 15-SECOND LUMPS while tool rows streamed
// instantly — the "its logic streams slowly / then a whole page appears at once"
// report. The read is cheap and the redraw is now once-only (flowSource), so
// poll it tightly instead.
setInterval(()=>{if(!activeTask)return;const now=Date.now();if(now-traceReadAt<3000)return;traceReadAt=now;hydrateTrace(activeTask,true);},1000);

/** uichange.md §2: while Home is live, its panel hosts this SAME chat root. `null`
 *  returns it to the Chat workspace host. The root is never copied, so there is
 *  one thread, one draft and one conversation id. */
export function hostChatRootIn(target: HTMLElement | null): void {
  const dest = target ?? document.getElementById('chat-focus-host') ?? document.body;
  if (root.parentElement !== dest) dest.append(root);
  root.classList.toggle('in-focus-host', dest !== document.body);
}

