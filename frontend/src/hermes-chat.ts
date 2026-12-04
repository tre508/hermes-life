/** Hermesha chat — canonical conversation surface. ChatGPT-style visual layer:
 *  ./chat-gpt.css loads after hermes-chat.css and re-skins every surface below
 *  without touching behaviour. */
import './hermes-chat.css';
import './chat-upgrade.css';
import './chat-clarity.css';


import './chat-gpt.css';
import { renderHermesMarkdown } from './chat-markdown';
import { initChatAttach, chatAttachmentBlock, clearChatAttachments } from './chat-attach';
import { gateLogout, gateRegisterPasskey } from './gate';
import { groupThreads } from './thread-groups';
import { toolAction, resultSummary, hasMoreDetail, formatDuration } from './trace-format';

import { readDraft, writeDraft, clearDraft } from './conv-composer';

type Turn={id:number;role:'user'|'assistant';content:string;created_at:string;task_id:string|null};
type Conversation={id:string;title:string;updated_at:string};
type Task={id:string;state:string;result?:string;error?:string};
type Evt={sequence:number;task_id:string|null;type:string;payload:Record<string,unknown>;timestamp:string};
const stored='hermes-life-chat-conversation';
let conversationId=localStorage.getItem(stored)||'';
let pendingRevision:{id:number;content:string}|null=null;
let activeTask='';let activeState='idle';let lastSeq=0;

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

root.classList.add('in-focus-host');
(document.getElementById('chat-focus-host')||document.body).append(root);
const el=(id:string)=>document.getElementById(id)!;
const panel=el('hc-panel'),messages=el('hc-messages'),feedback=el('hc-feedback');


function makeHermeshaLabel(kind:'response'|'thought'):HTMLElement {
 const label=document.createElement('div');
 label.className='hc-message-role hc-message-role--'+kind;
 const icon=document.createElement('span');icon.setAttribute('aria-hidden','true');
 icon.textContent=kind==='thought'?'💭':'✨';
 const name=document.createElement('strong');
 name.textContent=kind==='thought'?"Hermesha's Thoughts":"Hermesha's Response";
 label.append(icon,name); return label;
}

type TraceEntry={kind:'tool';label:string;args:unknown;result?:string;startedAt:number;ms?:number};
type TraceStep={kind:'thought';text:string}|{kind:'text';text:string}|TraceEntry;

const traces=new Map<string,{steps:TraceStep[];open:boolean}>();
function traceOf(taskId:string){let t=traces.get(taskId);if(!t){t={steps:[],open:true};traces.set(taskId,t);if(traces.size>30){const oldest=traces.keys().next().value;if(oldest)traces.delete(oldest);}}return t;}
function toolName(p:Record<string,unknown>):string{return String(p.tool??p.name??p.function_name??'tool');}

function toolArgs(p:Record<string,unknown>):unknown{return p.arguments??p.input??p.args??p.params??null;}
function toolResultRaw(p:Record<string,unknown>):string{const raw=p.text??p.output??p.result??p.content??p;const s=typeof raw==='string'?raw:JSON.stringify(raw);return s||'';}

let flowEls=new Map<number,HTMLElement>();let flowTask='';let flowBox:HTMLElement|null=null;

let flowSource:'live'|'read'='live';
function clearFlow(){flowEls.clear();flowTask='';flowBox=null;flowSource='live';}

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

function renderTraceInto(host:HTMLElement,t:{steps:TraceStep[]},live:boolean):void{

 let toolIdx=0;
 t.steps.forEach((step,i)=>{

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

   let n=flowEls.get(i);
   if(!n||!n.isConnected||n.className!=='hc-trace-note'){n=document.createElement('div');n.className='hc-trace-note';host.append(n);flowEls.set(i,n);}
   n.textContent=step.text;n.dataset.sig=sig;return;
  }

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

 const keepAnchor=followBottom()?null:scrollAnchor();

 if(redraw&&flowSource!=='read')flowSource='read';
 renderTraceInto(box,t,true);

 flowEls.forEach((el,i)=>{if(i>=t.steps.length){el.remove();flowEls.delete(i);}});
 if(keepAnchor)applyAnchor(keepAnchor);else messages.scrollTop=messages.scrollHeight;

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

 if(last&&last.kind==='thought')last.text=(last.text+delta).slice(0,200000);
 else t.steps.push({kind:'thought',text:delta.slice(0,200000)});
 if(t.steps.length>400)t.steps.splice(0,t.steps.length-400);
 refreshTrace(taskId);
}

function hydrateTrace(taskId:string,force=false,rerender=true):void{
 void hydrateTraceNow(taskId,force,rerender);
}

function hydrateTraceNow(taskId:string,force=false,rerender=true):Promise<void>{
 const live=traces.get(taskId);
 if(live&&!force)return Promise.resolve(); // one fetch per task per page load unless explicitly refreshed
 const placeholder:{steps:TraceStep[];open:boolean}={steps:[],open:false};
 traces.set(taskId,placeholder);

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
 
   if(activeTask===taskId){refreshTrace(taskId,true);paintLiveBubble(taskId);}
   else if(!activeTask&&rerender)void render();
  })
  .catch(restore);
}
function hasExplicitThoughtMarker(payload:Record<string,unknown>):boolean {

 const marker=String(payload.channel??payload.content_type??payload.message_type??'').toLowerCase();
 return ['thought','thinking','reasoning','analysis','commentary'].includes(marker);
}



