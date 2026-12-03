/** Phase 4.13.1r: replaces legacy Discover presentation within its own tab.
 *
 * HL-UI-STATE-001: the displayed lifecycle comes from the backend resolver (`workflow` on every
 * record), not from the record's own `state` column. Approval is not completion, and a finding
 * whose downstream work finished leaves the attention view without being deleted.
 *
 * Redesign §5: the page is ONE compact findings inbox built from the shared Work record kit
 * (src/work-records.ts) — a single merged record table (findings + curiosity questions), one set
 * of counts on the tab strip, search plus a project filter, scan as the header action and every
 * other action inside a ⋯ menu, errors shown as one sanitized line, and all technical detail
 * (scan JSON, worker target, schedule) demoted to a collapsible diagnostics footer. Presentation-
 * only: every capability (quality gate, superseded dedupe, unseen tracking, refresh lifecycle,
 * scan and decision actions, all mutate buttons, the 30s interval and the inspector renderer)
 * is kept.
 */
import './phase41301-rework.css';
import { makeRefresh } from './refresh-feedback.ts';
import { openWorkView, openTask } from './navigation-state.ts';
import { registerKindRenderer, setInspectorSelection } from './context-inspector.ts';
import { mountLifecycleStrip } from './work-lifecycle.ts';
import { FQ, fqLine } from './five-questions.ts';
import {
    recordRow, tabStrip, searchInput, emptyState, toolbarRow,
    actionButton, refreshButton, shortStamp, titleLine, tableHead,
} from './work-records.ts';
import type { Tone } from './work-records.ts';
type R=Record<string,unknown>;
const $=(id:string)=>document.getElementById(id);
const val=(x:unknown)=>String(x??'');
const text=(x:unknown)=>typeof x==='string'?x:'';
const state=(r:R)=>text(r.state).toLowerCase()||'unknown';
const when=(x:unknown)=>{if(!x)return 'Time unavailable';const d=new Date(val(x));return Number.isFinite(d.getTime())?d.toLocaleString(): 'Time unavailable'};
const records=(data:unknown,fields:string[]):R[]=>{if(Array.isArray(data))return data as R[];if(data&&typeof data==='object')for(const k of fields){const a=(data as R)[k];if(Array.isArray(a))return a as R[]}return []};
const node=(tag:string,cls='',t?:string)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(t!==undefined)n.textContent=t;return n};
const endpoint=async(path:string,method='GET')=>{const res=await fetch('/api'+path,{method});const raw=await res.text();if(!res.ok)throw Error(`${method} ${path}: ${res.status} ${raw.slice(0,250)}`);return raw?JSON.parse(raw):{}};
/** Which machine the backend actually drives; gated operator endpoint (HA-019). */
const workerInfo=async():Promise<{target?:string;guest_home?:string;transport?:string}|null>=>{try{const res=await fetch('/api/health/detail');return res.ok?await res.json().then((h:{worker?:{target?:string;guest_home?:string;transport?:string}})=>h?.worker??null):null}catch{return null}};
const stamp=(r:R)=>text(r.updated_at)||text(r.created_at);
const order=(a:R,b:R)=>Date.parse(stamp(b)) - Date.parse(stamp(a))||0;
/** One-line readable transport error: tags stripped, whitespace collapsed, cut short. */
const readable=(s:string)=>titleLine(s.replace(/<[^>]*>/g,' ').replace(/&[a-z]+;/gi,' ').replace(/\s+/g,' ').trim(),180);
// ---- workflow status (HL-UI-STATE-001) -------------------------------------
const wf=(r:R)=>(r.workflow&&typeof r.workflow==='object'?r.workflow as R:null);
const stage=(r:R)=>text(wf(r)?.stage)||'in_progress';
const wfStatus=(r:R)=>text(wf(r)?.status)||text(r.state)||'Unknown';
const wfReason=(r:R)=>text(wf(r)?.reason);
const wfNext=(r:R)=>text(wf(r)?.next_action)||'none';
const superseded=(r:R)=>wfStatus(r)==='Superseded';
/** 'Attention' = the two stages where a human still has to act: proposed and in flight. */
const active=(r:R)=>['active','in_progress'].includes(stage(r));
const SEEN='hermes-life:discover:last-seen:v2';
type Filter='attention'|'new'|'planning'|'build'|'history'|'all';
function common(a:Element,b:Element){let p:Element|null=a;while(p&&!p.contains(b))p=p.parentElement;return p}
function install(){
 const ids=['decision-scan','discovery-scan','discovery-list','curiosity-list'];
 if(ids.some(id=>!$(id)))return false;
 const scanButton=$('decision-scan')!,discovery=$('discovery-list')!,curiosity=$('curiosity-list')!;
 let panel=common(scanButton,discovery);if(panel)panel=common(panel,curiosity);
 // Never replace the entire page or its navigation, even if markup has changed.
 if(!panel||panel===document.body||panel===document.documentElement||panel.querySelector('#game,canvas,#chat-panel,#chat-input')){
   console.warn('UI-413-01r: Discover boundary uncertain; keeping original interface.');return true;
 }
 if(panel.querySelector('#hl413r'))return true;
 const wrapper=node('section','hl413r') as HTMLElement;wrapper.id='hl413r';wrapper.setAttribute('aria-label','Discoveries inbox');
 const originals=Array.from(panel.children) as HTMLElement[];
 originals.forEach(c=>{c.classList.add('hl413r-legacy');c.setAttribute('aria-hidden','true')});
 panel.append(wrapper);
 let filter:Filter='attention',ds:R[]=[],qs:R[]=[],scanTime='',scanResult:R|null=null,notice='',query='',project='',selectedId='';
 let seen='';try{seen=localStorage.getItem(SEEN)||''}catch{}
 const unseen=(r:R)=>!!stamp(r)&&(!seen||Date.parse(stamp(r))>Date.parse(seen))&&stage(r)!=='history';
 const qualityCheck=(r:R)=>{
   const quality=r.quality as string|undefined;
   if(quality==='excluded'||quality==='missing')return false;
   if(quality==='eligible')return true;
   // Fallback for records without quality field (legacy records)
   const path=text(r.path).toLowerCase();
   const parts=path.split('/');const filename=parts[parts.length-1]||'';
   if(parts.some(p=>['tests','__tests__','fixtures','node_modules','.venv','dist','build'].includes(p))||filename.startsWith('test_')||/\.(test|spec)\.(ts|js)$/.test(filename))return false;
   const note=text(r.note).trim();
   if(note.includes('{item[')||note.includes('INSERT INTO discoveries')||note.includes('${'))return false;
   return /^(?:#|\/\/|\/\*|\*)\s*(?:TODO|FIXME)\b/i.test(note);
 };
 const pick=(r:R)=>filter==='all'?true
   :filter==='new'?(unseen(r)&&qualityCheck(r))
   :filter==='attention'?(active(r)&&qualityCheck(r))
   :filter==='history'?(stage(r)==='history'||!qualityCheck(r))
   :(stage(r)===filter&&qualityCheck(r));
 /** Free-text search across the columns the inbox shows (title, project, source). */
 const searchable=(r:R,curiosityMode:boolean)=>`${curiosityMode?text(r.question):text(r.note)||text(r.proposed_prompt)} ${text(r.project)} ${text(r.path)} ${text(r.category)}`.toLowerCase();
 const rowProject=(r:R,curiosityMode:boolean)=>curiosityMode?(text(r.category)||'Curiosity'):(text(r.project)||'Unknown project');
 const heading=(t:string)=>node('span','hl413r-hgroup',t);
wrapper.append(toolbarRow(
  [heading('Discoveries')],
  [node('span','hl413r-status','Loading'),refreshButton('Scan projects',()=>void scan())],
));
const message=node('div','hl413r-message');
const controls=node('div','hl413r-controls');
const sections=node('div','hl413r-sections');
const advanced=node('details','hl413r-advanced');const advSummary=node('summary','','Scan diagnostics ↗');const advBody=node('div','hl413r-advanced-body');advanced.append(advSummary,advBody);
wrapper.append(message,controls,sections,advanced);
const refresh=makeRefresh({
 load:async()=>{const [d,q]=await Promise.all([endpoint('/discoveries'),endpoint('/curiosity/workflow')]);return {d,q}},
 apply:(data)=>{const {d,q}=data as {d:unknown,q:unknown};ds=records(d,['discoveries','items','records']);qs=records(q,['curiosity','questions','items','records'])},
 count:(data)=>{const {d,q}=data as {d:unknown,q:unknown};return records(d,['discoveries','items','records']).length+records(q,['curiosity','questions','items','records']).length},
 noun:'findings & questions',
 onChange:()=>render(),
});
 // PHASE-DEPTH: discovery inspector card - provenance, evidence, next action.
 registerKindRenderer('discovery',(sel,body)=>{
  const dsc=ds.find(x=>val(x.id)===sel.id);
  if(!dsc){body.append(node('p','hl413r-muted','This discovery is not loaded right now (it may have been removed).'));return}
  body.append(node('strong','',val(dsc.title)||`Discovery ${sel.id.slice(0,8)}`));
  // §13: the finding's connected lifecycle, resolved from the shared chain index.
  const stripHost=node('div','','lc-strip-host');void mountLifecycleStrip(stripHost,sel.id);body.append(stripHost);
  // Spec §10: the same questions the dashboard cards answer, with the same
  // derived-state helpers — and the same real next operations, not just a
  // pointer to the view that owns them.
  body.append(fqLine(FQ.status,`${val(dsc.state)} · ${stage(dsc)}`));
  body.append(fqLine(FQ.why,val(dsc.project)?`project ${val(dsc.project)}`:'no project recorded'));
  const ev=val(dsc.evidence||dsc.excerpt||dsc.summary);if(ev)body.append(fqLine(FQ.evidence,ev.length>400?ev.slice(0,400)+'...':ev));
  if(val(dsc.file_path)||val(dsc.path))body.append(node('p','hl413r-muted',`Source: ${val(dsc.file_path||dsc.path)}${val(dsc.line)?':'+val(dsc.line):''}`));
  if(dsc.can_investigate===true&&stage(dsc)==='active')body.append(btn('Investigate',()=>void investigate(dsc)));
  if(dsc.task_id)body.append(btn('View findings',()=>openTask(val(dsc.task_id),{destination:'results'})));
  if(wfNext(dsc)==='open_review')body.append(btn('Review candidate',()=>openWorkView('builds')));
  body.append(btn('Open in Discover',()=>openWorkView('discoveries')));
 });
const btn=(name:string,fn:()=>void)=>{const b=node('button','',name) as HTMLButtonElement;b.type='button';b.addEventListener('click',fn);return b};
function render(){
 const status=wrapper.querySelector<HTMLElement>('.hl413r-status')!;
 status.textContent=refresh.phase==='loading'?'Updating…':refresh.phase==='error'?'Connection error':'Up to date';
 status.dataset.state=refresh.phase==='error'?'error':refresh.phase==='loading'?'loading':'ok';
 const counts={attention:ds.filter(r=>active(r)&&qualityCheck(r)).length,
   new:ds.filter(r=>unseen(r)&&qualityCheck(r)).length,
   planning:ds.filter(r=>stage(r)==='planning'&&qualityCheck(r)).length,
   build:ds.filter(r=>stage(r)==='build'&&qualityCheck(r)).length,
   history:ds.filter(r=>stage(r)==='history').length,
   all:ds.length+qs.filter(r=>!superseded(r)).length};
 const tabs:Array<[Filter,string,number]>=[['attention','Attention',counts.attention],['new','New',counts.new],['planning','Investigating',counts.planning],['build','Planning build',counts.build],['history','History',counts.history],['all','All',counts.all]];
 // §5: scan stays as the header action; everything else lives in the ⋯ menu so
 // the toolbar carries one primary control, not four buttons.
 const more=node('details','hl413r-more');
 const moreSummary=node('summary','','···');moreSummary.setAttribute('aria-label','More actions');
 const moreBody=node('div','hl413r-more-body');
 const mark=actionButton('Mark new as seen',()=>{seen=new Date().toISOString();try{localStorage.setItem(SEEN,seen)}catch{}render()});mark.disabled=!counts.new;
 const decisionBtn=actionButton('Run decision now',()=>void decision());
 const refreshBtn=refreshButton(refresh.label(),()=>void refresh.run());refreshBtn.disabled=refresh.phase==='loading';
 moreBody.append(mark,decisionBtn,refreshBtn);more.append(moreSummary,moreBody);
 message.textContent=refresh.error?`Refresh failed: ${readable(refresh.error)} — showing the previous data.`:notice;
 message.className='hl413r-message'+(refresh.error?' error':'');
 // §5: project filter derived from the loaded records; no invented categories.
 const projects=[...new Set([...ds.map(r=>text(r.project)),...qs.map(r=>text(r.category))].filter(Boolean))].sort();
 const projectSelect=document.createElement('select');
 projectSelect.className='wr-search hl413r-project';
 projectSelect.setAttribute('aria-label','Filter by project');
 projectSelect.append(new Option('All projects',''));
 for(const p of projects)projectSelect.append(new Option(p,p));
 projectSelect.value=project;
 projectSelect.addEventListener('change',()=>{project=projectSelect.value;render()});
 controls.replaceChildren(
   toolbarRow([tabStrip(tabs.map(([id,label,count])=>({id,label,count})),filter,(f)=>{filter=f as Filter;render()})],
              [searchInput('Search discoveries...',q=>{query=q;render()},query),projectSelect,more]),
 );
 sections.replaceChildren();
 if(refresh.phase==='error'&&!ds.length&&!qs.length){
   sections.append(emptyState('Records could not be loaded.','Existing findings have not been cleared — the previous data is still shown.',refreshButton('Retry',()=>void refresh.run())));
   finish();
   return;
 }
 if(!ds.length&&!qs.length){
   sections.append(emptyState('No findings or questions yet.','Run a scan of the work-machine projects to fill the inbox.',refreshButton('Scan projects',()=>void scan())));
   finish();
   return;
 }
 // §5: ONE merged record table — findings and curiosity questions in the same
 // list, superseded curiosity duplicates excluded rather than double-shown.
 const supersededHidden=qs.filter(superseded).length;
 const notInvestigable=ds.filter(r=>active(r)&&!qualityCheck(r)).length;
 const list=node('div','hl413r-rows');
 const head=tableHead(['Discovery','Status','Updated']);
 const visible:[R,boolean][]=[];
 for(const r of ds)if(pick(r)&&(filter==='all'||qualityCheck(r)))visible.push([r,false]);
 for(const r of qs)if(pick(r)&&!superseded(r)&&(filter==='all'||qualityCheck(r)))visible.push([r,true]);
 const rows=visible.filter(([r,isQ])=>(!project||rowProject(r,isQ)===project)&&(!query||searchable(r,isQ).includes(query))).sort(([a],[b])=>order(a,b));
 if(!rows.length){
   list.append(emptyState(
     'Nothing in this view.',
     filter==='history'?'Archived and quality-excluded records land here.'
     :filter==='new'?'Everything has been seen — new scan results appear here.'
     :'Nothing needs attention in this view.'));
 }
 for(const [r,isQ] of rows){
   const titleText=isQ?(text(r.question)||'Question'):(text(r.note)||text(r.proposed_prompt)||'Finding');
   const metaBits:string[]=[];
   metaBits.push(rowProject(r,isQ));
   if(r.path)metaBits.push(text(r.path)+(r.line?':'+val(r.line):''));
   if(isQ&&(r.goal_id||r.discovery_goal_id))metaBits.push('Goal '+val(r.discovery_goal_id||r.goal_id).slice(0,8));
   metaBits.push(shortStamp(stamp(r)));
   const chips:Array<{label:string;tone?:Tone}>=[];
   if(!isQ&&unseen(r))chips.push({label:'New'});
   const actions:HTMLElement[]=[];
   if(isQ){
     const quality=text(r.quality),qualityReason=text(r.quality_reason);
     const investigation=text(r.investigation_status);
     if(quality==='excluded')chips.push({label:'Needs review'});
     if(r.can_investigate===true&&stage(r)==='active')actions.push(actionButton('Investigate',()=>void investigate(r)));
     if(r.task_id)actions.push(actionButton('View findings',()=>openTask(val(r.task_id),{destination:'results'})));
     if(r.plan_id)actions.push(actionButton('View plan',()=>openWorkView('plans')));
     if(r.workflow&&wfNext(r)==='start_build')actions.push(actionButton('Start build',()=>openWorkView('plans')));
     if(wfNext(r)==='open_review')actions.push(actionButton('Review candidate',()=>openWorkView('builds')));
     for(const command of ['open','deferred','dismissed']){
       const b=actionButton(command==='open'?'Reopen':command==='deferred'?'Defer':'Dismiss',()=>void mutate('curiosity',r,command));
       b.disabled=!r.id||command===state(r);actions.push(b);
     }
     if(investigation||quality==='excluded'){
       // The reason rides in the meta line, one level up — keep rows to two lines.
       metaBits.splice(metaBits.length-1,0,investigation?`Investigation: ${investigation}`:'Needs review: '+qualityReason);
     }
   }else{
     if(wfReason(r))metaBits.push(titleLine(wfReason(r),80));
     for(const command of ['approve','defer','dismiss']){
       const b=actionButton(command,()=>void mutate('discoveries',r,command));
       b.disabled=!r.id||state(r)===command;actions.push(b);
     }
   }
   // §13 per-row linked lifecycle, resolved from the shared chain index.
     const strip=node('div','lc-strip-host');void mountLifecycleStrip(strip,String(r.id??''));
     list.append(recordRow({
       title:titleLine(titleText),
       meta:metaBits.join(' · '),
       state:wfStatus(r),
       chips,
       actions,
       dim:superseded(r),
       selected:!isQ&&val(r.id)===selectedId,
       onSelect:isQ?undefined:()=>{selectedId=val(r.id);setInspectorSelection({kind:'discovery',id:val(r.id)});render()},
       strip,
     }));
 }
 sections.append(head,list);
 finish(supersededHidden,notInvestigable);
}
/** Shared footer + diagnostics: one muted line on the surface, technical detail collapsed. */
function finish(supersededHidden=0,notInvestigable=0){
 const feedback=refresh.statusText();
 const trailing:string[]=[];
 if(supersededHidden)trailing.push(`${supersededHidden} superseded duplicate${supersededHidden===1?'':'s'} hidden`);
 if(notInvestigable)trailing.push(`${notInvestigable} active finding${notInvestigable===1?'':'s'} excluded by the quality gate`);
 const footer=node('p','hl413r-muted');
 footer.textContent=`${feedback||'Not refreshed yet'} · Last actual scan: ${when(scanTime)}${trailing.length?` · ${trailing.join(' · ')}`:''}`;
 sections.append(footer);
 advBody.replaceChildren();const interval=$('decision-scan-interval') as HTMLInputElement|null;
 const workerLine=node('p','hl413r-muted','');
 void workerInfo().then(w=>{if(!w)return;workerLine.textContent=w.transport==='ssh'&&w.target?`Executed on the coding worker ${w.target} · ${w.guest_home??''}`:'Executed locally on this machine';});
 const schedule=node('p','hl413r-muted',`Scheduled discovery controls remain configured in the existing backend${interval?` · Interval: ${interval.value} seconds`:''}.`);
 const raw=node('pre','',scanResult?JSON.stringify(scanResult,null,2):'No scan result captured by this browser.');
 advBody.append(workerLine,schedule,raw);
}
async function mutate(kind:string,r:R,action:string){notice=`Updating ${action}…`;render();try{await endpoint(`/${kind}/${encodeURIComponent(val(r.id))}/${action}`,'POST');notice=`${action} saved`;await refresh.run()}catch(e){notice=readable(val(e));render()}}
async function investigate(r:R){
 if(!window.confirm('Approve a read-only investigation for this question?'))return;
 notice='Creating linked read-only investigation…';render();
 try{const result=await endpoint(`/curiosity/${encodeURIComponent(val(r.id))}/investigate`,'POST') as R;
     notice='Investigation requested · Goal '+val(result.goal_id).slice(0,8);await refresh.run();}
 catch(e){notice='Investigation rejected: '+readable(val(e));render()}
}
async function scan(){notice='Scanning work-machine projects…';render();try{const x=await endpoint('/discoveries/scan','POST') as R;scanResult=x;scanTime=new Date().toISOString();notice='Scan complete';await refresh.run()}catch(e){notice='Scan failed: '+readable(val(e));render()}}
async function decision(){notice='Running independent decision…';render();try{const x=await endpoint('/decisions/scan','POST') as R;scanResult=x;scanTime=new Date().toISOString();notice='Decision completed';await refresh.run()}catch(e){notice='Decision failed: '+readable(val(e));render()}}
render();void refresh.run();window.setInterval(()=>{if(!document.contains(wrapper))return;void refresh.run()},30000);
return true;
}
let attempts=0;const tick=()=>{if(install()||++attempts>30)clearInterval(timer)};
const timer=window.setInterval(tick,300);tick();
