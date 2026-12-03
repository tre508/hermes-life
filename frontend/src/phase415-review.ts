/** HL-FLOW-005: one coherent Planning/Build status, evidence and approval surface.
 *  Redesign §7/§9/§10: Plans render as master-detail, Builds as a CI-style run
 *  list with a full-page detail view, and the candidate-review engine is also
 *  hostable inside the dedicated Reviews workspace (work-reviews.ts) instead of
 *  Reviews only redirecting to Builds. Presentation-only: state derivation,
 *  endpoints, gating and the single-owner mutation contracts are unchanged. */
import './phase415-review.css';
import { makeRefresh } from './refresh-feedback.ts';
import { openWorkView, openTask, setSelection, getSelection } from './navigation-state.ts';
import { registerKindRenderer, registerSummaryProvider, rerenderInspector } from './context-inspector.ts';
import { deriveBuildStages, testOutcome, decisionLabel } from './build-lifecycle.ts';
import { recordRow, searchInput, tabStrip, tableHead, emptyState, titleLine, shortStamp, badge, type TabDef } from './work-records.ts';
import { mountLifecycleStrip } from './work-lifecycle.ts';
type Rec=Record<string,unknown>;
const $=(id:string)=>document.getElementById(id);
const s=(x:unknown)=>typeof x==='string'?x:String(x??'');
const list=(x:unknown):Rec[]=>Array.isArray(x)?x as Rec[]:(x&&typeof x==='object'?((x as Rec).items as Rec[]||[]):[]);
const node=(tag:string,text='',className='')=>{const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n};
const btn=(label:string,cb:()=>void)=>{const b=node('button',label) as HTMLButtonElement;b.type='button';b.addEventListener('click',cb);return b};
const stamp=(x:unknown)=>{const d=new Date(s(x));return Number.isFinite(d.getTime())?d.toLocaleString():'Unknown'};
async function api(path:string,method='GET',body?:unknown):Promise<unknown>{
 const res=await fetch('/api'+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
 const raw=await res.text();let parsed:unknown;try{parsed=JSON.parse(raw)}catch{parsed=raw}
 if(!res.ok){let detail=parsed;if(parsed&&typeof parsed==='object'&&'detail' in parsed)detail=(parsed as Rec).detail;throw new Error(`${res.status}: ${s(detail).slice(0,500)}`)}
 return parsed;
}
const report=(p:Rec):Rec=>{try{const v=typeof p.report==='string'?JSON.parse(p.report):p.report;return v&&typeof v==='object'&&!Array.isArray(v)?v as Rec:{}}catch{return {}}};
const arr=(x:unknown):string[]=>Array.isArray(x)?x.map(s):[];
function bullets(parent:HTMLElement,title:string,values:string[]){if(!values.length)return;parent.append(node('h4',title));const ul=node('ul');values.forEach(v=>ul.append(node('li',v)));parent.append(ul)}
function status(run?:Rec,decision?:Rec){
 if(decision){const d=s(decision.decision);if(d==='accepted')return s(run?.state)==='applied'?'Applied to host working tree':'Accepted for separate application';return d==='rejected'?'Rejected':'Revision requested'}
 if(!run)return 'Approved · implementation not started';
 const st=s(run.state);
 return ({preparing:'Preparing isolated workspace',testing_baseline:'Testing original baseline',implementing:'Hermes is editing candidate',evaluating:'Running independent evaluation',candidate_passed:'Candidate passed · awaiting human review',candidate_failed:'Candidate tests failed',evaluation_error:'Test environment/evaluator error',failed:'Implementation failed'} as Record<string,string>)[st]||st;
}
/** Compact row/detail label for a run state (the long sentence stays in status()). */
function shortRunState(run:Rec,decision?:Rec):string{
 if(decision)return decisionLabel(decision)||s(decision.decision);
 const st=s(run.state);
 return ({preparing:'Preparing',testing_baseline:'Testing baseline',implementing:'Implementing',evaluating:'Evaluating',candidate_passed:'Awaiting review',candidate_failed:'Candidate failed',evaluation_error:'Evaluator error',failed:'Failed'} as Record<string,string>)[st]||st;
}
const busyStates=new Set(['preparing','testing_baseline','implementing','evaluating']);
// HL-UI-STATE-001: the backend resolver decides the label; these helpers only read it.
const wfOf=(r:Rec|undefined|null)=>(r&&typeof r.workflow==='object'?r.workflow as Rec:null);
const wfStatus=(r:Rec|undefined|null)=>s(wfOf(r)?.status);
const wfReason=(r:Rec|undefined|null)=>s(wfOf(r)?.reason);
const wfNext=(r:Rec|undefined|null)=>s(wfOf(r)?.next_action)||'none';
const chip=(r:Rec|undefined|null,fallback:string)=>wfStatus(r)||fallback;
/** One-line plan title: the generated summary's FIRST SENTENCE only, cut at a
 *  word boundary — the full generated paragraph never becomes the title (§1/§7). */
const planTitle=(p:Rec)=>{
 const raw=s(report(p).summary).replace(/\s+/g,' ').trim();
 const firstSentence=raw.split(/(?<=[.!?])\s/)[0]||raw;
 return titleLine(firstSentence,64)||`Plan ${s(p.id).slice(0,8)}`;
};
let plans:Rec[]=[],runs:Rec[]=[],decisionMap=new Map<string,Rec>(),revisionMap=new Map<string,Rec>(),verificationMap=new Map<string,Rec>(),last='',error='',loading=false;
let reviewRun:Rec|null=null,reviewData:Rec|null=null,revisionData:Rec|null=null,verificationData:Rec|null=null,reviewError='',decisionMessage='',requestBusy=false,verifyBusy=false;
let verificationSettings:Rec|null=null; // HL-VERIFY-001: unattended revision policy
let editingPlanId:string|null=null; // tracks the fallback project input (only used when a plan has no resolvable project)
let planDraft=''; // what the user is typing into the fallback project input across re-renders
let planTab='all',planQuery='',selectedPlanId:string|null=null;
let buildTab='all',buildQuery='',selectedRunId:string|null=null;
let reviewTab='all';
function track(plan:Rec){return runs.find(r=>s(r.plan_id)===s(plan.id))}
function stateMessage(plan:Rec){const r=track(plan);const d=r?decisionMap.get(s(r.id)):undefined;
 if(s(plan.state)==='drafting')return 'Hermes is drafting this plan now. There is nothing to approve until it is finished.';
 if(s(plan.state)==='proposed')return 'Awaiting your plan approval. No coding has started.';
 if(!r)return s(plan.project)?`Approved. Ready to start the isolated implementation in worker project ${s(plan.project)}.`:'Approved, but this plan has no resolvable project. Enter the worker project name to start.';
 if(busyStates.has(s(r.state)))return 'Hermes is currently working. This status is refreshed automatically.';
 if(d)return 'Review decision recorded. Original project and host were not modified.';
 if(s(r.state)==='candidate_passed')return 'Independent candidate tests passed; review the code diff and each acceptance criterion.';
 if(s(r.state)==='evaluation_error')return 'Evaluation could not complete. Inspect the test runner and reevaluate the candidate.';
 if(s(r.state)==='candidate_failed')return 'Tests ran and failed. Inspect evidence or request a revision.';
 return s(r.error)||'Execution stopped; open Build for full details.';
}
function showTask(id:string){
  openTask(id, { destination: 'results' });
}

/* =====================================================================
 * PLANS — §7 master-detail: a compact, searchable plan list on the left,
 * the selected plan's full proposal (steps, criteria, verification plan,
 * authorization) and its approval controls on the right.
 * ===================================================================== */
function planGroup(p:Rec):'awaiting'|'approved'|'progress'{
 const r=track(p);
 if(s(p.state)==='proposed')return 'awaiting';
 if(r||wfStatus(p)==='Superseded')return 'progress';
 return 'approved';
}
function renderPlanning(){const root=$('hl415-planning');if(!root)return;root.replaceChildren();
 const head=node('div','','hl415-head');const pRefresh=btn(refreshCtl.label(),()=>void refresh());pRefresh.disabled=refreshCtl.phase==='loading';head.append(pRefresh);root.append(head);
 root.append(node('p',error||`${plans.length} plans · ${refreshCtl.statusText()||'Not refreshed yet'} · Checked ${stamp(refreshCtl.checkedAt||last)}`,'hl415-caption'));
 if(!plans.length){root.append(emptyState(refreshCtl.phase==='loading'?'Loading plans…':'No investigation plans yet.','Plans appear here once an investigation produces an evidence-backed proposal.'));return}
 if(!selectedPlanId||!plans.some(p=>s(p.id)===selectedPlanId))selectedPlanId=s(plans[0].id);
 const tabs:TabDef[]=[{id:'all',label:'All',count:plans.length},{id:'awaiting',label:'Awaiting approval'},{id:'approved',label:'Approved'},{id:'progress',label:'In progress'}];
 for(const t of tabs){if(t.count===undefined)t.count=plans.filter(p=>planGroup(p)===(t.id as 'awaiting'|'approved'|'progress')).length}
 const toolbar=node('div','','hl415-toolbar');
 toolbar.append(searchInput('Search plans…',(q)=>{planQuery=q;renderPlanning()},planQuery));
 const strip=tabStrip(tabs,planTab,(id)=>{planTab=id;renderPlanning()});
 toolbar.append(strip);root.append(toolbar);
 const split=node('div','','hl415-split');
 const listPane=node('div','','hl415-listpane');const q=planQuery;
 const visible=plans.filter(p=>(planTab==='all'||planGroup(p)===planTab)&&(!q||(planTitle(p)+' '+s(p.project)+' '+s(p.id)).toLowerCase().includes(q)));
 if(!visible.length)listPane.append(emptyState('No plans match this view.','Adjust the tab or search to see other proposals.'));
 for(const p of visible){
  const r=track(p);const d=r?decisionMap.get(s(r.id)):undefined;
  listPane.append(recordRow({
   title:planTitle(p),
   meta:`${s(p.project)||'no project'} · created ${stamp(p.created_at)}`,
   state:chip(p,status(r,d)),
   selected:s(p.id)===selectedPlanId,
   dim:wfStatus(p)==='Superseded',
   onSelect:()=>{selectedPlanId=s(p.id);setSelection('plans',{kind:'plan',id:s(p.id)});renderPlanning()},
  }));
 }
 split.append(listPane);
 const plan=plans.find(p=>s(p.id)===selectedPlanId);
 const detail=node('article','','hl415-detail');
 if(!plan){detail.append(emptyState('Select a plan.','Its proposal, verification plan and approval controls open here.'));split.append(detail);root.append(split);return}
 renderPlanDetail(detail,plan);
 split.append(detail);root.append(split);
}
type PlanDetailTab='overview'|'steps'|'evidence'|'verification';
let planDetailTab:PlanDetailTab='overview';
const PLAN_TABS:Array<[PlanDetailTab,string]>=[['overview','Overview'],['steps','Steps'],['evidence','Evidence'],['verification','Verification']];
function detailSection(title:string,build:(body:HTMLElement)=>void):HTMLElement{
 const section=node('div','','hl415-plan-section');
 section.append(node('h4',title,'hl415-plan-h'));
 const body=node('div','','hl415-plan-body');build(body);section.append(body);
 return section;
}
function renderPlanDetail(card:HTMLElement,p:Rec){
 const r=track(p);const d=r?decisionMap.get(s(r.id)):undefined;const spec=report(p);
 // §7: concise title + project + ONE status badge; approval controls stay
 // directly under the header so they are visible while the plan is read.
 // §7 header: concise title over its project, then a single tone-coded status
 // badge to the right — the workspace header, not a card slab.
 const top=node('div','','hl415-row hl415-plan-head');
 const titleBlock=node('div','','hl415-title-block');
 titleBlock.append(node('h3',planTitle(p),'hl415-detail-title'));
 if(s(p.project))titleBlock.append(node('span',s(p.project),'hl415-plan-project'));
 top.append(titleBlock,badge('● '+chip(p,status(r,d))));
 card.append(top);
 card.append(node('p',`Plan ${s(p.id).slice(0,8)} · Created ${stamp(p.created_at)}`,'hl415-caption'));
 // §13: the plan's connected lifecycle, resolved from the shared chain index.
 const planStrip=node('div','','lc-strip-host');planStrip.dataset.recordId=s(p.id);void mountLifecycleStrip(planStrip,s(p.id));card.append(planStrip);
 // State-gated actions (§10: decision buttons only when the actual state permits them).
 const actions=node('div','','hl415-actions');
 if(p.task_id)actions.append(btn('Investigation answer',()=>showTask(s(p.task_id))));
 if(s(p.state)==='proposed')actions.append(btn('Approve plan',()=>{if(!confirm('Approve this plan? Approval authorizes isolated implementation only; it does not modify host source.'))return;void action(`/investigation-plans/${encodeURIComponent(s(p.id))}/approve`,'POST')}));
 if(s(p.state)==='approved'&&!r){
  const wrap=node('div','','hl415-actions');
  const planId=s(p.id);
  // HL-FLOW-005: the plan's lineage already names its project, so there is nothing to
  // retype. The input survives only for the broken-lineage case the server cannot resolve.
  const derived=s(p.project);
  let manual:HTMLInputElement|undefined;
  if(!derived){
    const input=node('input') as HTMLInputElement;
    input.type='text';
    input.placeholder='Worker project name (e.g. hermes-life-test)';
    input.setAttribute('aria-label','Worker project name');
    // The 5s refresh re-renders this view; keep what is being typed.
    if(editingPlanId===planId&&planDraft)input.value=planDraft;
    input.addEventListener('focus',()=>{editingPlanId=planId});
    input.addEventListener('input',()=>{planDraft=input.value});
    input.addEventListener('blur',()=>{planDraft=input.value;if(editingPlanId===planId)editingPlanId=null});
    manual=input;wrap.append(input);
  }
  const b=btn(derived?`Start isolated implementation in ${derived}`:'Start isolated implementation',()=>{
    const target=derived||(manual?manual.value.trim():'');
    if(!target)return alert('Enter a work-machine project name.');
    if(!confirm(`Start approved implementation in work-machine project ${target}?`))return;
    b.disabled=true;void api(`/implementations/from-plan/${encodeURIComponent(planId)}`,'POST',{project:target}).then(()=>void refresh()).catch(e=>{error=s(e);renderAll()}).finally(()=>{b.disabled=false});
  });
  wrap.append(b);
  actions.append(wrap)
 }
 if(r)actions.append(btn('View in Build',()=>{
     openWorkView('builds');
     selectedRunId=s(r.id);setSelection('builds',{kind:'build',id:s(r.id)});
     // Scroll to the run card after the view switch (handled by navigation-state subscriber)
     setTimeout(() => {
       document.getElementById('hl415-run-'+s(r.id))?.scrollIntoView({block:'nearest'});
       if(!document.getElementById('hl415-run-'+s(r.id))) openReview(r);
     }, 0);
   }));
 card.append(actions);
 // §7 authorization boundary, stated once next to the controls it governs.
 card.append(node('p','Approval authorizes isolated candidate implementation only — it never modifies the host.','hl415-caption'));
 // §7 detail tabs: Overview | Steps | Evidence | Verification.
 card.append(tabStrip(PLAN_TABS.map(([id,label])=>({id,label})),planDetailTab,(id)=>{planDetailTab=id as typeof planDetailTab;renderPlanning()}));
 const steps=arr(spec.steps),criteria=arr(spec.acceptance_criteria),evidence=arr(spec.evidence),risks=arr(spec.risks);
 const objective=s(spec.objective)||s(spec.summary)||wfReason(p);
 if(planDetailTab==='overview'){
  // §7 Overview = the readable full plan (Objective/Implementation/Acceptance/
  // Authorization), per HL-PLAN-001 — not a lone Status blurb.
  card.append(detailSection('Objective',(body)=>{
   body.append(node('p',objective||'No objective recorded for this plan.','hl415-caption'));
  }));
  card.append(detailSection('Status',(body)=>{
   body.append(node('p',wfReason(p)||stateMessage(p),'hl415-status'));
   if(wfNext(p)==='start_build')body.append(node('p','Next: start the build (one click, no project to type).','hl415-caption'));
   if(wfStatus(p)==='Superseded')body.append(node('p','Superseded by a completed duplicate of the same finding — no work needed.','hl415-caption'));
  }));
  card.append(detailSection('Implementation plan',(body)=>{
   if(!steps.length){body.append(node('p','This plan records no implementation steps.','hl415-caption'));return}
   const ol=node('ol','','hl415-plan-steps');
   steps.forEach((st,i)=>{const li=node('li','','hl415-plan-step');li.append(node('span','○','hl415-plan-step-mark'),node('span',`${i+1}. ${st}`));ol.append(li)});
   body.append(ol);
   body.append(node('p','Planned steps — per-step progress is not tracked.','hl415-caption'));
  }));
  card.append(detailSection('Acceptance criteria',(body)=>{
   if(!criteria.length){body.append(node('p','This plan defines no acceptance criteria — acceptance will be unavailable at review.','hl415-caption'));return}
   body.append(node('p',`${criteria.length} criteria recorded.`,'hl415-caption'));
   const ul=node('ul');criteria.forEach(v=>ul.append(node('li',v)));body.append(ul);
  }));
  card.append(detailSection('Authorization',(body)=>{
   body.append(node('p','Approving this plan authorizes isolated candidate implementation only — it never modifies the host. Applying changes to the host is a separate, explicit approval.','hl415-status'));
  }));
 }else if(planDetailTab==='steps'){
  card.append(detailSection('Implementation plan',(body)=>{
   if(!steps.length){body.append(node('p','This plan records no implementation steps.','hl415-caption'));return}
   const ol=node('ol','','hl415-plan-steps');
   steps.forEach((st,i)=>{const li=node('li','','hl415-plan-step');li.append(node('span','○','hl415-plan-step-mark'),node('span',`${i+1}. ${st}`));ol.append(li)});
   body.append(ol);
  }));
 }else if(planDetailTab==='evidence'){
  card.append(detailSection('Evidence',(body)=>{
   if(!evidence.length)body.append(node('p','No evidence recorded in this proposal.','hl415-caption'));
   const ul=node('ul');evidence.forEach(v=>ul.append(node('li',v)));if(evidence.length)body.append(ul);
  }));
  if(risks.length)card.append(detailSection('Risks',(body)=>{const ul=node('ul');risks.forEach(v=>ul.append(node('li',v)));body.append(ul)}));
 }else{
  card.append(detailSection('Acceptance criteria',(body)=>{
   if(!criteria.length){body.append(node('p','This plan defines no acceptance criteria — acceptance will be unavailable at review.','hl415-caption'));return}
   body.append(node('p',`${criteria.length} criteria recorded.`,'hl415-caption'));
   const ul=node('ul');criteria.forEach(v=>ul.append(node('li',v)));body.append(ul);
  }));
  if(p.deliverable_class){
   // HL-VERIFY-001: show what will be checked before the build starts.
   const planDetails=document.createElement('details');
   planDetails.append(node('summary',`Verification plan · ${s(p.criteria)} criteria · ${s(p.auto_verifiable)} auto-verifiable · ${s(p.deliverable_class)}`));
   const body=node('div');body.append(node('p','Loading compiled checks…','hl415-status'));planDetails.append(body);
   let loaded=false;
   planDetails.addEventListener('toggle',()=>{
    if(!planDetails.open||loaded)return;loaded=true;
    void api(`/investigation-plans/${encodeURIComponent(s(p.id))}/criteria`).then((data)=>{
     const rec=data as Rec;const rows=Array.isArray(rec.criteria)?rec.criteria as Rec[]:[];body.replaceChildren();
     body.append(node('p',`Deliverable: ${s(rec.deliverable_class)||'unclassified'}${rec.compiler_note?' · '+s(rec.compiler_note):''}`,'hl415-caption'));
     if(!rows.length){body.append(node('p','No compiled checks: every criterion will be reported unverified.','hl415-status'));return}
     const ul=node('ul');
     rows.forEach(r=>{const checks=Array.isArray(r.checks)?r.checks as Rec[]:[];const kinds=checks.length?checks.map(c=>s(c.kind)).join(', '):'interpretive';ul.append(node('li',`#${s(r.ordinal)} · ${kinds} · ${s(r.criterion_text)}`))});
     body.append(ul);
    }).catch(e=>{body.replaceChildren(node('p',s(e),'hl415-error'))});
   });
   card.append(planDetails);
  }else{
   card.append(node('p','No verification plan compiled for this plan yet.','hl415-caption'));
  }
 }
}

/* =====================================================================
 * BUILDS — §9 CI-style run list (Run · Project · Verification · Review ·
 * Updated) with a full-page run detail: stage rail derived from verified
 * records, test evidence and the Hermes report. The automatic-revision
 * setting lives under a compact Settings control, not above the list.
 * ===================================================================== */
function buildGroup(run:Rec):string{
 const st=s(run.state);
 if(decisionMap.has(s(run.id))||st==='applied')return 'history';
 if(busyStates.has(st))return 'running';
 if(st==='candidate_passed')return decisionMap.has(s(run.id))?'history':'awaiting';
 if(['candidate_failed','evaluation_error','failed'].includes(st))return 'failed';
 return 'other';
}
function stageRail(stages:ReturnType<typeof deriveBuildStages>):HTMLElement{
  const row=node('div','','hl415-progress hl415-stagerail');
  stages.forEach(st=>{
    const chipNode=node('span',st.label,`hl415-stage hl415-stage-${st.state}`);
    chipNode.title=st.note||st.label;
    if(st.note)chipNode.textContent=`${st.label} · ${st.note}`;
    row.append(chipNode);
  });
  return row;
}
type BuildDetailTab='overview'|'changed'|'tests'|'logs'|'revisions'|'evidence';
const BUILD_TABS:Array<[BuildDetailTab,string]>=[['overview','Overview'],['changed','Changed files'],['tests','Tests'],['logs','Logs'],['revisions','Revisions'],['evidence','Evidence']];
let buildDetailTab:BuildDetailTab='overview',buildProject='',buildSort='new';
function renderBuild(){const root=$('hl415-build');if(!root)return;root.replaceChildren();
 const head=node('div','','hl415-head');
 const bRefresh=btn(refreshCtl.label(),()=>void refresh());bRefresh.disabled=refreshCtl.phase==='loading';head.append(bRefresh);
 // HL-VERIFY-001 part D: whether a failed verification may queue a revision by itself.
 if(verificationSettings){
  const auto=verificationSettings.auto_revision===true;
  const settings=document.createElement('details');settings.className='hl415-settings';
  settings.append(node('summary','Settings'));
  const row=node('div','','hl415-actions');
  row.append(node('span',`Automatic revision on failed verification: ${auto?'on':'off'} (max ${s(verificationSettings.max_auto_revisions)} per run)`,'hl415-caption'));
  row.append(btn(auto?'Turn off':'Turn on',()=>{const next=!auto;void api('/verification/settings','PUT',{auto_revision:next}).then(()=>{verificationSettings={...verificationSettings,auto_revision:next};renderBuild()}).catch(e=>{error=s(e);renderAll()})}));
  settings.append(row);head.append(settings);
 }
 root.append(head);
 root.append(node('p',`${runs.length} implementation runs · ${refreshCtl.statusText()||'Not refreshed yet'} · Checked ${stamp(refreshCtl.checkedAt||last)} · Host changes require separate application`,'hl415-caption'));
 if(!runs.length){root.append(emptyState('No candidate runs yet.','Approve a plan in Planning and start its isolated implementation; runs appear here as they execute.'));return}
 // A persisted build selection (deep-link, inspector) reopens its detail view.
 const selected=runs.find(r=>s(r.id)===(selectedRunId??getSelection('builds')?.id));
 const tabs:TabDef[]=[{id:'all',label:'All',count:runs.length},{id:'running',label:'Running'},{id:'awaiting',label:'Awaiting review'},{id:'passed',label:'Passed'},{id:'failed',label:'Failed'},{id:'history',label:'History'}];
 for(const t of tabs){if(t.count===undefined)t.count=runs.filter(r=>buildGroup(r)===t.id).length}
 const toolbar=node('div','','hl415-toolbar');
 toolbar.append(searchInput('Search builds…',(q)=>{buildQuery=q;renderBuild()},buildQuery));
 // §9: Project filter over the real field; sort over the real timestamp.
 const projects=[...new Set(runs.map(r=>s(r.project)).filter(Boolean))].sort();
 const projectSelect=document.createElement('select');projectSelect.className='hl415-filter';projectSelect.setAttribute('aria-label','Filter by project');
 projectSelect.append(new Option('Project',''),...projects.map(p=>new Option(p,p)));
 projectSelect.value=buildProject;
 projectSelect.addEventListener('change',()=>{buildProject=projectSelect.value;renderBuild()});
 const sortSelect=document.createElement('select');sortSelect.className='hl415-filter';sortSelect.setAttribute('aria-label','Sort runs');
 sortSelect.append(new Option('Newest first','new'),new Option('Oldest first','old'));
 sortSelect.value=buildSort;
 sortSelect.addEventListener('change',()=>{buildSort=sortSelect.value;renderBuild()});
 toolbar.append(projectSelect,sortSelect,tabStrip(tabs,buildTab,(id)=>{buildTab=id;renderBuild()}));
 root.append(toolbar);
 if(selected){
  const back=btn('← Builds',()=>{selectedRunId=null;setSelection('builds',null);renderBuild()});
  root.append(back);
  renderBuildDetail(root,selected);
  return;
 }
 const q=buildQuery;
 const visible=runs
  .filter(r=>(buildTab==='all'||buildGroup(r)===buildTab)&&(!buildProject||s(r.project)===buildProject)&&(!q||(s(r.project)+' '+s(r.id)).toLowerCase().includes(q)))
  .sort((a,b)=>buildSort==='old'
    ?Date.parse(s(a.updated_at)||s(a.created_at)||'0')-Date.parse(s(b.updated_at)||s(b.created_at)||'0')
    :Date.parse(s(b.updated_at)||s(b.created_at)||'0')-Date.parse(s(a.updated_at)||s(a.created_at)||'0'));
 if(!visible.length){root.append(emptyState('No runs match this view.','Adjust the tab, project filter or search to see other implementation runs.'));return}
 root.append(tableHead(['Run','Project','Verification','Review','Updated']));
 // HL-WORK-001 M3: selecting a run row is a typed build selection — the
 // inspector shows THIS run, never the last-touched task.
 const activeId=getSelection('builds')?.id;
 for(const run of visible){
  const d=decisionMap.get(s(run.id));const verified=verificationMap.get(s(run.id));
  const row=node('div','','hl415-builds-row');
  if(s(run.id)===activeId)row.classList.add('hl415-builds-row-selected');
  if(buildGroup(run)==='history')row.classList.add('hl415-builds-row-dim');
  row.append(node('span','#'+s(run.id).slice(0,8),'hl415-builds-run'));
  row.append(node('span',s(run.project)||'—','hl415-builds-cell'));
  row.append(node('span',verified?s(verified.disposition):'—',verified?'hl415-builds-verified':'hl415-builds-cell'));
  row.append(node('span',d?decisionLabel(d):shortRunState(run),'hl415-builds-cell'));
  row.append(node('span',shortStamp(run.updated_at||run.created_at),'hl415-builds-cell'));
  row.classList.add('hl415-builds-row-clickable');
  row.setAttribute('role','button');row.setAttribute('tabindex','0');
  row.id='hl415-run-'+s(run.id);
  row.addEventListener('click',()=>{selectedRunId=s(run.id);setSelection('builds',{kind:'build',id:s(run.id)});buildDetailTab='overview';renderBuild()});
  row.addEventListener('keydown',(ev)=>{if((ev as KeyboardEvent).key==='Enter'||(ev as KeyboardEvent).key===' '){ev.preventDefault();selectedRunId=s(run.id);setSelection('builds',{kind:'build',id:s(run.id)});buildDetailTab='overview';renderBuild()}});
  root.append(row);
 }
}
function buildSection(title:string,build:(body:HTMLElement)=>void):HTMLElement{
 const section=node('div','','hl415-plan-section');
 section.append(node('h4',title,'hl415-plan-h'));
 const body=node('div','','hl415-plan-body');build(body);section.append(body);
 return section;
}
function renderBuildDetail(root:HTMLElement,run:Rec){
 const runId=s(run.id);const d=decisionMap.get(runId);const revisions=revisionMap.get(runId);
 const attempts=Array.isArray(revisions?.attempts)?revisions!.attempts as Rec[]:[];
 const verified=verificationMap.get(runId);
 // §9: flat full-page detail — no card slab between the user and the run.
 const card=node('article','','hl415-detail hl415-card-selected');card.id='hl415-run-'+runId;
 const top=node('div','','hl415-row');top.append(node('h3',s(run.project)||'Implementation run','hl415-detail-title'),node('span',status(run,d),'hl415-chip'));
 if(verified)top.append(node('span',`verification: ${s(verified.disposition)}`,'hl415-chip'));
 if(wfNext(run)==='open_review')top.append(node('span','next: review candidate','hl415-chip'));
 card.append(top);
 card.append(node('p',`Run ${runId.slice(0,8)} · Plan ${s(run.plan_id).slice(0,8)} · Started ${stamp(run.created_at)} · Updated ${stamp(run.updated_at)}`,'hl415-caption'));
 // §13: the run's connected lifecycle strip (discovery → … → review).
 const runStrip=node('div','','lc-strip-host');runStrip.dataset.recordId=runId;void mountLifecycleStrip(runStrip,runId);card.append(runStrip);
 // Each stage derives from verified execution records — never implied pass.
 card.append(stageRail(deriveBuildStages(run,d,verified)));
 // §9: actions stay at the top, visible while the detail is read.
 const actions=node('div','','hl415-actions');actions.append(btn('Review candidate changes',()=>void openReview(run)));
 if(!d&&['candidate_passed','candidate_failed','evaluation_error'].includes(s(run.state)))actions.append(btn('Reevaluate tests',()=>void action(`/implementations/${encodeURIComponent(runId)}/reevaluate`,'POST')));
 card.append(actions);
 card.append(node('p','Accepting a candidate authorizes separate application — it never modifies the host by itself.','hl415-caption'));
 card.append(tabStrip(BUILD_TABS.map(([id,label])=>({id,label})),buildDetailTab,(id)=>{buildDetailTab=id as BuildDetailTab;renderBuild()}));
 const body=node('div','','hl415-plan-body');card.append(body);
 if(buildDetailTab==='overview'){
  // §9 EVALUATION SUMMARY: baseline / candidate / latest revision outcomes,
  // derived from the stored test records — never implied pass.
  const evOutcome=testOutcome(run);
  body.append(node('h4','Evaluation summary','hl415-plan-h'));
  body.append(node('p',`Baseline: ${evOutcome.baseline} · Candidate: ${evOutcome.candidate}${attempts.length?` · Latest revision #${s(attempts[0].attempt)}: ${s(attempts[0].state)}`:''}`,'hl415-status'));
  if(attempts.length){const a=attempts[0];if(a.error)body.append(node('p',s(a.error),'hl415-error'))}
  if(run.error)body.append(node('p',s(run.error),'hl415-error'));
  body.append(node('p',d?'Review decision recorded. Original project and host were not modified.':'No review decision recorded yet.','hl415-caption'));
  body.append(node('h4','Changed files','hl415-plan-h'));
  body.append(node('p','Candidate workspace snapshot — open the "Changed files" tab for the full list, or "Review candidate changes" for the diff.','hl415-caption'));
 }else if(buildDetailTab==='changed'){
  const filesHost=node('div','');body.append(filesHost);
  void api(`/implementations/${encodeURIComponent(runId)}/review`).then((data)=>{
   const snap=(data as Rec)?.snapshot as Rec|null|undefined;
   if(!snap){filesHost.replaceChildren(node('p','No candidate workspace snapshot available for this run.','hl415-error'));return}
   filesHost.replaceChildren();
   body.append(node('p',`Changed files: ${s(snap.changed_files)}`,'hl415-status'));
   const fileNames=Array.isArray(snap.files)?snap.files as Rec[]:[];
   if(!fileNames.length){body.append(node('p','No file list recorded in the snapshot.','hl415-caption'));return}
   const ul=node('ul');fileNames.forEach(f=>ul.append(node('li',`${s(f.change)}: ${s(f.path)}`)));filesHost.append(ul);
   body.append(node('p','Full diff is in the candidate review — open "Review candidate changes".','hl415-caption'));
  }).catch(e=>filesHost.replaceChildren(node('p',s(e),'hl415-error')));
 }else if(buildDetailTab==='tests'){
  for(const key of ['baseline_json','candidate_json'] as const){let parsed:Rec={};try{parsed=JSON.parse(s(run[key]||'{}')) as Rec}catch{};
   body.append(node('h4',key==='baseline_json'?'Baseline tests':'Candidate tests','hl415-plan-h'));
   body.append(node('p',`Status: ${s(parsed.status||'not evaluated')} · Exit: ${s(parsed.exit_code)} · Interpreter: ${s(parsed.python)}`,'hl415-caption'));
   body.append(node('pre',s(parsed.output)||'No test output'));
  }
 }else if(buildDetailTab==='logs'){
  body.append(node('h4','Hermes implementation response','hl415-plan-h'));
  body.append(node('pre',s(run.response)||'Not available'));
  if(run.error)body.append(node('h4','Run error','hl415-plan-h')),body.append(node('pre',s(run.error)));
 }else if(buildDetailTab==='revisions'){
  if(!attempts.length){body.append(node('p','No revision attempts recorded for this run.','hl415-caption'))}
  for(const a of attempts){body.append(node('p',`Revision #${s(a.attempt)} · ${s(a.state)} · ${stamp(a.updated_at)}`,'hl415-status'));if(a.error)body.append(node('p',s(a.error),'hl415-error'))}
 }else{
  body.append(node('p',verified?`Disposition: ${s(verified.disposition)}${verified.blocker?' · blocker '+s(verified.blocker):''} · attempt ${s(verified.attempt)}`:'No verification recorded for this run yet.','hl415-status'));
  body.append(node('p','Per-criterion verdicts and executed checks live in the candidate review — open it with "Review candidate changes".','hl415-caption'));
 }
 root.append(card);
}
async function action(path:string,method:string,body?:unknown){error='';try{await api(path,method,body);await refresh()}catch(e){error=s(e);renderAll()}}

/* =====================================================================
 * CANDIDATE REVIEW ENGINE — single owner of the revision mutation. The
 * review section is hostable in two places: next to the Build list
 * (opened from Builds/Plans/inspector) or inside the dedicated Reviews
 * workspace (opened by work-reviews.ts via openReviewInReviews).
 * ===================================================================== */
let reviewHost:'builds'|'reviews'='builds';
function reviewSection():HTMLElement{let root=$('hl415-review');if(!root){root=node('section','','hl415');root.id='hl415-review';const anchor=$('hl415-build');if(anchor)anchor.insertAdjacentElement('afterend',root);else document.body.append(root)}return root}
function placeReview(){const root=reviewSection();
 if(reviewHost==='reviews'){const host=$('reviews-detail');if(host&&root.parentElement!==host)host.append(root)}
 else{const anchor=$('hl415-build');if(anchor&&root.previousElementSibling!==anchor)anchor.insertAdjacentElement('afterend',root)}
}
async function openReview(run:Rec,host:'builds'|'reviews'='builds'){reviewHost=host;reviewRun=run;reviewData=null;revisionData=null;verificationData=null;reviewError='';decisionMessage='';renderReview();try{const [review,revisions,verification]=await Promise.all([api(`/implementations/${encodeURIComponent(s(run.id))}/review`),api(`/implementations/${encodeURIComponent(s(run.id))}/revisions`),api(`/implementations/${encodeURIComponent(s(run.id))}/verification`)]);reviewData=review as Rec;revisionData=revisions as Rec;verificationData=verification&&typeof verification==='object'?verification as Rec:null}catch(e){reviewError=s(e)}renderReview()}
/** Open the review engine inside the Reviews workspace (redesign §10). */
export function openReviewInReviews(run:Rec){selectedRunId=null;void openReview(run,'reviews');const sec=reviewSection();sec.scrollIntoView({block:'nearest'})}
type ReviewDetailTab='overview'|'files'|'tests'|'criteria'|'history';
const REVIEW_TABS:Array<[ReviewDetailTab,string]>=[['overview','Overview'],['files','Files changed'],['tests','Tests'],['criteria','Acceptance criteria'],['history','History']];
let reviewDetailTab:ReviewDetailTab='overview';
let reviewDraft=''; // reviewer feedback survives the poll re-render
let reviewChecks:Record<string,boolean>={}; // legacy manual checklist survives re-renders
function renderReview(){const root=reviewSection();
 placeReview();
 root.replaceChildren();if(!reviewRun){root.hidden=true;return}root.hidden=false;
 const head=node('div','','hl415-head');
 head.append(node('h2',`${s(reviewRun.project)||'Implementation run'} · Candidate #${s(reviewRun.id).slice(0,8)}`,'hl415-detail-title'),btn(reviewHost==='reviews'?'Back to reviews list':'Close review',()=>{reviewRun=null;renderReview()}));
 root.append(head);
 // §13: the reviewed run's connected lifecycle, same index Builds and Plans use.
 const reviewStrip=node('div','','lc-strip-host');reviewStrip.dataset.recordId=s(reviewRun.id);void mountLifecycleStrip(reviewStrip,s(reviewRun.id));root.append(reviewStrip);
 if(reviewError)root.append(node('p',reviewError,'hl415-error'));
 if(!reviewData){root.append(node('p','Loading live work-machine snapshot and approval criteria…','hl415-status'));return}
 const data=reviewData;const run=data.run as Rec;const candidate=data.candidate as Rec;const baseline=data.baseline as Rec;const plan=data.plan as Rec;const snapshot=data.snapshot as Rec|null;const previous=data.decision as Rec|null;
 // §10 chips: what the verifier says and where the decision stands — one row.
 const chips=node('div','','hl415-actions');
 chips.append(node('span',`Verification: ${s(baseline?.status||'unknown')}`,'hl415-chip'));
 chips.append(node('span',`Review status: ${previous?s(previous.decision):'Awaiting decision'}`,'hl415-chip'));
 root.append(chips);
 // §10: tabbed decision workspace. The decision controls live in Overview so
 // they stay visible while every other tab is read.
 root.append(tabStrip(REVIEW_TABS.map(([id,label])=>({id,label})),reviewDetailTab,(id)=>{reviewDetailTab=id as ReviewDetailTab;renderReview()}));
 const body=node('div','','hl415-plan-body');root.append(body);
 const criteria=arr(plan.acceptance_criteria);
 // HL-VERIFY-001: the verifier produces the evidence; the human authorizes.
 const verdicts=Array.isArray(verificationData?.criteria)?verificationData!.criteria as Rec[]:[];
 const disposition=s(verificationData?.disposition);
 const verifiedAll=verdicts.length>0&&disposition==='verified';
 const attempts=Array.isArray(revisionData?.attempts)?revisionData!.attempts as Rec[]:[];
 if(reviewDetailTab==='overview'){
  body.append(node('p',`Candidate tests: ${s(candidate?.status||run?.state)} · Baseline: ${s(baseline?.status||'unknown')} · ${s(snapshot?.changed_files??0)} changed files`,'hl415-status'));
  if(s(baseline?.status)!=='passed')body.append(node('p','Baseline test evaluation did not pass. Confirm behavioral equivalence separately before acceptance.','hl415-error'));
  if(previous)body.append(node('p',`Decision recorded: ${s(previous.decision)} · ${stamp(previous.decided_at)}`,'hl415-good'));
  if(!previous&&attempts.length&&['tests_failed','evaluation_error','error'].includes(s(attempts[0].state))){
   const history=Array.isArray(revisionData?.review_history)?revisionData!.review_history as Rec[]:[];
   if(history.some(h=>s(h.decision)==='revision_requested'))
    body.append(node('p','The previous revision request is closed after failed attempts. You can Reject this candidate or explicitly Request a new revision with updated feedback.','hl415-status'));
  }
  // Reviewer feedback — one field, survives the poll re-render.
  const feedback=node('textarea') as HTMLTextAreaElement;feedback.placeholder='Review findings, reason for rejection or requested revision';feedback.setAttribute('aria-label','Review feedback');feedback.value=reviewDraft;
  feedback.addEventListener('input',()=>{reviewDraft=feedback.value});
  body.append(feedback);
  const actions=node('div','','hl415-actions');
  actions.append(btn(verdicts.length?'Re-run verification':'Compile criteria & verify',()=>{
   if(verifyBusy)return;verifyBusy=true;
   const runId=encodeURIComponent(s(run.id));const planId=encodeURIComponent(s(plan.id));
   const compile=verdicts.length?Promise.resolve(null):api(`/investigation-plans/${planId}/compile-criteria`,'POST');
   void compile.then(()=>api(`/implementations/${runId}/verify`,'POST')).then(()=>openReview(run,reviewHost)).catch(e=>{reviewError=s(e);renderReview()}).finally(()=>{verifyBusy=false});
  }));
  for(const [decision,title] of [['accepted','Accept candidate'],['rejected','Reject candidate'],['revision_requested','Request revision']] as const){const b=btn(title,()=>{
   if(requestBusy)return;
   // §10 gating: compiled verdicts, or the legacy manual checklist — which
   // must be complete, not merely absent, before Accept unlocks.
   const legacyChecked=criteria.length>0&&criteria.every(line=>reviewChecks[line]===true);
   const acceptedOk=verdicts.length?verifiedAll:legacyChecked;
   if(decision==='accepted'&&(s(run.state)!=='candidate_passed'||!acceptedOk)){
    reviewError=verdicts.length?'Accept requires a verified candidate; current disposition is '+(disposition||'not run')+'.':'Accept requires passing tests and explicit confirmation of every criterion.';
    renderReview();return}
   if(decision!=='accepted'&&!reviewDraft.trim()){reviewError='Provide feedback for rejection or revision.';body.append(node('p',reviewError,'hl415-error'));return}
   if(!confirm(`${title}? Request revision starts an isolated worker attempt automatically. It does not apply changes to the host.`))return;
   requestBusy=true;b.disabled=true;void api(`/implementations/${encodeURIComponent(s(run.id))}/review`,'POST',{
     decision,snapshot_sha256:s(snapshot?.snapshot_sha256),criteria:verdicts.length?verdicts.map(v=>s(v.verdict)==='passed'):criteria.map(line=>reviewChecks[line]===true),feedback:reviewDraft
   }).then(async()=>{decisionMessage=`${title} recorded`;await refresh();await openReview(run,reviewHost)}).catch(e=>{reviewError=s(e);body.append(node('p',reviewError,'hl415-error'))}).finally(()=>{requestBusy=false;b.disabled=false});
  });if(decision==='accepted'&&(s(run.state)!=='candidate_passed'||(verdicts.length>0&&!verifiedAll)))b.disabled=true;actions.append(b)}
  // HA-007: an accepted candidate reaches the host only through THIS action
  // ((ex-build-spec §4.4 — doc removed; surviving contract HL-BUILD-005, engineering-contracts.md §10.6): candidate / review / APPLY → actual hosted filesystem changes).
  if(decisionMap.get(s(run.id))?.decision==='accepted'&&s(run.state)!=='applied'){
   actions.append(btn('Apply to host',()=>{
    if(requestBusy)return;
    requestBusy=true;reviewError='';decisionMessage='';
    void api(`/implementations/${encodeURIComponent(s(run.id))}/apply-preview`).then(async(raw)=>{
     const p=raw as Rec;
     const blockers=arr(p.blockers);
     if(!p.can_apply){
      reviewError=blockers.length?'Cannot apply yet — '+blockers.join(', ')+'.':'Cannot apply yet.';
      return;
     }
     const phrase='APPLY '+s(p.project);
     const typed=window.prompt('Apply the reviewed diff to the HOST working tree (uncommitted)?\nType exactly: '+phrase);
     if(typed===null)return;
     if(typed!==phrase){reviewError='Confirmation phrase did not match — nothing was applied.';return}
     await api(`/implementations/${encodeURIComponent(s(run.id))}/apply`,'POST',{confirmation:typed});
     decisionMessage='Applied to host working tree — the host now has these changes (uncommitted).';
     await refresh();await openReview(run,reviewHost);
    }).catch(e=>{reviewError=s(e)}).finally(()=>{requestBusy=false;renderReview()});
   }));
  }
  body.append(actions);
  body.append(node('p','Acceptance does not apply changes to the host.','hl415-caption'));
  if(decisionMessage)body.append(node('p',decisionMessage,'hl415-good'));
 }else if(reviewDetailTab==='files'){
  if(!snapshot){body.append(node('p','No candidate workspace available for review.','hl415-error'))}
  else{
   body.append(node('h4',`Files changed (${s(snapshot.changed_files)})`,'hl415-plan-h'));
   const fileNames=Array.isArray(snapshot.files)?snapshot.files as Rec[]:[];const files=node('ul');fileNames.forEach(f=>files.append(node('li',`${s(f.change)}: ${s(f.path)}`)));body.append(files);
   body.append(node('h4','Diff','hl415-plan-h'));
   body.append(node('pre',s(snapshot.diff)||'No readable diff'));
  }
 }else if(reviewDetailTab==='tests'){
  if(verdicts.length){
   body.append(node('p',`Disposition: ${disposition||'not run'}${verificationData?.blocker?' · blocker '+s(verificationData.blocker):''}${s(verificationData?.state)==='error'?' · verification error':''} · attempt ${s(verificationData?.attempt)}`,'hl415-status'));
   for(const v of verdicts){
    const row=document.createElement('details');row.className='hl415-verdict';
    const summary=node('summary');
    summary.append(node('span',s(v.verdict).toUpperCase()||'UNVERIFIED',`hl415-chip hl415-verdict-${s(v.verdict)||'unverified'}`),node('span',`#${s(v.ordinal)} ${s(v.criterion).slice(0,160)}`));
    row.append(summary,node('p',s(v.reason)||'No reason recorded','hl415-caption'));
    const refs=Array.isArray(v.evidence_refs)?v.evidence_refs as Rec[]:[];
    if(refs.length){const ul=node('ul');refs.forEach(r=>ul.append(node('li',`${s(r.kind)} · ${s(r.status)} · exit ${s(r.exit_code)}${r.command?' · '+s(r.command):''} · sha256 ${s(r.output_sha256).slice(0,12)}`)));row.append(ul)}
    if(v.interpreted_by_model)row.append(node('p','Verdict interpreted by the model from cited evidence.','hl415-caption'));
    body.append(row);
   }
   const auto=verificationData?.auto_revision as Rec|undefined;
   if(auto){
    const text=auto.requested
      ? `Hermes queued revision attempt ${s(auto.attempt)} for failed criteria ${JSON.stringify(auto.criteria||[])}.`
      : `No automatic revision: ${s(auto.stopped)}${auto.criteria?' (criteria '+JSON.stringify(auto.criteria)+')':''}.`;
    body.append(node('p',text,'hl415-status'));
   }
   const executed=Array.isArray(verificationData?.checks)?verificationData!.checks as Rec[]:[];
   if(executed.length){const det=document.createElement('details');det.append(node('summary',`Executed checks (${executed.length})`));
    const pre=node('pre');pre.textContent=executed.map(c=>`[${s(c.status)}] ${s(c.kind)} #${s(c.ordinal)}${c.command?' · '+s(c.command):''}${c.exit_code!==null&&c.exit_code!==undefined?' · exit '+s(c.exit_code):''}\n${s(c.output).slice(0,1200)}`).join('\n\n');det.append(pre);body.append(det)}
  }else{
   body.append(node('p','This plan predates automatic verification, so no checks were compiled for its criteria. Compile and verify from the Overview tab to get an independent assessment.','hl415-status'));
  }
 }else if(reviewDetailTab==='criteria'){
  if(!criteria.length){body.append(node('p','This plan defines no acceptance criteria. Acceptance is unavailable.','hl415-error'))}
  else{
   body.append(node('p',`${criteria.length} criteria recorded.`,'hl415-caption'));
   if(!verdicts.length){
    // The manual checklist survives only where no checks were compiled (legacy plans).
    body.append(node('p','Legacy plan: these criteria have no compiled checks, so confirm each one yourself.','hl415-caption'));
    for(const line of criteria){const label=node('label','','hl415-check');const check=document.createElement('input');check.type='checkbox';check.checked=reviewChecks[line]===true;
     check.addEventListener('change',()=>{reviewChecks[line]=check.checked});
     label.append(check,node('span',line));body.append(label)}
   }else{
    const ul=node('ul');criteria.forEach(v=>ul.append(node('li',v)));body.append(ul);
    body.append(node('p','Compiled verdicts for these criteria live in the Tests tab.','hl415-caption'));
   }
  }
 }else{
  if(!attempts.length)body.append(node('p','No revision attempts recorded for this candidate.','hl415-caption'));
  for(const a of attempts){
   const byVerifier=s(a.feedback).startsWith('Automatic revision request');
   body.append(node('p',`Revision attempt ${s(a.attempt)} · ${s(a.state)} · ${stamp(a.updated_at)}${byVerifier?' · requested by verification':''}`,'hl415-status'));
   if(a.error)body.append(node('p',s(a.error),'hl415-error'));
   if(a.test_json){let evidence:Rec={};try{evidence=JSON.parse(s(a.test_json)) as Rec}catch{}body.append(node('pre',s(evidence.output)||'No test output'))}
  }
  const history=Array.isArray(revisionData?.review_history)?revisionData!.review_history as Rec[]:[];
  for(const h of history)body.append(node('p',`Review history · ${s(h.decision)} · ${stamp(h.decided_at)}`,'hl415-caption'));
  if(previous){
   if(s(previous.decision)==='revision_requested'&&attempts.length&&['tests_failed','evaluation_error','error'].includes(s(attempts[0].state))){
    body.append(btn('Retry isolated revision',()=>{if(!confirm('Retry the stored revision request in another isolated staging workspace?'))return;void api(`/implementations/${encodeURIComponent(s(run.id))}/revisions/retry`,'POST').then(()=>void openReview(run,reviewHost)).catch(e=>{reviewError=s(e);renderReview()})}))
   }
   body.append(node('p','Revision requests run automatically on the coding worker. Original projects and host remain unchanged.','hl415-caption'));
  }
 }
}

function renderAll(){renderPlanning();renderBuild();
 // A persisted build selection rendered before run data landed; re-render
 // now that runs/decisions/verifications are loaded.
 if(getSelection('builds'))rerenderInspector();
}
const refreshCtl=makeRefresh({
 load:async()=>{
  const [planRows,runRows,settings]=await Promise.all([api('/investigation-plans'),api('/implementations'),api('/verification/settings')]);
  const runList=list(runRows);
  // Fetch review decisions, do not fetch expensive worker diffs until requested.
  const details=await Promise.all(runList.map(async r=>{const id=encodeURIComponent(s(r.id));
   try{const [decision,revisions,verification]=await Promise.all([api(`/implementations/${id}/review-state`),api(`/implementations/${id}/revisions`),api(`/implementations/${id}/verification`)]);
    return {id:s(r.id),decision,revisions,verification}}catch{return {id:s(r.id),decision:null,revisions:null,verification:null}}}));
  return {planRows,runRows:runList,settings,details};
 },
 apply:(data)=>{const rec=data as Rec;plans=list(rec.planRows);runs=list(rec.runRows);verificationSettings=(rec.settings&&typeof rec.settings==='object')?rec.settings as Rec:null;
  decisionMap=new Map();revisionMap=new Map();verificationMap=new Map();
  for(const d of (rec.details as Rec[]||[])){const obj=d.decision as Rec|null;if(obj?.decision)decisionMap.set(s(d.id),obj);
   if(d.revisions)revisionMap.set(s(d.id),d.revisions as Rec);
   const verification=d.verification as Rec|null;if(verification&&verification.disposition)verificationMap.set(s(d.id),verification)}
  last=new Date().toISOString();},
 count:(data)=>list((data as Rec).runRows).length,
 noun:'runs',
 onChange:()=>renderAll()});
async function refresh(){await refreshCtl.run()}
function mount(){if($('hl415-planning'))return true;
 const plansLegacy=$('hl413-plans')||$('plans-list');const buildLegacy=$('implementations-list');if(!plansLegacy||!buildLegacy)return false;
 const planning=node('section','','hl415');planning.id='hl415-planning';
 // §7: mount at the TOP of the plans workspace panel — never inside the legacy
 // "Investigation plans" card, whose headings duplicated the workspace header
 // and nested panels inside panels (redesign §1).
 const panel=$('workview-plans');
 if(panel)panel.prepend(planning);else plansLegacy.insertAdjacentElement('beforebegin',planning);
 const build=node('section','','hl415');build.id='hl415-build';
 // §9: mount at the TOP of the builds workspace panel — never inside the legacy
 // "Evaluated implementation" <details> wrapper (index.html surrounds the old list
 // in <details class="fold">, which collapses to 0×0 and hides the whole section).
 // Mirror the Plans treatment so the new CI table is the visible panel content.
 const buildPanel=$('workview-builds');
 if(buildPanel)buildPanel.prepend(build);else buildLegacy.insertAdjacentElement('beforebegin',build);
 // Keep old nodes alive for legacy handlers but hide their obsolete presentation.
 (plansLegacy as HTMLElement).style.display='none';buildLegacy.style.display='none';
 // The legacy "Evaluated implementation" <details> (summary, h2, hint, legacy list)
 // is retired wholesale — not just the list node — so no redundant container or
 // repeated header sits above the build table.
 const buildWrap=(buildLegacy.closest('details')||buildLegacy.parentElement) as HTMLElement|null;
 if(buildWrap&&buildWrap!==buildPanel){buildWrap.setAttribute('hidden','');buildWrap.classList.add('hl413-hide-legacy')}
 // The whole legacy card (heading, hint, list) is retired — not just the list node.
 const legacyPlansCard=plansLegacy.parentElement;
 if(legacyPlansCard&&legacyPlansCard!==panel){legacyPlansCard.setAttribute('hidden','');legacyPlansCard.classList.add('hl413-hide-legacy')}
 // UI-01: these legacy controls stayed visible while carrying no handler. This tab renders its own
 // refresh control, so the duplicates are hidden rather than wired twice. The Goal-formulation
 // block has no replacement surface yet (see HY-06 in personalityaudit.md) and is hidden so the UI
 // stops offering a button that cannot act.
 for(const id of ['plans-refresh','implementations-refresh','formulation-section']){
  const legacyNode=document.getElementById(id);if(legacyNode)legacyNode.style.display='none';
 }
 (document.getElementById('formulation-feedback') as HTMLElement|null)?.setAttribute('hidden','');
 void refresh();window.setInterval(()=>{if(document.contains(planning))void refresh()},5000);return true;
}
let attempts=0;const timer=window.setInterval(()=>{if(mount()||++attempts>60)window.clearInterval(timer)},250);mount();

// FLOW-006: refresh open reviews only while a revision is queued or running.
setInterval(()=>{if(reviewRun&&revisionData){const a=(revisionData.attempts as Rec[]|undefined)||[];if(a.length&&['queued','running'].includes(s(a[0].state)))void openReview(reviewRun,reviewHost)}},5000);

/* =====================================================================
 * HL-WORK-001 M3 — build-typed inspector card + workspace summary.
 * The Build view owns kind 'build'; selecting a run row/detail renders
 * THIS run's facts in the side panel instead of a stale task.
 * ===================================================================== */
// PHASE-DEPTH: plan inspector card — approval state, requirements, linked
// implementation, next permissible operation. Same records as Planning/Build.
registerKindRenderer('plan',(sel,body)=>{
  const plan=plans.find(p=>s(p.id)===sel.id);
  if(!plan){body.append(node('p','This plan is not loaded right now (it may have been removed).','hl415-status'));return}
  const run=track(plan);const decision=run?decisionMap.get(s(run.id)):undefined;const spec=report(plan);
  body.append(node('strong',`Plan ${sel.id.slice(0,8)}${s(plan.project)?` · ${s(plan.project)}`:''}`));
  // §13: the plan's connected lifecycle from the shared chain index.
  const planCardStrip=node('div','','lc-strip-host');void mountLifecycleStrip(planCardStrip,sel.id);body.append(planCardStrip);
  // Approval state (why it exists + where it stands).
  body.append(node('p',`State: ${s(plan.state)} — ${stateMessage(plan)}`,'hl415-caption'));
  // Requirements: acceptance criteria the implementation will be judged on.
  const criteria=arr(spec.acceptance_criteria);const steps=arr(spec.steps);
  if(criteria.length||steps.length){
    body.append(node('h4','Requirements'));
    const ul=node('ul');(criteria.length?criteria:steps).slice(0,8).forEach(v=>ul.append(node('li',v)));
    body.append(ul);
  } else body.append(node('p','No compiled requirements yet.','hl415-caption'));
  // Linked implementation + its outcome.
  if(run){
    body.append(node('p',`Linked implementation: ${s(run.id).slice(0,8)} · ${s(run.state)}${decision?` · decision: ${decisionLabel(decision)}`:''}`,'hl415-caption'));
  } else body.append(node('p','No implementation run linked yet.','hl415-caption'));
  // Next permissible operation — driven by the same state machine as Work.
  const actions=node('div','','hl415-actions');
  const st=s(plan.state);
  if(st==='proposed'){
    actions.append(btn('Approve plan',()=>{
      if(!confirm('Approve this plan? Approval authorizes isolated implementation only; it does not modify host source.'))return;
      void action(`/investigation-plans/${encodeURIComponent(s(plan.id))}/approve`,'POST');
    }));
  } else if(run&&s(run.state)==='candidate_passed'&&!decision){
    actions.append(btn('Review candidate changes',()=>void openReview(run)));
  } else if(!run&&st==='approved'){
    actions.append(node('p','Next: start the isolated implementation in Planning (project name required).','hl415-caption'));
  }
  actions.append(btn('Open in Planning',()=>openWorkView('plans')));
  body.append(actions);
});

registerKindRenderer('build',(sel,body)=>{
  const run=runs.find(r=>s(r.id)===sel.id);
  if(!run){body.append(node('p','This implementation run is not loaded right now (it may have been removed).','hl415-status'));return}
  const decision:Rec|undefined=decisionMap.get(sel.id)||undefined;
  const verification:Rec|undefined=verificationMap.get(sel.id)||undefined;
  body.append(node('strong',`${s(run.project)||'Implementation run'} ${sel.id.slice(0,8)}`));
  // §13: the run's connected lifecycle from the shared chain index.
  const buildCardStrip=node('div','','lc-strip-host');void mountLifecycleStrip(buildCardStrip,sel.id);body.append(buildCardStrip);
  body.append(node('p',`${status(run,decision)} · started ${stamp(run.created_at)} · updated ${stamp(run.updated_at)}`,'hl415-caption'));
  body.append(stageRail(deriveBuildStages(run,decision,verification)));
  if(s(run.error))body.append(node('p',s(run.error),'hl415-error'));
  const outcome=testOutcome(run);
  body.append(node('p',`Test outcome — baseline: ${outcome.baseline} · candidate: ${outcome.candidate}`,'hl415-caption'));
  if(decision)body.append(node('p',`Review decision: ${decisionLabel(decision)} · ${stamp(decision.decided_at)}`,'hl415-good'));
  else body.append(node('p',`Review: none recorded · next: ${wfNext(run)==='none'?'—':wfNext(run)}`,'hl415-caption'));
  const filesLine=node('p','Changed files: loading…','hl415-caption');
  body.append(filesLine);
  void api(`/implementations/${encodeURIComponent(sel.id)}/review`).then((data)=>{
    const snap=(data as Rec)?.snapshot as Rec|null|undefined;
    filesLine.textContent=(snap&&snap.changed_files!==undefined)
      ?`Changed files: ${s(snap.changed_files)} (candidate workspace snapshot)`
      :'Changed files: no candidate workspace snapshot available';
  }).catch(()=>{filesLine.textContent='Changed files: review snapshot unavailable (run not reviewable yet)'});
  const actions=node('div','','hl415-actions');
  actions.append(btn('Review candidate changes',()=>void openReview(run)));
  if(s(run.plan_id))actions.append(btn('Open plan in Planning',()=>openWorkView('plans')));
  actions.append(btn('Open in Chat',()=>{
    window.dispatchEvent(new CustomEvent('hermes:open-in-chat',{detail:{prefill:`Discuss implementation run ${sel.id} on project ${s(run.project)||'?'}.`}}));
  }));
  body.append(actions);
});
registerSummaryProvider('builds',()=>{
  const awaiting=runs.filter(r=>s(r.state)==='candidate_passed'&&!decisionMap.get(s(r.id))).length;
  return {
  line:selectedRunId?'Viewing one implementation run — select another row to compare.':(awaiting?`${awaiting} run(s) awaiting your review. Select a run for its facts here.`:'Select a run row to see its facts here.'),
  chips:runs.length?[
    {label:'runs',count:runs.length},
    {label:'awaiting review',count:awaiting},
    {label:'failed',count:runs.filter(r=>['candidate_failed','evaluation_error','failed'].includes(s(r.state))).length},
  ]:undefined,
}});

// convo-redesign.md §5: the Work task panel deep-links here for "Request
// revision" instead of firing the decision itself. The revision request needs
// the candidate snapshot hash, the per-criterion verdicts and reviewer feedback
// — none of which the task panel holds — so this surface stays the single owner
// of that mutation.
window.addEventListener('hermes:open-review',((ev: Event)=>{
  const id=s((ev as CustomEvent<{run_id?:string}>).detail?.run_id);
  if(!id)return;
  const run=runs.find(r=>s(r.id)===id);
  if(run){void openReview(run);return}
  error=`Implementation run ${id.slice(0,8)} is not loaded — open Build and refresh.`;
  renderAll();
}) as EventListener);
