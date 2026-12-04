// Shared Monaco-based project editor wrapper with persisted preferences and theme handling.


export type EditorPrefs={fontSize:number;wrap:boolean;dark:boolean};

export type EditorPos={line:number;column:number};

export type ProjectEditor={

  get():string;

  set(value:string, path?:string):void;
  hasFocus():boolean;
  focus():void;

  refresh():void;

  onChange(cb:()=>void):void;

  selection():string;

  scrollTop():number;
  setScrollTop(px:number):void;

  getCursor():EditorPos;

  onCursor(cb:(pos:EditorPos)=>void):void;
  

  exec(action:string):void;
};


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