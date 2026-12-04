/** Project editor lib: Monaco Editor mounted into the file-editor slot.
 *
 * Phase 4.15's editor was a bare <textarea>; this module isolated every editor
 * import behind a small facade so the engine could be swapped without touching
 * project-tab. It now hosts MONACO EDITOR (Projects spec §9 — the editing engine
 * associated with VS Code). Monaco is lazy-loaded: the base bundle never grows,
 * the ~editor chunk only arrives when the first file opens.
 *
 * The caller supplies a prefs getter; changing prefs takes effect via refresh()
 * (no editor rebuild, no cursor/history loss). Programmatic set() never fires
 * the caller's onChange — only real user edits mark a document dirty.
 */
export type EditorPrefs={fontSize:number;wrap:boolean;dark:boolean};

export type EditorPos={line:number;column:number};

export type ProjectEditor={
  /** Full document text (what the save path sends via PUT). */
  get():string;
  /** Replace the document; a path re-picks the highlighter by extension. */
  set(value:string, path?:string):void;
  hasFocus():boolean;
  focus():void;
  /** Re-apply the caller's current prefs in place. */
  refresh():void;
  /** Called once per USER edit (programmatic set() never fires it). */
  onChange(cb:()=>void):void;
  /** The current selection text (editor-side "Send selection"). */
  selection():string;
  /** The scroll surface (engine-agnostic). */
  scrollTop():number;
  setScrollTop(px:number):void;
  /** Cursor position (1-based line/column); {1,1} before Monaco mounts. */
  getCursor():EditorPos;
  /** Subscribe to cursor moves (VS Code status-bar behaviour). */
  onCursor(cb:(pos:EditorPos)=>void):void;
  /** Run a Monaco editor action by name ('undo','redo','selectAll','find');
   *  no-op before Monaco mounts or for unknown actions. */
  exec(action:string):void;
};

/** Monaco language id for a path's extension; unknown reads as plain text. */
function languageId(path:string){
  const ext=(path||'').split('.').pop()?.toLowerCase()||'';
  if(ext==='ts'||ext==='mts'||ext==='cts'||ext==='tsx'||ext==='jsx')return 'typescript';
  if(ext==='js'||ext==='mjs'||ext==='cjs')return 'javascript';
  if(ext==='py'||ext==='pyw')return 'python';
  if(ext==='md'||ext==='markdown')return 'markdown';
  if(ext==='css')return 'css';
  if(ext==='html'||ext==='htm'||ext==='svg')return 'html';
  if(ext==='json'||ext==='jsonc')return 'json';
  if(ext==='sh'||ext==='bash'||ext==='zsh')return 'shell';
  return 'plaintext';
}

/** Register the VS Code Dark Modern editor theme once (Projects spec §2). */
async function ensureTheme(monacoEditor:any):Promise<void>{
  monacoEditor.defineTheme('hermes-ide',{
    base:'vs-dark',inherit:true,colors:{
      'editor.background':'#1F1F1F','editor.foreground':'#CCCCCC',
      'editorLineNumber.foreground':'#6E7681','editorLineNumber.activeForeground':'#CCCCCC',
      'editorCursor.foreground':'#AEAFAD','editor.selectionBackground':'#264F78',
      'editor.selectionHighlightBackground':'#2A2D2E','editor.lineHighlightBackground':'#282828',
      'editorIndentGuide.background1':'#2B2B2B','editorIndentGuide.activeBackground1':'#404040',
      'editorWidget.background':'#202020','editorWidget.border':'#454545',
      'editorGutter.background':'#1F1F1F','editorStickyScroll.background':'#202020',
      'editor.findMatchBackground':'#9E6A03','editor.findMatchHighlightBackground':'#613214',
    },rules:[]});
}

/** Mount a Monaco editor into `host` and hand back the value facade. The real
 *  editor is built lazily (Monaco is a ~MB chunk); until it resolves the facade
 *  buffers set() payloads and applies them once ready, so no caller changes. */
