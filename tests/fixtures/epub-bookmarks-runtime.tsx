import { createRoot } from "react-dom/client";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { prepareFoliateSession } from "../../src/epub/foliateSession";
import "../../src/index.css";
const w=window as any;
const bridge=(v:object)=>w.webkit.messageHandlers.test.postMessage(JSON.stringify(v));
const sleep=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const check=(v:unknown,m:string)=>{if(!v)throw Error(m)};
const until=async(f:()=>unknown)=>{for(let i=0;i<200;i++){if(f())return;await sleep()}throw Error("Timed out")};
const key=async(key:string,extra={})=>{document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true,...extra}));await sleep()};
let records:any[]=[],undo:any[]=[],position:any=null,failDelete=false;
// Channels (the reader's lifecycle channel) need callback registration. The
// fake shell commits the session once the reader reports ready, as Rust does.
const callbacks=new Map<number,(value:unknown)=>void>();let nextCallback=1;
w.__TAURI_INTERNALS__={transformCallback:(callback:(value:unknown)=>void)=>{const id=nextCallback++;callbacks.set(id,callback);return id},unregisterCallback:(id:number)=>callbacks.delete(id),invoke:async(cmd:string,args:any)=>{
 if(cmd==="ready_epub_session"){const id=args.lifecycle?.id;if(typeof id==="number")queueMicrotask(()=>callbacks.get(id)?.({message:"committed",index:0}));return}
 // The reply carries the saved position and any snapshot the shell handed over.
 if(cmd==="load_epub_session_position")return {position,snapshot:null};
 if(cmd==="save_epub_session_position"){position={cfi:args.cfi,cfiModel:"foliate-html-v1"};return}
 if(cmd!=="epub_bookmarks")return;
 let changed=false;
 if(args.action==="add"&&!records.some(r=>r.cfi===args.cfi)){records.push({id:String(Date.now()),cfi:args.cfi,cfiModel:"foliate-html-v1",label:args.label});changed=true}
 if(args.action==="delete"&&failDelete)throw Error("Storage unavailable");
 if(args.action==="delete"){undo=records.filter(r=>args.ids.includes(r.id));records=records.filter(r=>!args.ids.includes(r.id));changed=!!undo.length}
 if(args.action==="undo"&&undo.length){records.push(...undo);undo=[];changed=true}
 return {records:structuredClone(records),changed,warning:null};
}};
// Palette v2: `:` opens the root with its filter focused; Enter runs the best match.
async function command(name:string){
 if(!document.querySelector('.command-palette')){document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key(':')}
 const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,name);input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');await sleep(150);
}
const options=()=>[...document.querySelectorAll<HTMLElement>('.command-list [role="option"]')];
(async()=>{
 const bytes=await(await fetch('/book.epub')).arrayBuffer();
 const prepared=await prepareFoliateSession(new File([bytes],'book.epub'));
 createRoot(document.getElementById('root')!).render(<FoliateReader prepared={prepared} sessionId="1"/>);
 await until(()=>document.querySelector('.status-commands'));
 document.querySelector<HTMLElement>('.foliate-publication')!.focus();w.__snapshotDone=false;bridge({nativeKey:'m'});await until(()=>w.__snapshotDone);await sleep(150);check(records.length===1,"mark missing");check(position===null,"mark wrote reading position");
 // The native runner temporarily resizes the view; test deduplication after its reflow settles.
 records=[];await sleep(250);await key('m');await sleep(150);
 document.querySelector<HTMLElement>('.foliate-publication')!.focus();await key('m');await sleep(150);check(records.length===1,"duplicate CFI");
 await command('continuous_layout');await key('Escape');await sleep(200);check(prepared.view.renderer.getAttribute('flow')==='scrolled','continuous layout');
 check(!document.querySelector('.command-palette'),'Escape did not close the palette after an in-place choice');
 await prepared.view.goTo(2);await sleep(150);document.querySelector<HTMLElement>('.foliate-publication')!.focus();await key('m');await sleep(150);check(records.length===2,"multiple marks");
 await command('marks');await until(()=>options().length===2);
 check(document.querySelector('.command-crumb')?.textContent==='marks ›','Marks did not open its list');
 check(document.querySelector('.command-keys')?.textContent==='↵ go · del remove · ^z undo','Marks list footer does not name its keys');
 failDelete=true;await key('Delete');await sleep();check(records.length===2 && options().length===2,'failed deletion lost bookmarks');failDelete=false;
 const focused=()=>document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.dataset.key;
 const first=focused();await key('Delete');await sleep();check(records.length===1 && !records.some(r=>r.id===first),'Delete did not remove the focused bookmark');
 await until(()=>options().length===1);
 await key('z',{ctrlKey:true});await sleep();check(records.length===2,'undo');
 check(document.querySelector('.command-palette')?.textContent?.includes('Bookmarks restored'),'EPUB undo feedback missing from the palette');
 await sleep(3150);
 check(!document.querySelector('.command-palette')?.textContent?.includes('Bookmarks restored'),'EPUB palette undo feedback did not expire');
 await key('Escape');check(!document.querySelector('.command-crumb') && document.querySelector('.command-palette'),'Escape did not go back from Marks');
 const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,"'");input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();
 await until(()=>options().length===2);
 w.__snapshotDone=false;bridge({snapshot:'epub-bookmarks.png'});await until(()=>w.__snapshotDone);
 await key('Enter');await until(()=>!document.querySelector('.command-palette'));
 check(prepared.view.lastLocation?.cfi,'bookmark navigation');
 const count=records.length;
 await command('epub_text_larger');await key('Escape');await sleep();check(!document.querySelector('.command-palette'),'palette stayed open');
 check(records.length===count,'appearance changed bookmarks');

 bridge({passed:true,cases:['creation-without-position-write','deduplication','multiple','guarded-delete','delete-focused','undo','prefix-list','navigation'],errors:[]});
})().catch(e=>bridge({passed:false,error:String(e)}));
