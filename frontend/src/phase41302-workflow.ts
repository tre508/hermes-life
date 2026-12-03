/** Phase 4.13.2 — readable Goals and Planning, using existing Hermes Life APIs.
 *
 * HL-UI-STATE-001: status labels come from the backend workflow resolver, and refreshing has a
 * visible lifecycle (loading / updated / up to date / failed) instead of silently re-rendering.
 */
import './phase41302-workflow.css';
import { makeRefresh } from './refresh-feedback.ts';
import { registerKindRenderer, setInspectorSelection } from './context-inspector.ts';
import { FQ, fqLine } from './five-questions.ts';
import { openWorkView, openTask } from './navigation-state.ts';
import { loadChains, mountLifecycleStrip } from './work-lifecycle.ts';
import type { Chain } from './work-lifecycle.ts';
import {
  tabStrip, searchInput, tableHead, sectionHeading, badge,
  emptyState, toolbarRow, refreshButton, actionButton, titleLine,
} from './work-records.ts';
type Obj=Record<string,unknown>;
/** §6 buckets: one classification per goal — never a misleading generic Running. */
type Group='decision'|'waiting'|'running'|'blocked'|'completed'|'accepted'|'stopped'|'all';
const el=(id:string)=>document.getElementById(id);
const str=(v:unknown)=>typeof v==='string'?v:String(v??'');
const records=(v:unknown,keys:string[]):Obj[]=>{
 if(Array.isArray(v))return v as Obj[];
 if(v&&typeof v==='object')for(const k of keys){const a=(v as Obj)[k];if(Array.isArray(a))return a as Obj[]}
 return [];
};
const txt=(tag:string,text:string,cls='')=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n};
const button=(label:string,cb:()=>void)=>{const n=txt('button',label) as HTMLButtonElement;n.type='button';n.addEventListener('click',cb);return n};
const date=(value:unknown)=>{if(!value)return 'Date unavailable';const d=new Date(str(value));return Number.isFinite(d.valueOf())?d.toLocaleString():'Date unavailable'};
async function api(path:string,method='GET',body?:unknown){
 const init:RequestInit=body===undefined?{method}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
 const r=await fetch('/api'+path,init);const raw=await r.text();let value:unknown;
 try{value=raw?JSON.parse(raw):null}catch{value=raw}
 if(!r.ok)throw new Error(`${r.status}: ${typeof value==='object'&&value&&'detail' in value?str((value as Obj).detail):str(value).slice(0,220)}`);
 return value;
}
// ---- workflow status (HL-UI-STATE-001) -------------------------------------
const wf=(r:Obj)=>(r.workflow&&typeof r.workflow==='object'?r.workflow as Obj:null);
const status=(r:Obj)=>str(wf(r)?.status||r.state||'unknown');
const reason=(r:Obj)=>str(wf(r)?.reason||'');
const nextAction=(r:Obj)=>str(wf(r)?.next_action||'none');
const stage=(r:Obj)=>str(wf(r)?.stage||'in_progress');
const recordState=(r:Obj)=>str(r.state||'unknown').toLowerCase();
function group(r:Obj):Exclude<Group,'all'>{
 const s=status(r).toLowerCase();
 const action=nextAction(r).toLowerCase();
 // §6 ordering: a pending human decision outranks everything; "accepted" means the
 // candidate is approved but NOT applied to the host — a distinct resting state, not done.
 if(action==='approve_plan'||s.includes('plan ready')||s.includes('awaiting approval'))return 'decision';
 if(s.includes('accepted')||s.includes('awaiting build'))return 'accepted';
 if(s.includes('blocked'))return 'blocked';
 if(s.includes('queued'))return 'waiting';
 if(s.includes('failed')||s.includes('rejected')||s.includes('interrupted')||s.includes('cancelled'))return 'stopped';
 // A superseded goal is finished work (a later duplicate did it), never "running".
 if(s==='investigation complete'||s==='completed'||s.includes('superseded'))return 'completed';
 return 'running';
 }
 function taskOpen(taskId:string){
   openTask(taskId, { destination: 'results' });
 }
 function setBusy(node:HTMLButtonElement,promise:Promise<unknown>,after:()=>void,notify:(msg:string)=>void){
 node.disabled=true;void promise.then(()=>{after()}).catch(e=>notify(str(e))).finally(()=>{node.disabled=false});
}
// Redesign §6: Goals become a compact issue-management list (shared Work record
// kit). Presentation-only restructure — the data ownership, endpoints, derived
// helpers and every capability below are unchanged.
const GROUP_LABEL:Record<Exclude<Group,'all'>,string>={
 decision:'Needs decision',waiting:'Waiting',running:'Active',blocked:'Blocked',
 completed:'Completed investigations',accepted:'Accepted — not applied',stopped:'Failed / stopped'};