export function attachProjectEditor(host:HTMLElement,getPrefs:()=>EditorPrefs):ProjectEditor{
  let ed:any=null;let model:any=null;let editorApi:any=null;
  let pending='';let lastPath='';
  let userChange:(()=>void)|null=null;
  let squelch=false;let initing=false;let inited=false;
  let cursorPos:EditorPos={line:1,column:1};
  let cursorCb:((pos:EditorPos)=>void)|null=null;
  async function ensure(){
    if(ed||initing)return;initing=true;
    try{
      // DEV-only worker shim: Vite's dev server cannot resolve Monaco's
      // `new URL(...?esm, import.meta.url)` worker reference (editorWebWorkerMain
      // 404). Point MonacoEnvironment at the ESM worker through a module-type
      // blob worker; in production Vite bundles the worker and Monaco finds it.
      if((import.meta as any).env?.DEV&&!(self as any).MonacoEnvironment){
        (self as any).MonacoEnvironment={
          getWorker():Worker{
            const code=`import '${location.origin}/node_modules/monaco-editor/esm/vs/editor/editor.worker.js';`;
            return new Worker(URL.createObjectURL(new Blob([code],{type:'text/javascript'})),{type:'module'});
          },
        };
      }
      const monaco=await import('monaco-editor');
      const {editor}=monaco as {editor:any};
      editorApi=editor;
      await ensureTheme(editor);
      const prefs=getPrefs();
      model=editor.createModel(pending||'',languageId(lastPath));
      ed=editor.create(host,{
        model,automaticLayout:true,
        fontSize:prefs.fontSize,wordWrap:prefs.wrap?'on':'off',theme:'hermes-ide',
        minimap:{enabled:false},scrollBeyondLastLine:false,lineNumbersMinChars:3,
        tabSize:4,folding:true,glyphMargin:false,renderLineHighlight:'all',
        scrollbar:{verticalScrollbarSize:10,horizontalScrollbarSize:10},
      });
      model.onDidChangeContent(()=>{if(!squelch)userChange?.()});
      // VS Code status-bar behaviour: push cursor moves out to the bar.
      ed.onDidChangeCursorPosition((e:any)=>{
        cursorPos={line:e.position.lineNumber,column:e.position.column};
        if(cursorCb)cursorCb(cursorPos);
      });
      inited=true;
    }finally{initing=false}
  }
  void ensure();
  return {
    get(){return ed?ed.getValue():pending},
    set(value,path){
      pending=value;if(path!==undefined)lastPath=path;
      if(ed&&model){
        squelch=true;
        try{
          model.setValue(value);
          if(path!==undefined)editorApi.setModelLanguage(model,languageId(path));
        }finally{squelch=false}
      }else if(ed===null){
        pending=value;
      }
    },
    hasFocus(){return ed?ed.hasTextFocus():false},
    focus(){if(ed)ed.focus()},
    refresh(){
      const p=getPrefs();
      if(ed)ed.updateOptions({fontSize:p.fontSize,wordWrap:p.wrap?'on':'off'});
    },
    onChange(cb){userChange=cb},
    selection(){if(ed&&model){const sel=ed.getSelection();return model.getValueInRange(sel)}return ''},
    scrollTop(){return ed?ed.getScrollTop():0},
    setScrollTop(px){if(ed)ed.setScrollTop(px)},
    getCursor(){const p=ed?ed.getPosition():null;return p?{line:p.lineNumber,column:p.column}:cursorPos},
    onCursor(cb){cursorCb=cb},
    exec(action){
      if(!ed)return;
      const map:Record<string,string>={undo:'undo',redo:'redo',selectAll:'editor.action.selectAll',find:'actions.find'};
      const id=map[action];if(!id)return;
      void ed.getAction(id)?.run();
      if(ed.hasTextFocus()||action==='find')ed.focus();
    },
  };
}