const modelBar=document.createElement('div'); modelBar.id='hc-model-controls'; modelBar.hidden=true;
modelBar.innerHTML=`<label class="hc-hidden-control">Provider <select id="hc-provider" aria-label="Chat provider" tabindex="-1"><option value="">Default</option></select></label>
<label class="hc-hidden-control">Model <select id="hc-model" aria-label="Chat model" tabindex="-1"><option value="">Worker default</option></select></label>`;
const composerBox=panel.querySelector('.hc-composer-box')!;
composerBox.append(modelBar);

const modelPopover=document.createElement('div');modelPopover.id='hc-model-popover';modelPopover.hidden=true;modelPopover.setAttribute('role','dialog');modelPopover.setAttribute('aria-label','Chat model selection');
composerBox.append(modelPopover);
const retryModels=document.createElement('button');retryModels.type='button';retryModels.id='hc-retry-models';retryModels.textContent='↻ Reload catalogue';retryModels.title='Reload provider and model catalog';modelPopover.append(retryModels);
retryModels.onclick=()=>void initializeChatModels();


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

function fmtTokens(n:number){return n>=1000?(n/1000).toFixed(1).replace(/\.0$/,'')+'K':String(n);}

function fmtPricePerMillion(n:number){return typeof n==='number'&&Number.isFinite(n)?'$'+(n*1e6).toFixed(2):'—';}
function refreshModelChoices(){
 const provider=chatProvider().value,previous=chatModel().value;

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

function updateModelButtonLabel(){
 const option=chatModel().selectedOptions[0];
 const explicit=!!(option&&option.value);
 const label=explicit?(option!.textContent||'Worker default'):'Worker default';
 el('hc-model-button-label').textContent=label;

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

const modelButton=el('hc-model-button'),usageChip=el('hc-usage-chip'),toolsButton=el('hc-tools-button') as HTMLButtonElement,toolsPopover=el('hc-tools-popover') as HTMLElement;
function closePopovers(){
 modelPopover.hidden=true;usagePopover.hidden=true;toolsPopover.hidden=true;
 modelButton.setAttribute('aria-expanded','false');usageChip.setAttribute('aria-expanded','false');toolsButton.setAttribute('aria-expanded','false');
}
modelButton.onclick=()=>{
 const wasOpen=!modelPopover.hidden;
 closePopovers();
 if(!wasOpen){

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

   const anchored=typeof record.context_anchor_tokens==='number'?record.context_anchor_tokens:null;
   const occupied=anchored!==null?anchored:(typeof record.turn_input_tokens==='number'?record.turn_input_tokens:record.input_tokens);
  
   const provenance=record.model_source==='worker_config'
     ?" The model is the worker's configured default — the runtime did not name one for this turn."
     :'';
   const calls=typeof record.api_call_count==='number'?` across ${record.api_call_count.toLocaleString()} calls`:'';
   const basis=anchored!==null
     ?"This is the last request's prompt — the context actually occupied."
     :`This turn sent ${(occupied||0).toLocaleString()} input tokens${calls} (the runtime's cumulative counter, so it can exceed one window).`;
   if(typeof record.context_window!=='number'&&typeof occupied==='number'){
 
      context.title='The runtime did not report which model ran, so its context window is unknown — pick a model to have this measured';
   }
   if(typeof occupied==='number'&&typeof record.context_window==='number'&&record.context_window>0){

      if(occupied>record.context_window){
         context.textContent=`Context: ${fmtTokens(occupied)} input · window ${fmtTokens(record.context_window)}`;
         context.title=basis+' More than the model\'s '+record.context_window.toLocaleString()+' token window, so it cannot be shown as one utilisation figure.'+provenance;
         if(mContext)mContext.textContent=`Context: ${fmtTokens(occupied)} input · window ${fmtTokens(record.context_window)}`;
      } else {
         const ratio=Math.min(100,100*occupied/record.context_window);
         context.textContent=`Context: ${fmtTokens(occupied)} / ${fmtTokens(record.context_window)} — ${ratio.toFixed(0)}%`;
         context.title=basis+' Against the model\'s '+record.context_window.toLocaleString()+' token window.'+provenance;
         progress.value=ratio;progress.hidden=false;
   
         progress.className=ratio>=90?'crit':ratio>=70?'warn':'ok';
         if(mContext)mContext.textContent=`Context: ${ratio.toFixed(0)}%`;
      }
   }
   if(typeof occupied==='number'&&mTokens){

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

let runningNow:boolean|null=null;
function setRunning(running:boolean){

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

function liveBubbleText(taskId:string,text:string):string{
 if(flowSource!=='read'||flowTask!==taskId||!text)return text;
 const t=traces.get(taskId);if(!t)return text;
 let covered='';
 for(const s of t.steps){if(s.kind==='thought'||s.kind==='text')covered+=s.text;}
 if(!covered)return text;
 if(text.startsWith(covered))return text.slice(covered.length).replace(/^\s+/,'');

 return text;
}
let bubblePaintTimer:number|undefined;
function paintLiveBubble(taskId:string):void{
 if(!liveBubble)return;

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

type ScrollAnchor={task:string;role:'user'|'assistant';into:number};
function bubbleKey(el:HTMLElement){return el.dataset.taskId||'';}
function bubbleRole(el:HTMLElement):'user'|'assistant'{return el.classList.contains('user')?'user':'assistant';}
function bubbleList(){return Array.from(messages.querySelectorAll<HTMLElement>('article.hc-bubble[data-task-id]'));}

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

let hcRenderGeneration=0;

let hcRenderedThread='';
async function render(forceBottom=false){
  const generation=++hcRenderGeneration;
  const thread=conversationId;
  paintThreadTitle();

  window.dispatchEvent(new CustomEvent('hc-conversation-changed',{detail:conversationId}));
  const topBefore=messages.scrollTop;
  const anchor=scrollAnchor();
  const threadChanged=thread!==hcRenderedThread;
  const follow=(forceBottom&&threadChanged)||followBottom()||messages.querySelector('.hc-empty')!==null||messages.childElementCount===0;
  const restore=()=>{requestAnimationFrame(()=>{
    if(generation!==hcRenderGeneration||thread!==conversationId)return;
    if(follow){messages.scrollTop=messages.scrollHeight;return;}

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
  
    const newestTask=[...data.turns].reverse().find(t=>t.task_id)?.task_id;
    void refreshChatUsage(activeTask||newestTask||'');

    for(const t of data.turns){
     if(t.role!=='assistant'||!t.task_id)continue;
     let tr=traces.get(t.task_id);
     if(!tr){hydrateTrace(t.task_id);continue}
     if(!tr.steps.length)continue;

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

    if(follow)messages.scrollTop=messages.scrollHeight;
    else if(!applyAnchor(anchor))messages.scrollTop=topBefore;
    restore();
  }catch(err){feedback.textContent='History unavailable: '+String(err)}
}
const threadTitles=new Map<string,string>();

function paintThreadTitle(){const t=el('hc-thread-title');if(!t)return;const known=conversationId?threadTitles.get(conversationId):'';t.textContent=known||(conversationId?`Conversation ${conversationId.slice(0,8)}`:'New conversation');}

let threadCache:Conversation[]=[];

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

 if(taskId)await hydrateTraceNow(taskId,true,false);

 await render();
}

function setText(node:Element|null,text:string):void{if(node&&node.textContent!==text)node.textContent=text;}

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

if(e.type==='hermes.reasoning'){const delta=e.payload?.text;if(typeof delta==='string')showExplicitThought(e.task_id||'',delta);return;}
if(e.type==='hermes.session_usage'){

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

function openChat(){void render(true);void refreshThreads();void adoptRunningTask();if(!fanoutWired)connect()}
window.addEventListener('hermes:chat-open',()=>openChat());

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

const jumpLatest=el('hc-jump-latest') as HTMLButtonElement;
messages.addEventListener('scroll',()=>{jumpLatest.hidden=followBottom();},{passive:true});
jumpLatest.onclick=()=>{messages.scrollTo({top:messages.scrollHeight,behavior:'smooth'});jumpLatest.hidden=true;};
el('hc-details').onclick=()=>el('hc-events').hidden=!el('hc-events').hidden;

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

function autogrow(){const box=el('hc-input') as HTMLTextAreaElement;box.style.height='auto';const cap=Math.round(window.innerHeight*0.42);box.style.height=Math.min(box.scrollHeight,cap)+'px';}
(el('hc-input') as HTMLTextAreaElement).addEventListener('input',()=>{saveChatDraft();autogrow()});

restoreChatDraft();
window.addEventListener('resize',()=>autogrow());

const byClassOrId=(id:string)=>document.getElementById(id)||document.querySelector<HTMLElement>('.'+id);

initChatAttach();

(el('hc-send') as HTMLButtonElement).addEventListener('click',ev=>{
  if((el('hc-send') as HTMLButtonElement).dataset.mode==='stop'){ev.preventDefault();el('hc-stop').click();}
});
setInterval(()=>{if(activeTask)void pollTask();else void adoptRunningTask()},1500);

setInterval(()=>{if(!document.hidden)void refreshChatBalance()},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshChatBalance()});

let traceReadAt=0;

setInterval(()=>{if(!activeTask)return;const now=Date.now();if(now-traceReadAt<3000)return;traceReadAt=now;hydrateTrace(activeTask,true);},1000);


export function hostChatRootIn(target: HTMLElement | null): void {
  const dest = target ?? document.getElementById('chat-focus-host') ?? document.body;
  if (root.parentElement !== dest) dest.append(root);
  root.classList.toggle('in-focus-host', dest !== document.body);
}