/** §6 tab set; the two resting buckets (decision, accepted) are visible under All. */
const GROUP_ORDER:Exclude<Group,'all'>[]=['decision','running','waiting','blocked','completed','accepted','stopped'];
const TAB_GROUPS:Exclude<Group,'all'>[]=['running','waiting','blocked','completed','stopped'];
function setupGoals(){
 const legacy=el('goal-list');if(!legacy||el('hl413-goals'))return false;
 const pane=txt('section','') as HTMLElement;pane.id='hl413-goals';pane.className='hl413-goals';legacy.insertAdjacentElement('beforebegin',pane);
 legacy.hidden=true;legacy.classList.add('hl413-hide-legacy');
 // Default to All: opening on an empty "Waiting" list while 22 goals exist reads as "nothing here".
 let data:Obj[]=[],filter:Group='all',query='',priority='',project='',notice='',selectedId='';
 let chains:Record<string,Chain>={},projByDiscovery=new Map<string,string>();
 // §6 wireframe: workspace header owns the title; [+ New goal] opens the real form.
 const head=txt('div','','hl413-goals-head');
 const toolbar=txt('div','','hl413-goals-toolbar');
 const tabs=txt('div','','hl413-goals-tabs');
 const statusNode=txt('p','','hl413-goals-status');
 const entries=txt('div','','hl413-goals-list');
 pane.append(head,toolbar,tabs,statusNode,entries);
 // Keep the original goal creation form and handlers, but put them behind a disclosure
 // that the [+ New goal] header action opens.
 const form=el('goal-form');let createDetails:HTMLDetailsElement|null=null;
 if(form&&!form.closest('#hl413-create-goal')){
  createDetails=document.createElement('details');createDetails.id='hl413-create-goal';createDetails.className='hl413-create';
  createDetails.append(txt('summary','Create a new goal'));form.parentElement?.insertBefore(createDetails,form);createDetails.append(form);
 }
 const refresh=makeRefresh({
  load:()=>api('/goals'),
  apply:(d)=>{data=records(d,['goals','items'])},
  count:(d)=>records(d,['goals','items']).length, noun:'goals', onChange:()=>render()});
 // Project column (§6) from real linkage only: goal → chain → discovery → project.
 const goalProject=(g:Obj):string=>{
  const chain=chains[str(g.id)];
  const dId=chain?(chain.discovery_id||''):'';
  return (dId&&projByDiscovery.get(dId))||'';
 };
 // PHASE-DEPTH: goal inspector card — state, origin prompt, next actions.
 registerKindRenderer('goal',(sel,body)=>{
  const g=data.find(x=>str(x.id)===sel.id);
  if(!g){body.append(txt('p','This goal is not loaded right now (it may have been removed).'));return}
  body.append(txt('strong',str(g.title)||`Goal ${sel.id.slice(0,8)}`));
  // §13: the goal's connected lifecycle, resolved from the shared chain index.
  const stripHost=txt('div','','lc-strip-host');void mountLifecycleStrip(stripHost,sel.id);body.append(stripHost);
  // Spec §10: the same questions the Goals list cards answer, from the same
  // records and the same derived-status helpers — no second truth.
  body.append(fqLine(FQ.status,`${str(g.state)} · priority ${str(g.priority)} · created ${date(g.created_at)}`));
  const p=str(g.prompt);
  body.append(fqLine(FQ.why,p?p.length>300?p.slice(0,300)+'…':p:'no goal prompt recorded'));
  body.append(fqLine(FQ.evidence,`derived status: ${status(g)}${reason(g)?` — ${reason(g)}`:''}`));
  body.append(button('Open in Goals',()=>openWorkView('goals')));
 });
 // UI-01: the controls this tab keeps visible must actually act. The previous main.ts wired
 // #goals-refresh, #autonomy-toggle and #goal-form; the per-tab refactor kept the markup and lost
 // the handlers, so a goal could not be created and the scheduler could not be operated. Nothing
 // here may display a state it has not read.
 // The pane renders its own Refresh (with a visible lifecycle), so the legacy duplicate is hidden
 // rather than wired twice — the same treatment Planning/Build give their legacy refresh buttons.
 const legacyRefresh=el('goals-refresh');
 if(legacyRefresh){legacyRefresh.style.display='none';legacyRefresh.setAttribute('aria-hidden','true');}
 const schedulerNodes=['autonomy-status','overview-autonomy-status'].map(el).filter(Boolean) as HTMLElement[];
 const toggle=el('autonomy-toggle') as HTMLButtonElement|null;
 let schedulerEnabled:boolean|null=null;
 function paintScheduler(error=''){
  const toggleLabel=schedulerEnabled===null?null:(schedulerEnabled?'Pause autonomy':'Enable autonomy');
  schedulerNodes.forEach(n=>{n.textContent=error?('Scheduler unavailable: '+error):(schedulerEnabled===null?'Scheduler state unknown':(schedulerEnabled?'Scheduler enabled':'Scheduler paused'))});
  if(toggle){toggle.textContent=toggleLabel||'Enable autonomy';toggle.disabled=schedulerEnabled===null}
 }
 async function readScheduler(){
  try{const state=await api('/autonomy') as Obj;schedulerEnabled=!!state.enabled;paintScheduler()}
  catch(e){schedulerEnabled=null;paintScheduler(str(e).slice(0,120))}
 }
 toggle?.addEventListener('click',()=>{
  if(schedulerEnabled===null)return;
  setBusy(toggle,api('/autonomy','PUT',{enabled:!schedulerEnabled}),()=>void readScheduler(),m=>{notice=m;render()});
 });
 const goalForm=el('goal-form') as HTMLFormElement|null;
 goalForm?.addEventListener('submit',(event)=>{
  event.preventDefault();
  const title=((el('goal-title') as HTMLInputElement|null)?.value||'').trim();
  const prompt=((el('goal-prompt') as HTMLTextAreaElement|null)?.value||'').trim();
  const priorityValue=Number((el('goal-priority') as HTMLInputElement|null)?.value||50);
  const feedback=el('goal-feedback');
  if(!title||!prompt){if(feedback)feedback.textContent='A goal needs a title and the exact task.';return}
  if(feedback)feedback.textContent='Adding goal…';
  const submit=goalForm.querySelector('button[type=submit]') as HTMLButtonElement|null;
  const added=(value:unknown)=>{const goal=records(value,['goal'])[0]||(value as Obj);goalForm.reset();
   if(feedback)feedback.textContent='Goal added'+((goal&&goal.id)?': '+str(goal.id).slice(0,8):'');
   void refresh.run()};
  const failed=(message:string)=>{if(feedback)feedback.textContent='Not added: '+message};
  if(submit)setBusy(submit,api('/goals','POST',{title,prompt,priority:priorityValue}),()=>added(null),failed);
  else void api('/goals','POST',{title,prompt,priority:priorityValue}).then(added).catch(e=>failed(str(e)));
 });
 paintScheduler();void readScheduler();
 // The search box is built once and reparented into the toolbar on re-render,
 // so typing keeps focus (rebuilding it per keystroke would blur the field).
 const search=searchInput('Search goals…',q=>{query=q;renderList()});
 // §6 filters. Priority reads the real numeric field; Project reads the chain
 // linkage (goal → discovery). Origin has NO backend field — not fabricated.
 const priorityRank=(g:Obj)=>Number(g.priority)||0;
 const priorityWord=(g:Obj)=>priorityRank(g)>=67?'High':priorityRank(g)>33&&priorityRank(g)<67?'Normal':priorityRank(g)>0?'Low':'—';
 const priorityMatch=(g:Obj)=>!priority
  ||(priority==='high'&&priorityRank(g)>=67)
  ||(priority==='normal'&&priorityRank(g)>33&&priorityRank(g)<67)
  ||(priority==='low'&&priorityRank(g)<=33&&priorityRank(g)>0);
 const projectMatch=(g:Obj)=>!project||goalProject(g)===project;
 const prioritySelect=document.createElement('select');
 prioritySelect.className='hl413-goals-filter';
 prioritySelect.setAttribute('aria-label','Filter by priority');
 prioritySelect.append(new Option('Priority',''),new Option('High','high'),new Option('Normal','normal'),new Option('Low','low'));
 prioritySelect.value=priority;
 prioritySelect.addEventListener('change',()=>{priority=prioritySelect.value;renderList()});
 let projectSelect=document.createElement('select');
 projectSelect.className='hl413-goals-filter';
 projectSelect.setAttribute('aria-label','Filter by project');
 projectSelect.addEventListener('change',()=>{project=projectSelect.value;renderList()});
 const visible=(g:Obj)=>(filter==='all'||group(g)===filter)
  &&priorityMatch(g)&&projectMatch(g)
  &&(!query||[str(g.title),str(g.prompt),str(g.id),goalProject(g)].join(' ').toLowerCase().includes(query));
 // §6 wireframe glyphs: one mark per bucket, matching the lifecycle marks.
 const GLYPH:Record<Exclude<Group,'all'>,string>={decision:'◉',running:'●',waiting:'◌',blocked:'⊘',completed:'✓',accepted:'✓',stopped:'■'};
 const goalRow=(goal:Obj)=>{
  const id=str(goal.id);
  const bucket=group(goal);
  const row=txt('div','','hl413-goals-row');
  if(id===selectedId)row.classList.add('hl413-goals-row-selected');
  if(bucket==='completed'||bucket==='stopped')row.classList.add('hl413-goals-row-dim');
  const goalCell=txt('div','','hl413-goals-goal');
  goalCell.append(txt('span',GLYPH[bucket],'hl413-goals-glyph hl413-goals-glyph-'+bucket));
  goalCell.append(txt('span',titleLine(str(goal.title)||'Untitled goal'),'hl413-goals-title'));
  row.append(goalCell);
  row.append(txt('span',goalProject(goal)||'—','hl413-goals-cell'));
  row.append(txt('span',priorityWord(goal),'hl413-goals-cell'));
  row.append(badge(status(goal)));
  // Capabilities stay on the row (hover-revealed); the wireframe keeps rows clean.
  const actions:HTMLElement[]=[];
  if(goal.task_id)actions.push(actionButton('View answer & evidence',()=>taskOpen(str(goal.task_id))));
  const action=nextAction(goal);
  if(action==='open_review')actions.push(actionButton('Review candidate',()=>openWorkView('builds')));
  if(action==='start_build'||action==='approve_plan')actions.push(actionButton('Open in Build',()=>openWorkView('builds')));
  if(['pending','interrupted'].includes(recordState(goal))){
   const b=actionButton('Cancel',()=>{
    if(!window.confirm('Cancel this goal?'))return;
    setBusy(b,api(`/goals/${encodeURIComponent(id)}/cancel`,'POST'),()=>void refresh.run(),m=>{notice=m;render()});
   });actions.push(b);
  }
  if(['failed','interrupted'].includes(recordState(goal))){
   const b=actionButton('Retry',()=>{
    setBusy(b,api(`/goals/${encodeURIComponent(id)}/retry`,'POST'),()=>void refresh.run(),m=>{notice=m;render()});
   });actions.push(b);
  }
  if(actions.length){const cell=txt('div','','hl413-goals-actions');for(const a of actions)cell.append(a);row.append(cell)}
  // §13 per-row linked lifecycle, resolved from the shared chain index.
  const stripHost=txt('div','','lc-strip-host hl413-goals-strip');
  void mountLifecycleStrip(stripHost,id);
  row.append(stripHost);
  row.classList.add('hl413-goals-row-clickable');
  row.setAttribute('role','button');row.setAttribute('tabindex','0');
  row.addEventListener('click',()=>{selectedId=id;setInspectorSelection({kind:'goal',id});renderList()});
  row.addEventListener('keydown',(ev)=>{if((ev as KeyboardEvent).key==='Enter'||(ev as KeyboardEvent).key===' '){ev.preventDefault();selectedId=id;setInspectorSelection({kind:'goal',id});renderList()}});
  return row;
 };
 function renderList(){
  entries.replaceChildren();
  if(refresh.phase==='error'&&!data.length){
   entries.append(emptyState('Goals could not be loaded',refresh.error));return}
  const pool=data.filter(visible);
  if(!pool.length){
   entries.append(data.length
    ?emptyState('No goals in this view','Nothing matches the current tab, filter or search — clear them or pick All.')
    :emptyState('No goals yet','Create the first goal with [+ New goal] above.'));
   return}
  if(filter==='all'){
   for(const bucket of GROUP_ORDER){
    const rows=pool.filter(g=>group(g)===bucket);if(!rows.length)continue;
    entries.append(sectionHeading(`${GROUP_LABEL[bucket]} (${rows.length})`));
    for(const g of rows)entries.append(goalRow(g));
   }
  }else{
   entries.append(tableHead(['Goal','Status']));
   for(const g of pool)entries.append(goalRow(g));
  }
 }
 function render(){
  const refreshBtn=refreshButton(refresh.label(),()=>void refresh.run());
  refreshBtn.disabled=refresh.phase==='loading';
  const newBtn=actionButton('+ New goal',()=>{
   if(createDetails){createDetails.open=true;createDetails.scrollIntoView({block:'nearest'});
     (el('goal-title') as HTMLInputElement|null)?.focus()}
  });
  newBtn.classList.add('hl413-goals-new');
  head.replaceChildren(toolbarRow([],[newBtn,refreshBtn]));
  toolbar.replaceChildren(search,projectSelect,prioritySelect);
  tabs.replaceChildren(tabStrip([
   {id:'all',label:'All',count:data.length},
   ...TAB_GROUPS.map(k=>({id:k,label:GROUP_LABEL[k],count:data.filter(g=>group(g)===k).length})),
  ],filter,id=>{filter=id as Group;render()}));
  const feedback=refresh.statusText();
  statusNode.textContent=`${notice||feedback||'Not refreshed yet'}${refresh.checkedAt?' · Checked '+date(refresh.checkedAt):''} · ${data.length} total goals`;
  statusNode.dataset.state=refresh.phase==='error'?'error':'ok';
  renderList();
 }
 render();void refresh.run();
 // §6 Project column: resolve chains + discovery projects, then re-render with them.
 void (async()=>{try{
  const [chainMap,discoveries]=await Promise.all([loadChains(true),api('/discoveries')]);
  chains=chainMap;projByDiscovery=new Map(records(discoveries,['discoveries','items','records']).map(d=>[str(d.id),str(d.project)]));
  const projects=[...new Set(data.map(goalProject).filter(Boolean))].sort();
  projectSelect.replaceChildren(new Option('Project',''),...projects.map(p=>new Option(p,p)));
  projectSelect.value=project;renderList();
 }catch{/* column reads '—' without the linkage; the list itself still works */}})();
 window.setInterval(()=>{if(document.contains(pane)){void refresh.run();void readScheduler()}},30000);return true;
}
function setupPlanning(){
const legacy=el('plans-list');if(!legacy||el('hl413-plans'))return false;
const pane=txt('section','') as HTMLElement;pane.id='hl413-plans';pane.className='hl413-flow';legacy.insertAdjacentElement('beforebegin',pane);
// Retain the old plan list for legacy 'Create plan' actions, but move it into disclosure.
const old=document.createElement('details');old.className='hl413-create';old.append(txt('summary','Manual plan creation / older controls'));
legacy.parentElement?.insertBefore(old,legacy);old.append(legacy);
let plans:Obj[]=[],filter:'attention'|'approved'|'all'='attention',notice='';
const head=txt('div','','hl413-flow-head');const summary=txt('p','','hl413-flow-meta');const tabs=txt('div','','hl413-flow-tabs');const list=txt('div','','hl413-flow-list');
pane.append(head,summary,tabs,list);
const refresh=makeRefresh({
 load:()=>api('/investigation-plans'), apply:(d)=>{plans=records(d,['plans','items'])},
 count:(d)=>records(d,['plans','items']).length, noun:'plans', onChange:()=>render()});
function render(){
 const refreshButton=button(refresh.label(),()=>void refresh.run());refreshButton.disabled=refresh.phase==='loading';
 head.replaceChildren(txt('h2','Investigation plans'),refreshButton);
 const awaiting=plans.filter(p=>status(p)==='Plan ready').length;
 const approved=plans.filter(p=>status(p)==='Awaiting build').length;
 const superseded=plans.filter(p=>status(p)==='Superseded').length;
 const feedback=refresh.statusText();
 summary.textContent=`${notice||feedback||'Not refreshed yet'} · ${awaiting} awaiting approval · ${approved} awaiting build${superseded?' · '+superseded+' superseded':''}${refresh.checkedAt?' · Checked '+date(refresh.checkedAt):''}`;
 summary.dataset.state=refresh.phase==='error'?'error':'ok';
 tabs.replaceChildren();for(const [kind,label] of [['attention','Needs attention'],['approved','Approved'],['all','All plans']] as const){const b=button(label,()=>{filter=kind;render()});b.setAttribute('aria-pressed',String(filter===kind));tabs.append(b)}
 list.replaceChildren();
 if(refresh.phase==='error'&&!plans.length){list.append(txt('p','Plans could not be loaded: '+refresh.error,'hl413-flow-empty'));return}
 const visible=plans.filter(p=>{
   const s=status(p);
   if(filter==='all')return true;
   if(filter==='approved')return s==='Awaiting build'||s==='Completed'||s.startsWith('Awaiting review')||s.startsWith('Building')||s.startsWith('Testing');
   return s==='Plan ready'||s==='Awaiting build'||s.startsWith('Awaiting review');
 });
 if(!visible.length){list.append(txt('p','No plans in this status.','hl413-flow-empty'));return}
 for(const p of visible){const card=txt('article','','hl413-flow-card');let report:Obj={};
  try{const parsed=typeof p.report==='string'?JSON.parse(p.report):p.report;if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))report=parsed as Obj}catch{}
  const top=txt('div','','hl413-flow-card-head');top.append(txt('strong',str(report.summary||'Investigation plan')),txt('span',status(p),'hl413-flow-chip hl413-flow-chip-'+stage(p)));card.append(top);
  card.append(txt('p',`Created ${date(p.created_at)} · Plan ${str(p.id).slice(0,8)} · Investigation task ${str(p.task_id).slice(0,8)} · record state: ${recordState(p)}`,'hl413-flow-meta'));
  if(reason(p))card.append(txt('p',reason(p),'hl413-flow-meta'));
  const details=document.createElement('details');details.className='hl413-flow-details';details.append(txt('summary','Review evidence, steps and acceptance criteria'));
  for(const [key,label] of [['evidence','Evidence'],['steps','Implementation steps'],['acceptance_criteria','Acceptance criteria'],['risks','Risks']] as const){const items=report[key];if(!Array.isArray(items)||!items.length)continue;details.append(txt('h4',label));const ul=document.createElement('ul');for(const item of items)ul.append(txt('li',str(item)));details.append(ul)}
  if(!details.querySelector('ul'))details.append(txt('pre',str(p.report)));
  card.append(details);const actions=txt('div','','hl413-flow-actions');
  if(p.task_id)actions.append(button('View investigation task',()=>taskOpen(str(p.task_id))));
  const action=nextAction(p);
  if(action==='approve_plan'){
   const b=button('Approve plan',()=>{
    if(!details.open){details.open=true;details.scrollIntoView({block:'nearest'});return}
    if(!window.confirm('Approve this investigation plan for candidate implementation? This does not apply any changes to the host.'))return;
    setBusy(b,api(`/investigation-plans/${encodeURIComponent(str(p.id))}/approve`,'POST'),()=>void refresh.run(),m=>{notice=m;render()});
   });actions.append(b)
  }
  if(action==='start_build')actions.append(txt('span','Approved and waiting for its build. Open Build to start it (one click, no project to type).','hl413-flow-meta'));
  if(action==='open_review'||stage(p)==='build')actions.append(txt('span','A candidate exists for this plan: review it in Build.','hl413-flow-meta'));
  if(status(p)==='Superseded')actions.append(txt('span','Superseded by a completed duplicate of the same finding — no work needed.','hl413-flow-meta'));
  card.append(actions);list.append(card);
 }
}
render();void refresh.run();window.setInterval(()=>{if(document.contains(pane))void refresh.run()},30000);return true;
}
let tries=0;const install=()=>{const goals=setupGoals(),planning=setupPlanning();if((goals||el('hl413-goals'))&&(planning||el('hl413-plans')))window.clearInterval(timer);else if(++tries>50)window.clearInterval(timer)};
const timer=window.setInterval(install,300);install();
