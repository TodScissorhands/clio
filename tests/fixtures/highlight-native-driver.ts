/** Imported only by the disposable Vite observation transform. No publication script. */
import { invoke } from "@tauri-apps/api/core";
const w = window as any;
const role = new URLSearchParams(location.search).has("epubSession") ? "epub" : "main";
const sleep = (ms = 60) => new Promise(r => setTimeout(r, ms));
const check = (v: unknown, message: string) => { if (!v) throw Error(message); };
let requestId=0;
const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();
w.__h1aOutbox=[];
w.__h1aReply=(reply:any)=>{const item=pending.get(reply.id);if(!item)return;pending.delete(reply.id);if(reply.error)item.reject(Error(reply.error));else item.resolve(reply.value)};
function request(value: object): Promise<any> {
 const id=++requestId;
 return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});w.__h1aOutbox.push({id,value})});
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
async function capture(session:any, doc:Document) {
  const selection=doc.getSelection()!,text=selection.toString();
  const start=selection.anchorNode,startOffset=selection.anchorOffset,end=selection.focusNode,endOffset=selection.focusOffset;
  const result=await session.capture();
  check(result.status==='resolved','Reader capture failed '+JSON.stringify(result));
  check(selection.toString()===text&&selection.anchorNode===start&&selection.anchorOffset===startOffset&&selection.focusNode===end&&selection.focusOffset===endOffset,'Capture changed selection');
  return result.value;
}
async function main(config:any) {
  await until(()=>w.__h1aApp,'App unavailable');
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
  await open();
  const spans=[...document.querySelectorAll('.textLayer span:not(.markedContent)')].filter((s:any)=>s.firstChild?.nodeType===3) as HTMLElement[];
  check(spans.length>=2,'Missing multi-item fixture');
  const text=await physicalDrag(document,spans[0].firstChild as Text,spans[1].firstChild as Text,'status.pdf — Clio');
  check(document.getSelection()!.getRangeAt(0).startContainer!==document.getSelection()!.getRangeAt(0).endContainer,'Native selection did not span text items');
  const session=w.__h1aPdf.session;
  const captured=await capture(session,document);
  const added=await session.add(captured);check(added?.changed,'Native PDF add failed');
  const record=added.records.find((r:any)=>r.version===1);
  const resolved=await session.resolve(record.anchor);check(resolved.status==='resolved','PDF initial resolve');
  check(resolved.value.map((r:Range)=>r.toString()).join('')===record.anchor.segments.map((s:any)=>s.exact).join(''),'PDF exact ranges');
  await passed('PDF native multi-item drag, clipboard, unchanged capture, real IPC add/resolve');
  await request({kind:'future',path:config.directory+'/status.pdf'});
  for(const [name,change] of [
    ['zoom',()=>w.__h1aPdf.setZoomState({mode:'manual',basis:'fit-page',factor:1.3})],
    ['spread',()=>w.__h1aPdf.setViewMode('spread')],
    ['continuous',()=>w.__h1aPdf.setContinuousScrolling(true)],
  ] as const) {
    change();await sleep(700);const result=await session.resolve(record.anchor);check(result.status==='resolved','PDF '+name+' resolve '+JSON.stringify(result));
  }
  const pageView=w.__h1aPdf.viewer.getPageView(0);
  const oldLayer=document.querySelector('.textLayer');pageView.reset();w.__h1aPdf.viewer.update();
  await until(()=>document.querySelector('.textLayer')!==oldLayer&&document.querySelector('.textLayer span'),'Text layer was not recreated');
  check((await session.resolve(record.anchor)).status==='resolved','PDF recreated layer resolution');
  await passed('PDF zoom, spread, continuous and actual page-view text-layer recreation');
  w.__h1aPdf.search.setQuery('Anchor');await sleep();await w.__h1aPdf.search.runSearch();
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
  const pending=session.resolve(record.anchor),oldId=w.__h1aPdf.lease;
  await w.__h1aPdf.close();check((await pending).status==='unavailable','Stale PDF resolution accepted');
  check((await session.capture()).status==='unavailable'&&await session.add(captured)===null,'Closed PDF owner accepted operation');
  try {await invoke('pdf_highlights',{sessionId:oldId,action:'list',draft:null});throw Error('retired lease accepted')}catch(e){check(!String(e).includes('retired lease accepted'),'Retired PDF IPC accepted')}
  await open();
  const listed=await w.__h1aPdf.session.list();check(listed.records.some((r:any)=>r.id===record.id)&&listed.records.some((r:any)=>r.id==='future'&&r.opaque.keep),'PDF persistence/unknown preservation');
  check((await w.__h1aPdf.session.resolve(record.anchor)).status==='resolved','PDF reopen resolution');
  const changed=structuredClone(record.anchor);changed.segments[0].exact='changed';check((await w.__h1aPdf.session.resolve(changed)).status==='unavailable','Invalid PDF anchor accepted');
  const retained=w.__h1aPdf.session;
  await w.__h1aApp.open({kind:'pdf',name:'invalid.pdf',path:config.directory+'/status.pdf',bytes:new Uint8Array([0,1,2])});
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
  await w.__h1aApp.open({kind:'epub',name:'status.epub',path:epubPath,bytes:null});
  await poll('epub1');
  await w.__h1aApp.open({kind:'epub',name:'status.epub',path:epubPath,bytes:null});
  await poll('epub2');
  await open();
  await passed('Native PDF and EPUB records coexist across format replacement');
  await request({kind:'result',done:true});
}
async function epub(config:any) {
  await until(()=>w.__h1aEpub?.session,'EPUB committed owner missing');await sleep(300);
  const api=()=>w.__h1aEpub,session=api().session;
  if(config.epubRun===1) {
    await api().navigate(0);await sleep(200);
    const content=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0'));
    const node=content.doc.querySelector('#text-0').firstChild as Text;
    await physicalDrag(content.doc,node,node,'status.epub — Clio');
    const captured=await capture(session,content.doc);
    const added=await session.add(captured);check(added?.changed,'EPUB native add');
    const record=added.records.find((r:any)=>r.version===1);
    check((await session.resolve(record.anchor)).status==='resolved','EPUB initial resolution');
    await passed('EPUB publication native drag/copy, unchanged capture and real session-authorized add');
    for(const mode of ['continuous','paged']) {
      api().setMode(mode);await sleep(500);check((await session.resolve(record.anchor)).status==='resolved','EPUB '+mode+' reflow');
      const doc=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0')).doc;
      const text=doc.querySelector('#text-0').firstChild as Text;
      await physicalDrag(doc,text,text,'status.epub — Clio');await capture(session,doc);
    }
    api().setPreferences({...api().preferences,fontScale:150});await sleep(600);
    check((await session.resolve(record.anchor)).status==='resolved','EPUB typography');
    await api().navigate(2);await sleep(400);check((await session.resolve(record.anchor)).status==='resolved','EPUB unloaded-section canonical resolution');
    await api().navigate(0);await sleep(400);
    const live=api().view.renderer.getContents().find((c:any)=>c.index===0).doc;
    const textNode=live.querySelector('#text-0').firstChild as Text;
    await physicalDrag(live,textNode,textNode,'status.epub — Clio');
    await capture(session,live);
    api().setSearchQuery('Reliable reading');await sleep();await api().runSearch();
    await until(()=>api().matches.length>0,'EPUB search missing');await sleep(300);
    const searchDoc=api().view.renderer.getContents().find((c:any)=>c.doc.querySelector('#text-0')).doc;
    const searchNode=searchDoc.querySelector('#text-0').firstChild as Text;
    await physicalDrag(searchDoc,searchNode,searchNode,'status.epub — Clio');await capture(session,searchDoc);
    const cfi=api().view.lastLocation.cfi,focus=document.activeElement,selection=selectedDoc()?.getSelection()?.toString();
    check((await session.resolve(record.anchor)).status==='resolved','EPUB search coexistence');
    check(api().view.lastLocation.cfi===cfi&&document.activeElement===focus&&selectedDoc()?.getSelection()?.toString()===selection,'EPUB resolution changed navigation/focus/selection');
    const changed=structuredClone(record.anchor);changed.exact='changed';check((await session.resolve(changed)).status==='unavailable','EPUB changed anchor accepted');
    await passed('EPUB paged/continuous, typography, section replacement, search coexistence, invalid anchor');
    await request({kind:'queue',role:'main',command:{stage:'epub1',record,oldId:new URLSearchParams(location.search).get('epubSession')}});
  } else {
    const listed=await session.list(),previous=config.previousEpub;
    check(listed?.records.some((r:any)=>r.id===previous.record.id),'EPUB reopen persistence');
    check((await session.resolve(previous.record.anchor)).status==='resolved','EPUB reopen CFI resolution');
    let rejected=false;try {await invoke('epub_highlights',{sessionId:previous.oldId,action:'list',draft:null})}catch{rejected=true}check(rejected,'Retired EPUB session accepted');
    await passed('EPUB close/replacement/reopen native persistence and retired-session rejection');
    await request({kind:'queue',role:'main',command:{stage:'epub2'}});
  }
}
(async()=>{const config=await request({kind:'config',role});if(role==='main')await main(config);else await epub(config)})().catch(error=>request({kind:'result',error:String(error)+'\n'+error.stack}));
