/** Imported only by the disposable Vite observation transform. No publication script. */
import { invoke } from "@tauri-apps/api/core";
const w = window as any;
const role = new URLSearchParams(location.search).has("epubSession") ? "epub" : "main";
/** The window's title with the EPUB tab on screen: the book's own title. */
const EPUB_TITLE = 'Résumé & <Notes> “一” — Clio';
const sleep = (ms = 60) => new Promise(r => setTimeout(r, ms));
const check = (v: unknown, message: string) => { if (!v) throw Error(message); };
let requestId=0;
const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();
w.__h1aOutbox=[];
w.__h1aReply=(reply:any)=>{const item=pending.get(reply.id);if(!item)return;pending.delete(reply.id);if(reply.error)item.reject(Error(reply.error));else item.resolve(reply.value)};
function request(value: object): Promise<any> {
 const id=++requestId;
 return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});w.__h1aOutbox.push({id,value:{...value,role:(value as any).role??role}})});
}
const passed = (name: string) => request({kind:'case',name});
async function until(fn: () => any, message: string) {
  const deadline=Date.now()+15000;
  while (!fn()) { if(Date.now()>deadline) throw Error(message); await sleep(); }
  await sleep(100);
}
async function poll(stage: string) {
  for(let i=0;i<500;i++) {const value=await request({kind:'poll',role});if(value){check(value.stage===stage,'Unexpected stage '+JSON.stringify(value));return value}await sleep()}
  throw Error('Missing '+stage);
}
function selectedDoc() {
  if(role==='main') return document;
  return w.__h1aEpub.view.renderer.getContents().find((c:any)=>!c.doc.getSelection()?.isCollapsed)?.doc;
}
async function physicalDrag(doc: Document, start: Text, end: Text, title: string) {
  const a=doc.createRange(),b=doc.createRange();
  a.setStart(start,1);a.setEnd(start,2);
  const last=Math.min(end.length-1,20);b.setStart(end,last-1);b.setEnd(end,last);
  const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
  let x=0,y=0;
  const frame=doc.defaultView?.frameElement;
  if(frame) {const rect=frame.getBoundingClientRect();x=rect.left;y=rect.top;}
  const points=[x+ar.left+1,y+ar.top+ar.height/2,x+br.right-1,y+br.top+br.height/2].map(n=>n*devicePixelRatio);
  await request({kind:'input',title,points});
  await sleep(120);
  const selected=doc.getSelection()!;
  check(!selected.isCollapsed && selected.toString().trim().length>4,'Physical drag did not select text '+JSON.stringify({points,text:selected.toString()}));
  const text=selected.toString();
  const copy=await request({kind:'input',title,copy:true});
  check(copy===text,'Clipboard differs from native selection '+JSON.stringify({copy,text}));
  return text;
}
function selectDeterministic(doc:Document,node:Text) {
 const range=doc.createRange();range.setStart(node,0);range.setEnd(node,Math.min(node.length,5));
 const selection=doc.getSelection()!;selection.removeAllRanges();selection.addRange(range);
 check(!selection.isCollapsed&&selection.toString().length>0,'Deterministic failure fixture selection unavailable '+JSON.stringify({length:node.length,text:selection.toString()}));
}
async function capture(session:any, doc:Document) {
  const selection=doc.getSelection()!,text=selection.toString();
  const start=selection.anchorNode,startOffset=selection.anchorOffset,end=selection.focusNode,endOffset=selection.focusOffset;
  const result=await session.capture();
  const nodeInfo=(node:Node|null)=>({connected:node?.isConnected??false,parent:(node as Element|null)?.parentElement?.outerHTML?.slice(0,240),textLayer:!!(node as Element|null)?.parentElement?.closest?.('.textLayer')});
  check(result.status==='resolved','Reader capture failed '+JSON.stringify({result,text,anchor:nodeInfo(start),focus:nodeInfo(end),offsets:[startOffset,endOffset],rangeCount:selection.rangeCount}));
  check(selection.toString()===text&&selection.anchorNode===start&&selection.anchorOffset===startOffset&&selection.focusNode===end&&selection.focusOffset===endOffset,'Capture changed selection');
  return result.value;
}
async function assertPainted(session:any,record:any) {
 const resolved=await session.resolveVisible(record.anchor);check(resolved.status==='resolved','Paint source unavailable');
 if(role==='main') {
   await until(()=>document.querySelector(`[data-highlight-id="${record.id}"] div`),'PDF paint missing');
   // Layout settles after a resize or relayout at its own pace (slower in the development build): wait for alignment.
   const aligned=()=>{
     const expected=resolved.value.flatMap((r:Range)=>[...r.getClientRects()]).filter((r:DOMRect)=>r.width&&r.height);
     const actual=[...document.querySelectorAll(`[data-highlight-id="${record.id}"] div`)].map(e=>e.getBoundingClientRect());
     return expected.every((r:DOMRect)=>actual.some(a=>Math.abs(a.left-r.left)<2&&Math.abs(a.top-r.top)<2&&Math.abs(a.width-r.width)<2&&Math.abs(a.height-r.height)<2));
   };
   await until(aligned,'PDF paint not aligned with exact ranges');
 } else {
   await until(()=>w.__h1aEpub.view.renderer.getContents().some((c:any)=>c.overlayer?.element.querySelector(`[data-highlight-id="${record.id}"]`)),'EPUB paint missing');
   for(const content of w.__h1aEpub.view.renderer.getContents()) {
     const group=content.overlayer?.element.querySelector(`[data-highlight-id="${record.id}"]`);
     if(group)check(group.getBoundingClientRect().width>0&&group.getBoundingClientRect().height>0,'EPUB empty paint');
   }
 }
}
async function clearNativeSelection(session:any,record:any,title:string) {
 const result=await session.resolveVisible(record.anchor);check(result.status==='resolved','Cannot inspect painted passage');
 const range=result.value[0] as Range,rect=[...range.getClientRects()].at(-1)!;
 const doc=range.startContainer.ownerDocument!,frame=doc.defaultView?.frameElement?.getBoundingClientRect();
 const x=((frame?.left??0)+rect.right+12)*devicePixelRatio,y=((frame?.top??0)+rect.top+rect.height/2)*devicePixelRatio;
 await sleep(600);await request({kind:'input',title,click:true,points:[x,y,x,y]});await sleep();
 check(doc.getSelection()?.isCollapsed,'Native click did not dismiss selection for raster inspection '+JSON.stringify({text:doc.getSelection()?.toString(),x,y}));
}
async function createFromIndex(session:any,title:string,increment=1,options:any={}) {
 const before=await session.list();
 const paintedIds=()=>role==='main'?[...document.querySelectorAll<HTMLElement>('.clio-persistent-highlights [data-highlight-id]')].map(e=>e.dataset.highlightId!).filter(Boolean):w.__h1aEpub.view.renderer.getContents().flatMap((c:any)=>[...(c.overlayer?.element as Element | undefined)?.querySelectorAll<HTMLElement>('[data-highlight-id]')??[]].map((e:HTMLElement)=>e.dataset.highlightId).filter(Boolean));
 const paintBefore=new Set<string>(paintedIds());
 const button=document.querySelector<HTMLElement>('.status-commands')!;check(button,'Commands button missing');
 const rect=button.getBoundingClientRect();const x=(rect.left+rect.width/2)*devicePixelRatio,y=(rect.top+rect.height/2)*devicePixelRatio;
 const nativeEvents:any[]=[];const observe=(event:Event)=>nativeEvents.push({type:event.type,target:(event.target as HTMLElement)?.className??(event.target as HTMLElement)?.tagName,button:event.type==='click'?(event as MouseEvent).detail:undefined});
 for(const type of ['pointerdown','mousedown','click','mouseup','pointerup'])button.addEventListener(type,observe);
 // Over an EPUB tab the footer is the shell's, so its button is not this reader's: `:` opens the palette there.
 await request(role==='main'?{kind:'input',title,click:true,points:[x,y,x,y]}:{kind:'input',title,keys:['colon']});
 try { await until(()=>document.querySelector('.command-palette'),'Index missing'); }
 catch(error) { throw Error(String(error)+' '+JSON.stringify({nativeEvents,button:button.isConnected,buttonRect:button.getBoundingClientRect().toJSON(),overlay:document.querySelector('.status-input')?'search':null,palette:!!document.querySelector('.command-palette'),focus:(document.activeElement as HTMLElement)?.outerHTML?.slice(0,300),selection:document.getSelection()?.toString(),body:document.body.innerText.slice(-500)})); }
 for(const type of ['pointerdown','mousedown','click','mouseup','pointerup'])button.removeEventListener(type,observe);
 const down=nativeEvents.findIndex(event=>event.type==='pointerdown'),mouseDown=nativeEvents.findIndex(event=>event.type==='mousedown'),click=nativeEvents.findIndex(event=>event.type==='click');
 if(role==='main')check(click>=0&&(down>=0&&click>down||down<0&&mouseDown>=0&&click>mouseDown),'Native button action did not deliver an activation event before click '+JSON.stringify(nativeEvents));
 if(options.openOnly)return {...await session.list(),changed:false};
 // The button opens the palette with its input focused (Palette v2); a further `:` would be typed into it.
 await request({kind:'input',title,text:'highlight'});
 await until(()=>document.querySelector('.command-palette')?.textContent?.includes('Highlight selection'),'Highlight command missing');
 if(role==='main'&&!before.records.length) {
  await request({kind:'writePermission',blocked:true});
  await request({kind:'input',title,keys:['Return']});
  await until(()=>document.body.textContent?.includes('Could not save highlight'),'Storage error feedback missing');
  check(document.querySelector('.command-palette'),'Failed save discarded Index draft');
  check((await session.list()).records.length===before.records.length,'Failed save wrote a record');
  await request({kind:'writePermission',blocked:false});
  await passed('Native write failure retains validated creation intent for explicit retry');
 }
 const hold=(role==='main'&&before.records.some((r:any)=>r.id==='future')&&!before.records.some((r:any)=>r.anchor?.segments?.length===2))||(role==='epub'&&options.holdEpubSave)||!!options.holdMode;
 if(hold){w.__h1bHold=true;w.__h1bAccepted=false}
 if(options.holdMode==='failure-search')w.__h1bFail=true;
 await request({kind:'input',title,keys:['Return']});
 if(hold){
  await until(()=>w.__h1bAccepted,'Native save not accepted');
  if(options.holdMode==='dismiss-reopen'){
   await request({kind:'input',title,keys:['Escape']});await sleep();await request({kind:'input',title,keys:['Escape']});await until(()=>!document.querySelector('.command-palette'),'Originating Index did not dismiss');
   const button=document.querySelector<HTMLElement>('.status-commands')!.getBoundingClientRect();await request(role==='main'?{kind:'input',title,points:[(button.left+button.width/2)*devicePixelRatio,(button.top+button.height/2)*devicePixelRatio,(button.left+button.width/2)*devicePixelRatio,(button.top+button.height/2)*devicePixelRatio]}:{kind:'input',title,keys:['colon']});
   await until(()=>document.querySelector('.command-palette'),'New Index did not open');
   const filter=document.querySelector<HTMLInputElement>('.command-filter');await until(()=>document.activeElement===filter,'Reopened Index did not receive command focus');
   await request({kind:'input',title,text:'search'});await until(()=>filter?.value==='search','Reopened Index did not accept keyboard interaction').catch(error=>{throw Error(String(error)+' '+JSON.stringify({value:filter?.value,connected:filter?.isConnected,focus:(document.activeElement as HTMLElement)?.className}))});
   await until(()=>![...document.querySelectorAll('.status-feedback')].some(node=>node.textContent==='Highlight saved'||node.textContent==='Already highlighted'),'Previous highlight feedback did not clear');
   w.__h1bHold=false;w.__h1bRelease();await sleep(300);
   check(document.querySelector('.command-palette'),'Old completion dismissed reopened Index');
   check(document.activeElement===filter,'Old completion stole reopened Index focus');
   check(filter?.value==='search','Old completion changed reopened Index query');
   check(![...document.querySelectorAll('.status-feedback')].some(node=>node.textContent==='Highlight saved'||node.textContent==='Already highlighted'),'Stale success feedback appeared in reopened Index');
   await until(()=>session.list().then((r:any)=>r.records.length===before.records.length+increment),'Accepted dismissed save did not persist');
   await passed(role==='main'?'Delayed PDF save preserves reopened Index':'Delayed EPUB save preserves reopened Index');
   return {...await session.list(),changed:true};
  }
  await request({kind:'input',title,keys:['Control_L+a']});
  await request({kind:'input',title,text:'search'});
  await request({kind:'input',title,keys:['Return']});
  const query=document.querySelector<HTMLInputElement>('.status-input');
  await until(()=>query,'Search interface did not open');
  await request({kind:'input',title,keys:['Control_L+a']});
  await request({kind:'input',title,text:'Anchor'});
  try { await until(()=>document.activeElement===document.querySelector('.status-input')&&(document.querySelector('.status-input') as HTMLInputElement).value==='Anchor','Search query/focus not established'); }
  catch(error) { throw Error(String(error)+' '+JSON.stringify({role,queryConnected:query?.isConnected,queryValue:query?.value,currentValue:document.querySelector<HTMLInputElement>('.status-input')?.value,focus:(document.activeElement as HTMLElement)?.outerHTML?.slice(0,400),palette:document.querySelector('.command-palette')?.textContent?.slice(0,300),body:document.body.innerText.slice(-700)})); }
  if(options.holdMode!=='failure-search') await until(()=>![...document.querySelectorAll('.status-feedback')].some(node=>node.textContent==='Highlight saved'||node.textContent==='Already highlighted'),'Previous highlight feedback did not clear');
  w.__h1bHold=false;w.__h1bRelease();await sleep(300);
  if(options.holdMode==='failure-search'){
   check(document.querySelector('.status-input')?.isConnected,'Delayed failure dismissed Search');
   check(document.activeElement===document.querySelector('.status-input'),'Delayed failure stole Search focus');
   check((document.querySelector('.status-input') as HTMLInputElement)?.value==='Anchor','Delayed failure changed Search query');
   check(!document.body.textContent?.includes('Could not save highlight'),'Stale save failure appeared in Search');
   const afterFailure=await session.list();check(afterFailure.records.length===before.records.length,'Delayed failed save created a record');
   const phantom=paintedIds().some((id:string)=>!paintBefore.has(id));
   check(!phantom,'Delayed failed save introduced phantom highlight paint');
   await passed(role==='main'?'Delayed PDF failure leaves Search and records unchanged':'Delayed EPUB failure leaves Search and records unchanged');
   await request({kind:'input',title,keys:['Escape']});await until(()=>!document.querySelector('.status-input'),'Search did not close after failure check');
   return {...afterFailure,changed:false};
  }
  check(document.querySelector('.status-input')?.isConnected,'Stale success dismissed direct Search transition');
  check(document.activeElement===document.querySelector('.status-input'),'Stale success stole Search focus');
  check((document.querySelector('.status-input') as HTMLInputElement)?.value==='Anchor','Stale success changed Search query');
  check(![...document.querySelectorAll('.status-feedback')].some(node=>node.textContent==='Highlight saved'||node.textContent==='Already highlighted'),'Stale success feedback appeared in Search');
  await until(()=>session.list().then((r:any)=>r.records.length===before.records.length+increment),'Accepted save did not persist after Search transition');
  await passed(role==='main'?'Delayed PDF save preserves direct Search interface':'Delayed EPUB save preserves direct Search interface');
  await request({kind:'input',title,keys:['Escape']});
  await until(()=>!document.querySelector('.status-input'),'Search did not close after regression check');
  return {...await session.list(),changed:true};
 }
 await until(()=>!document.querySelector('.command-palette'),'Highlight did not finish');
 const after=await session.list();check(after.records.length===before.records.length+increment,'Explicit action did not save exactly once');
 if(options.expectedExcerpt){const added=after.records[after.records.length-1];check(added.excerpt===options.expectedExcerpt,'Highlight creation did not use the validated pre-focus draft');const resolved=await session.resolve(added.anchor);const exact=added.anchor.model==='pdf-text-offset-v1'?added.anchor.segments.map((segment:any)=>segment.exact).join(''):added.anchor.exact;check(resolved.status==='resolved'&&resolved.value.map((range:Range)=>range.toString()).join('')===exact,'Pre-focus draft did not resolve to its exact anchored text');}
 return {...after,changed:true};
}
async function main(config:any) {
  await until(()=>w.__h1aApp,'App unavailable');
  if(config.scenario.startsWith('epub-')) {
    const epubPath=await invoke<string>('canonicalize_epub_path',{path:config.directory+'/status.epub'});
    await w.__h1aApp.open({kind:'epub',name:'status.epub',path:epubPath,bytes:null});
    await request({kind:'queue',role:'epub',command:{stage:'epubScenario'}});
    await poll('epubScenarioDone');
    await request({kind:'result',done:true});
    return;
  }
  const source=async(name:string)=>{
    const path=await invoke<string>('canonicalize_pdf_path',{path:config.directory+'/'+name});
    const bytes=new Uint8Array(await invoke<ArrayBuffer>('read_pdf_file',{path}));
    return {kind:'pdf',name,path,bytes};
  };
  const open=async(name='status.pdf')=>{
    const previous=w.__h1aPdf?.session;
    await w.__h1aApp.open(await source(name));
    await until(()=>w.__h1aPdf?.session&&w.__h1aPdf.session!==previous&&document.querySelector('.textLayer span')?.textContent?.includes('Anchor'),'PDF committed owner missing');
    await sleep(350);
  };
  if(config.scenario==='pdf-search-index') {
    await open();const session=w.__h1aPdf.session;
    w.__h1aPdf.setContinuousScrolling(true);w.__h1aPdf.setZoomState({mode:'manual',basis:'fit-page',factor:.55});
    await until(()=>document.querySelector('.page[data-page-number="2"] .textLayer span'),'Second PDF page text missing');
    w.__h1aPdf.search.setQuery('Anchor');await sleep();await w.__h1aPdf.search.runSearch();w.__h1aPdf.showMarks();
    await until(()=>document.querySelectorAll('.pdfjs-search-highlight').length>0,'PDF search did not paint');
    const spans=[...document.querySelectorAll('.textLayer span:not(.markedContent)')].filter((s:any)=>s.firstChild?.nodeType===3) as HTMLElement[];
    check(spans.length>=3,'PDF search fixture does not expose three text items');
    await physicalDrag(document,spans[0].firstChild as Text,spans[1].firstChild as Text,'status.pdf — Clio');await capture(session,document);
    const selected=await physicalDrag(document,spans[0].firstChild as Text,spans[2].firstChild as Text,'status.pdf — Clio');await capture(session,document);
    await createFromIndex(session,'status.pdf — Clio',1,{expectedExcerpt:selected});
    await passed('PDF search coexistence mouse activation preserves and creates from the validated selection');
    await request({kind:'result',done:true});return;
  }
  await open();
  const spans=[...document.querySelectorAll('.textLayer span:not(.markedContent)')].filter((s:any)=>s.firstChild?.nodeType===3) as HTMLElement[];
  check(spans.length>=2,'Missing multi-item fixture');
  await physicalDrag(document,spans[0].firstChild as Text,spans[1].firstChild as Text,'status.pdf — Clio');
  check(document.getSelection()!.getRangeAt(0).startContainer!==document.getSelection()!.getRangeAt(0).endContainer,'Native selection did not span text items');
  const session=w.__h1aPdf.session;
  const captured=await capture(session,document);
  const added=await createFromIndex(session,'status.pdf — Clio');check(added?.changed,'Native PDF add failed');
  const record=added.records.find((r:any)=>r.version===1);
  const resolved=await session.resolve(record.anchor);check(resolved.status==='resolved','PDF initial resolve');
  check(resolved.value.map((r:Range)=>r.toString()).join('')===record.anchor.segments.map((s:any)=>s.exact).join(''),'PDF exact ranges');
  await until(()=>document.querySelector('.clio-persistent-highlights [style]'),'Persistent PDF paint missing');
  await assertPainted(session,record);
  await physicalDrag(document,spans[0].firstChild as Text,spans[1].firstChild as Text,'status.pdf — Clio');
  await createFromIndex(session,'status.pdf — Clio',0);
  await passed('Duplicate explicit creation preserves one native record');
  await clearNativeSelection(session,record,'status.pdf — Clio');
  for(const theme of ['theme_light','theme_dark','theme_sepia','theme_zathura_dark','theme_gruvbox_dark','theme_solarized_dark','theme_rose_pine_dawn']) {
    w.__h1aPdf.command(theme);await sleep(500);await assertPainted(session,record);
    await request({kind:'input',title:'status.pdf — Clio',snapshot:'pdf-'+theme});
  }
  w.__h1aPdf.command('theme_original');await sleep(300);
  await passed('PDF native multi-item drag, clipboard, unchanged capture, real IPC add/resolve');
  await request({kind:'future',path:config.directory+'/status.pdf'});
  w.__h1aPdf.setContinuousScrolling(true);w.__h1aPdf.setZoomState({mode:'manual',basis:'fit-page',factor:.55});
  await until(()=>document.querySelector('.page[data-page-number="2"] .textLayer span'),'Second PDF page text missing');await sleep(500);
  const firstNode=document.querySelector('.page[data-page-number="1"] .textLayer span')!.firstChild as Text;
  const secondNode=document.querySelector('.page[data-page-number="2"] .textLayer span')!.firstChild as Text;
  await physicalDrag(document,firstNode,secondNode,'status.pdf — Clio');
  const multi=await createFromIndex(session,'status.pdf — Clio');
  const multiRecord=multi.records.find((r:any)=>r.anchor?.segments?.length===2);check(multiRecord,'Native cross-page highlight missing');await assertPainted(session,multiRecord);
  await passed('PDF native cross-page creation and exact persistent geometry');
  for(const [name,change] of [
    ['zoom',()=>w.__h1aPdf.setZoomState({mode:'manual',basis:'fit-page',factor:1.3})],
    ['spread',()=>w.__h1aPdf.setViewMode('spread')],
    ['continuous',()=>w.__h1aPdf.setContinuousScrolling(true)],
  ] as const) {
    change();await sleep(700);const result=await session.resolve(record.anchor);check(result.status==='resolved','PDF '+name+' resolve '+JSON.stringify(result));await assertPainted(session,record);
  }
  const resizeViewport=document.querySelector<HTMLElement>('.document-viewport')!;
  const priorWidth=resizeViewport.style.width;resizeViewport.style.width='600px';await sleep(700);await assertPainted(session,record);
  resizeViewport.style.width=priorWidth;await sleep(700);await assertPainted(session,record);
  await passed('PDF live reader viewport resize preserves exact painted geometry');
  const pageView=w.__h1aPdf.viewer.getPageView(0);
  const oldLayer=document.querySelector('.textLayer');pageView.reset();w.__h1aPdf.viewer.update();
  await until(()=>document.querySelector('.textLayer')!==oldLayer&&document.querySelector('.textLayer span'),'Text layer was not recreated');
  check((await session.resolve(record.anchor)).status==='resolved','PDF recreated layer resolution');await assertPainted(session,record);
  await passed('PDF zoom, spread, continuous and actual page-view text-layer recreation');
  w.__h1aPdf.search.setQuery('Anchor');await sleep();await w.__h1aPdf.search.runSearch();w.__h1aPdf.showMarks();
  await until(()=>document.querySelectorAll('.pdfjs-search-highlight').length>0,'PDF search did not paint');
  const searchSpans=[...document.querySelectorAll('.textLayer span:not(.markedContent)')].filter((s:any)=>s.firstChild?.nodeType===3) as HTMLElement[];
  await physicalDrag(document,searchSpans[0].firstChild as Text,searchSpans[1].firstChild as Text,'status.pdf — Clio');
  await capture(session,document);
  const highlights=[...document.querySelectorAll('.pdfjs-search-highlight')];
  const viewport=document.querySelector<HTMLElement>('.document-viewport')!;check(viewport,'PDF viewport missing');
  const beforeScroll=[viewport.scrollTop,viewport.scrollLeft],beforeFocus=document.activeElement,beforeSelection=document.getSelection()!.toString();
  check((await session.resolve(record.anchor)).status==='resolved','PDF search coexistence resolve');
  check(highlights.every(h=>h.isConnected)&&document.querySelectorAll('.pdfjs-search-highlight').length===highlights.length,'PDF search geometry changed');
  check(beforeScroll[0]===viewport.scrollTop&&beforeScroll[1]===viewport.scrollLeft,'PDF resolution navigated');
  check(document.activeElement===beforeFocus&&document.getSelection()!.toString()===beforeSelection,'PDF resolution changed selection/focus');
  await passed('PDF normal search painting survives anchor resolution');
  await physicalDrag(document,searchSpans[0].firstChild as Text,searchSpans[2].firstChild as Text,'status.pdf — Clio');
  await capture(session,document);
  const dismissed=await createFromIndex(session,'status.pdf — Clio',1,{holdMode:'dismiss-reopen'});
  const dismissedRecord=dismissed.records[dismissed.records.length-1];await assertPainted(session,dismissedRecord);
  await passed('PDF dismissed/reopened Index accepted save rendered');
  await request({kind:'input',title:'status.pdf — Clio',keys:['Escape']});await request({kind:'input',title:'status.pdf — Clio',keys:['Escape']});await until(()=>!document.querySelector('.command-palette'),'Reopened PDF Index did not dismiss');
  const failureLayer=document.querySelector<HTMLElement>('.page[data-page-number="3"] .textLayer');
  const failureSpans=[...(failureLayer?.querySelectorAll('span:not(.markedContent)')??[])].filter((s:any)=>s.firstChild?.nodeType===3) as HTMLElement[];check(failureLayer?.isConnected&&failureSpans.length>=2&&failureSpans.every(span=>span.isConnected),'PDF failure fixture text layer is not current');
  const failurePage=failureLayer!.closest<HTMLElement>('.page')!,failureViewport=document.querySelector<HTMLElement>('.document-viewport')!;
  failurePage.scrollIntoView({block:'center'});await until(()=>{const page=failurePage.getBoundingClientRect(),viewport=failureViewport.getBoundingClientRect();return page.top<viewport.bottom&&page.bottom>viewport.top},'PDF failure page did not enter viewport');
  await physicalDrag(document,failureSpans[0].firstChild as Text,failureSpans[1].firstChild as Text,'status.pdf — Clio');
  await capture(session,document);await createFromIndex(session,'status.pdf — Clio',1,{holdMode:'failure-search'});
  await passed('PDF delayed failure Search regression completed');
  const pending=session.resolve(record.anchor),oldId=w.__h1aPdf.lease;
  await w.__h1aPdf.close();check((await pending).status==='unavailable','Stale PDF resolution accepted');
  check((await session.capture()).status==='unavailable'&&await session.add(captured)===null,'Closed PDF owner accepted operation');
  try {await invoke('pdf_highlights',{sessionId:oldId,action:'list',draft:null});throw Error('retired lease accepted')}catch(e){check(!String(e).includes('retired lease accepted'),'Retired PDF IPC accepted')}
  await open();
  w.__h1aPdf.command('goto_beginning');await until(()=>document.querySelector('.page[data-page-number="1"]'),'Reopened first PDF page missing');
  document.querySelector<HTMLElement>('.page[data-page-number="1"]')!.scrollIntoView({block:'start'});
  await until(()=>document.querySelector('.page[data-page-number="1"] .textLayer span'),'Reopened first PDF text layer missing');
  const listed=await w.__h1aPdf.session.list();check(listed.records.some((r:any)=>r.id===record.id)&&listed.records.some((r:any)=>r.id==='future'&&r.opaque.keep),'PDF persistence/unknown preservation');
  const reopenedResolution=await w.__h1aPdf.session.resolve(record.anchor);check(reopenedResolution.status==='resolved','PDF reopen resolution '+JSON.stringify(reopenedResolution));
  await until(()=>document.querySelector('.clio-persistent-highlights [style]'),'Reopened PDF paint missing');await assertPainted(w.__h1aPdf.session,record);
  const changed=structuredClone(record.anchor);changed.segments[0].exact='changed';check((await w.__h1aPdf.session.resolve(changed)).status==='unavailable','Invalid PDF anchor accepted');
  const retained=w.__h1aPdf.session;
  // A path already open in a tab is shown, not read again (W0 tabs): the invalid bytes need a path of their own.
  await w.__h1aApp.open({kind:'pdf',name:'invalid.pdf',path:config.directory+'/invalid.pdf',bytes:new Uint8Array([0,1,2])});
  await until(()=>document.querySelector('.error-banner')?.textContent?.includes('Could not open'),'Invalid replacement not reported');
  check((await retained.resolve(record.anchor)).status==='resolved','Invalid replacement retired committed reader');
  const old=retained;const a=await source('status.pdf'),b=await source('replacement.pdf');
  await Promise.all([w.__h1aApp.open(a),w.__h1aApp.open(b)]);
  await until(()=>w.__h1aPdf.session&&w.__h1aPdf.session!==old&&document.title==='replacement.pdf — Clio','Rapid replacement failed');
  check((await old.resolve(record.anchor)).status==='unavailable','Replaced PDF owner accepted resolution');
  await passed('PDF reopen identity, unsupported records, invalid anchors/replacement, rapid replacement and retired IPC');
  const replayOwner=w.__h1aPdf.session,oldApp=w.__h1aApp;
  const replayPending=replayOwner.resolve(record.anchor);
  w.__h1aReplay();await until(()=>w.__h1aApp!==oldApp,'StrictMode root did not remount');
  await open();
  check((await replayPending).status==='unavailable'&&(await replayOwner.capture()).status==='unavailable','Replayed owner accepted operation');
  check((await w.__h1aPdf.session.resolve(record.anchor)).status==='resolved','Remount lost persisted anchor');
  await passed('Actual StrictMode reader remount retires outstanding anchor work');
  const epubPath=await invoke<string>('canonicalize_epub_path',{path:config.directory+'/status.epub'});
  // As Ctrl+T: a new tab beside the PDF's.
  const openEpub=()=>w.__h1aApp.open({kind:'epub',name:'status.epub',path:epubPath,bytes:null},undefined,'new');
  await openEpub();
  await poll('epub1');
  // The reader unmounted itself, so it cannot drain: its session ends at the 5 s close timeout.
  w.__h1aApp.closeTab();await sleep(6000);
  await openEpub();
  await poll('epub2');
  // An EPUB tab leaves the PDF tab alone (W0 tabs): reopening the PDF's
  // path shows that tab, and its committed owner is the same one.
  const pdfOwner=w.__h1aPdf.session;check(pdfOwner,'PDF owner did not survive the EPUB tabs');
  await w.__h1aApp.open(await source('status.pdf'));
  check(w.__h1aPdf.session===pdfOwner,'Reopening an open PDF path replaced its tab '+JSON.stringify({same:w.__h1aPdf.session===pdfOwner,title:document.title}));
  await passed('Native PDF and EPUB records coexist across format replacement');
  await request({kind:'result',done:true});
}
async function epub(config:any) {
  await until(()=>w.__h1aEpub?.session,'EPUB committed owner missing');await sleep(300);
  const api=()=>w.__h1aEpub,session=api().session;
  // The candidate reader may be ready before the shell commits it.
  let committed=false;
  for(let attempt=0;attempt<100;attempt++){
    try{if(await session.list()){committed=true;break}}catch(error){if(error!=="Uncommitted EPUB session")throw error}
    await sleep(100);
  }
  check(committed,'EPUB candidate was not committed');
  // Committed under the page before it: the swap that shows it, and gives it the pointer, comes next.
  await sleep(1500);

  if(config.scenario==='epub-dismiss-reopen') {
    await poll('epubScenario');await api().navigate(0);await sleep(200);
    const content=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-1'));
    const node=content.doc.querySelector('#text-1').firstChild as Text;
    await physicalDrag(content.doc,node,node,EPUB_TITLE);await capture(session,content.doc);
    const result=await createFromIndex(session,EPUB_TITLE,1,{holdMode:'dismiss-reopen'});
    const record=result.records[result.records.length-1];check((await session.resolve(record.anchor)).status==='resolved','Dismissed EPUB save did not resolve');
    await assertPainted(session,record);await passed('Delayed EPUB success preserves reopened Index, interaction, persistence and paint');
    await request({kind:'input',title:EPUB_TITLE,keys:['Escape']});await request({kind:'input',title:EPUB_TITLE,keys:['Escape']});await until(()=>!document.querySelector('.command-palette'),'Reopened EPUB Index did not dismiss');
    const failureDoc=api().view.renderer.getContents().find((c:any)=>c.index===0).doc;
    const failureNode=failureDoc.querySelector('#text-2').firstChild as Text;selectDeterministic(failureDoc,failureNode);await capture(session,failureDoc);
    await createFromIndex(session,EPUB_TITLE,1,{holdMode:'failure-search'});
    await passed('Same-session EPUB delayed failure preserves Search after dismissed/reopened Index');
    await request({kind:'queue',role:'main',command:{stage:'epubScenarioDone'}});return;
  }
  if(config.scenario==='epub-failure-search') {
    await poll('epubScenario');await api().navigate(0);await sleep(200);
    const content=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-2'));
    const node=content.doc.querySelector('#text-2').firstChild as Text;
    selectDeterministic(content.doc,node);await capture(session,content.doc);
    await createFromIndex(session,EPUB_TITLE,1,{holdMode:'failure-search'});
    await passed('Delayed EPUB failure preserves Search state and leaves records/paint unchanged');
    await request({kind:'queue',role:'main',command:{stage:'epubScenarioDone'}});return;
  }

  if(config.epubRun===1) {
    await api().navigate(0);await sleep(200);
    const content=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0'));
    const node=content.doc.querySelector('#text-0').firstChild as Text;
    await physicalDrag(content.doc,node,node,EPUB_TITLE);
    await capture(session,content.doc);
    const added=await createFromIndex(session,EPUB_TITLE,1,config);check(added?.changed,'EPUB native add');
    const record=added.records.find((r:any)=>r.version===1);
    check((await session.resolve(record.anchor)).status==='resolved','EPUB initial resolution');
    await until(()=>api().view.renderer.getContents().some((c:any)=>c.overlayer?.element?.querySelector('[data-highlight-id]')),'Persistent EPUB paint missing');
    await clearNativeSelection(session,record,EPUB_TITLE);
    for(const theme of ['light','dark','sepia','zathura-dark','gruvbox-dark','solarized-dark','rose-pine-dawn']) {
      api().setPreferences({...api().preferences,theme});await sleep(500);await assertPainted(session,record);
      await request({kind:'input',title:EPUB_TITLE,snapshot:'epub-'+theme});
    }
    api().setPreferences({...api().preferences,theme:'original'});await sleep(300);
    await passed('EPUB publication native drag/copy, unchanged capture and real session-authorized add');
    const sectionDoc=api().view.renderer.getContents().find((c:any)=>c.index===0).doc;
    const secondText=sectionDoc.querySelector('#text-1').firstChild as Text;
    await physicalDrag(sectionDoc,secondText,secondText,EPUB_TITLE);await capture(session,sectionDoc);
    const reopened=await createFromIndex(session,EPUB_TITLE,1,{holdMode:'dismiss-reopen'});
    await assertPainted(session,reopened.records[reopened.records.length-1]);
    await passed('EPUB dismissed/reopened Index accepted save rendered');
    await request({kind:'input',title:EPUB_TITLE,keys:['Escape']});await request({kind:'input',title:EPUB_TITLE,keys:['Escape']});await until(()=>!document.querySelector('.command-palette'),'Reopened EPUB Index did not dismiss');
    const failureDoc=api().view.renderer.getContents().find((c:any)=>c.index===0).doc;
    const thirdText=failureDoc.querySelector('#text-2').firstChild as Text;
    selectDeterministic(failureDoc,thirdText);await capture(session,failureDoc);
    await createFromIndex(session,EPUB_TITLE,1,{holdMode:'failure-search'});
    await passed('EPUB delayed failure Search regression completed');
    for(const mode of ['continuous','paged']) {
      api().setMode(mode);await sleep(500);check((await session.resolve(record.anchor)).status==='resolved','EPUB '+mode+' reflow');await assertPainted(session,record);
      const doc=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0')).doc;
      const text=doc.querySelector('#text-0').firstChild as Text;
      await physicalDrag(doc,text,text,EPUB_TITLE);await capture(session,doc);
    }
    api().setPreferences({...api().preferences,fontScale:150});await sleep(600);
    check((await session.resolve(record.anchor)).status==='resolved','EPUB typography');await assertPainted(session,record);
    await api().navigate(2);await sleep(400);check((await session.resolve(record.anchor)).status==='resolved','EPUB unloaded-section canonical resolution');
    await api().navigate(0);await sleep(400);
    const live=api().view.renderer.getContents().find((c:any)=>c.index===0).doc;
    const textNode=live.querySelector('#text-0').firstChild as Text;
    await physicalDrag(live,textNode,textNode,EPUB_TITLE);
    await capture(session,live);
    api().setSearchQuery('Reliable reading');await sleep();await api().runSearch();
    await until(()=>api().matches.length>0,'EPUB search missing');await sleep(300);
    const searchDoc=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0')).doc;
    const searchNode=searchDoc.querySelector('#text-0').firstChild as Text;
    await physicalDrag(searchDoc,searchNode,searchNode,EPUB_TITLE);const captured=await capture(session,searchDoc);
    const cfi=api().view.lastLocation.cfi,focus=document.activeElement,selection=selectedDoc()?.getSelection()?.toString();
    check((await session.resolve(record.anchor)).status==='resolved','EPUB search coexistence');
    check(api().view.lastLocation.cfi===cfi&&document.activeElement===focus&&selectedDoc()?.getSelection()?.toString()===selection,'EPUB resolution changed navigation/focus/selection');
    const changed=structuredClone(record.anchor);changed.exact='changed';check((await session.resolve(changed)).status==='unavailable','EPUB changed anchor accepted');
    await passed('EPUB paged/continuous, typography, section replacement, search coexistence, invalid anchor');
    // Close the reader's document (unmount, as on close) while a captured selection is held, like the PDF branch.
    const pending=session.resolve(record.anchor);
    w.__h1aEpubUnmount();
    check((await pending).status==='unavailable','Stale EPUB resolution accepted');
    check((await session.capture()).status==='unavailable'&&await session.add(captured)===null,'Closed EPUB owner accepted operation');
    await passed('EPUB closed owner rejects a captured selection');
    await request({kind:'queue',role:'main',command:{stage:'epub1',record,oldId:new URLSearchParams(location.search).get('epubSession')}});
  } else {
    const listed=await session.list(),previous=config.previousEpub;
    check(listed?.records.some((r:any)=>r.id===previous.record.id),'EPUB reopen persistence');
    check((await session.resolve(previous.record.anchor)).status==='resolved','EPUB reopen CFI resolution');await assertPainted(session,previous.record);
    let rejected=false;try {await invoke('epub_highlights',{sessionId:previous.oldId,action:'list',draft:null})}catch{rejected=true}check(rejected,'Retired EPUB session accepted');
    await passed('EPUB close/replacement/reopen native persistence and retired-session rejection');
    await request({kind:'queue',role:'main',command:{stage:'epub2'}});
  }
}
(async()=>{const config=await request({kind:'config',role});if(role==='main')await main(config);else await epub(config)})().catch(error=>request({kind:'result',error:String(error)+'\n'+error.stack}));
