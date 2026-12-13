import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import type { ReadingPosition } from "../../src/platform/readingPosition";
import { indexFilter, indexClose } from "./index-driver";
import "../../src/index.css";
const w = window as unknown as { __positionApp: {open:(source:ReaderFileSource)=>Promise<void>}; __positionCommits:number;
 __positionLoad:(path:string)=>Promise<ReadingPosition|null>; __positionSave:(path:string,position:ReadingPosition)=>Promise<void>;
 __TAURI_INTERNALS__:unknown; webkit:{messageHandlers:{test:{postMessage:(value:string)=>void}}}; __snapshotDone:boolean };
type Mark = {id:string;locationModel:string;page:number;offset:number;label:string};
const store = new Map<string,Mark[]>(), sessions = new Map<string,string>(), undo = new Map<string,Mark[]>();
let next=0, failDelete=false, failRetire=false, holdRetire=false;
let rejectRetirement: ((error: Error) => void) | null = null;
w.__positionCommits=0; w.__positionLoad=async()=>null;w.__positionSave=async()=>{};
w.__TAURI_INTERNALS__={invoke:async(command:string,args:any)=>{
 if(command==='activate_pdf_bookmarks'){const id=String(++next);sessions.set(id,args.path);return id}
 if(command==='retire_pdf_bookmarks'){
  if(holdRetire){holdRetire=false;await new Promise<void>((_,reject)=>{rejectRetirement=reject})}
  if(failRetire)throw Error('Retirement unavailable');
  sessions.delete(args.sessionId);return
 }
 if(command!=='pdf_bookmarks')return;
 const path=sessions.get(args.sessionId);if(!path)throw Error('Retired PDF');
 let records=store.get(path)??[];let changed=false;
 if(args.action==='add'&&!records.some(r=>r.page===args.page&&r.offset===args.offset)){
 records=[...records,{id:String(++next),locationModel:'pdf-page-offset-v1',page:args.page,offset:args.offset,label:args.label}];changed=true;}
 if(args.action==='delete'){if(failDelete)throw Error('Storage unavailable');undo.set(args.sessionId,records.filter(r=>args.ids.includes(r.id)));records=records.filter(r=>!args.ids.includes(r.id));changed=true;}
 if(args.action==='undo'){records=[...records,...undo.get(args.sessionId)??[]];undo.delete(args.sessionId);changed=true}
 store.set(path,records);return {records:structuredClone(records),changed,warning:null};
}};
const bridge=(value:object)=>w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep=(ms=60)=>new Promise(r=>setTimeout(r,ms));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message)}
async function until(f:()=>unknown,message:string){for(let i=0;i<160;i++){if(f())return;await sleep()}throw Error(message)}
async function key(key:string,extra={}){document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));await sleep()}
const viewer=()=>document.querySelector<HTMLElement>('.document-viewport')!;
const records=()=>store.get('/canonical/A.pdf')??[];
async function command(query:string){
 if(!document.querySelector('.command-palette')){viewer().focus();await key(':')}
 await indexFilter();const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query);input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');await sleep(150);
}
async function marks(){
 if(document.querySelector('.command-palette'))await indexClose();viewer().focus();await key(':');
 const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'marks');input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');await sleep(150);
 check(document.querySelector('.command-crumb')?.textContent==='marks ›'&&listbox()?.getAttribute('aria-label')==='Bookmarks','marks chooser missing');
}
const listbox=()=>document.querySelector<HTMLElement>('.command-list[role=listbox]');
const options=()=>[...document.querySelectorAll<HTMLElement>('.command-list [role=option]')];
const focusedKey=()=>document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.dataset.key;
/** Moves palette focus to the bookmark with this record id. */
async function focusMark(id:string){for(let i=0;i<20&&focusedKey()!==id;i++)await key('ArrowDown');check(focusedKey()===id,'bookmark row unreachable')}
async function run(){
 const bytes=new Uint8Array(await(await fetch('/status.pdf')).arrayBuffer());
 await until(()=>w.__positionApp,'app missing');
 await w.__positionApp.open({kind:'pdf',name:'A.pdf',path:'/canonical/A.pdf',bytes:bytes.slice()});
 await until(()=>document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1')&&sessions.size,'PDF not ready');
 viewer().focus();w.__snapshotDone=false;bridge({nativeKey:'m'});await until(()=>w.__snapshotDone,'native m missing');await until(()=>records().length===1,'native mark not saved');
 await sleep(300);store.set('/canonical/A.pdf',[]);viewer().focus();await key('m');await key('m');check(records().length===1,'duplicate bookmark');
 await command('fit to page width');await indexClose();await sleep(200);
 const page=document.querySelector<HTMLElement>('.page[data-page-number="1"]')!;
 viewer().scrollTop += page.getBoundingClientRect().top-viewer().getBoundingClientRect().top+page.getBoundingClientRect().height*.2;
 await sleep(200);viewer().focus();await key('m');check(records().length===2,'distinct same-page offset missing');
 const saved=records()[1]!;check(saved.offset>.1&&saved.offset<.4,'normalized offset missing');
 const both=structuredClone(records());
 await marks();check(options().length===2,'two marks not listed');
 check(document.querySelector('.command-keys')?.textContent==='↵ go · del remove · ^z undo','Marks list footer does not name its keys');
 failDelete=true;await key('Delete');await sleep();check(records().length===2&&options().length===2,'failed delete changed the list');failDelete=false;
 const firstId=focusedKey()!;await key('Delete');await sleep();check(records().length===1&&!records().some(r=>r.id===firstId),'Delete did not remove the focused mark');
 await key('z',{ctrlKey:true});await sleep();check(records().length===2,'undo failed');
 check(document.querySelector('.command-palette')?.textContent?.includes('Bookmarks restored'),'PDF undo feedback missing from the palette');
 await sleep(3150);
 check(!document.querySelector('.command-palette')?.textContent?.includes('Bookmarks restored'),'PDF palette undo feedback did not expire');
 await key('Delete');await sleep();await key('Delete');await sleep();check(records().length===0,'PDF feedback deletion failed');
 await indexClose();
 check(document.querySelector('.status-feedback')?.textContent==='Bookmarks removed','PDF delete feedback missing from footer');
 await sleep(3150);
 check(!document.querySelector('.status-feedback')?.textContent?.includes('Bookmarks removed'),'PDF footer delete feedback did not expire');
 await marks();await key('z',{ctrlKey:true});await sleep();check(records().length===1,'PDF feedback scenario undo failed');
 // Put both marks back as they were for the navigation checks that follow.
 await indexClose();store.set('/canonical/A.pdf',structuredClone(both));
 // Typing in the palette never reaches the reader: `m` is a filter letter here.
 await marks();const input=document.querySelector<HTMLInputElement>('.command-filter')!;const before=records().length;await key('m');check(records().length===before,'typing marked location');
 await key('Tab');check(document.activeElement===input,'Tab left the palette filter');
 await focusMark(saved.id);await key('Enter');await until(()=>!document.querySelector('.command-palette'),'bookmark navigation failed');await sleep(200);
 const actual=(viewer().getBoundingClientRect().top-page.getBoundingClientRect().top)/page.getBoundingClientRect().height;
 check(Math.abs(actual-saved.offset)<.005,`bookmark offset mismatch: ${actual} != ${saved.offset}`);
 check(page.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'destination page missing text');
 // Restore the same stable record after zoom and an actual GTK resize.
 await command('Zoom in');await indexClose();await sleep(200);await marks();await focusMark(saved.id);await key('Enter');await until(()=>!document.querySelector('.command-palette'),'zoomed bookmark navigation failed');await sleep(200);
 let ratio=(viewer().getBoundingClientRect().top-page.getBoundingClientRect().top)/page.getBoundingClientRect().height;
 check(Math.abs(ratio-saved.offset)<.005,'zoom changed bookmark location');
 const oldWidth=viewer().clientWidth;bridge({resize:[900,700],scale:1});await until(()=>viewer().clientWidth!==oldWidth,'native resize missing');await sleep(250);
 await marks();await focusMark(saved.id);await key('Enter');await until(()=>!document.querySelector('.command-palette'),'resized bookmark navigation failed');await sleep(200);
 ratio=(viewer().getBoundingClientRect().top-page.getBoundingClientRect().top)/page.getBoundingClientRect().height;
 check(Math.abs(ratio-saved.offset)<.005,'resize changed bookmark location');
 // Exercise the same manager after real spread and continuous layout changes.
 await command('Two page spread');await indexClose();await sleep(200);viewer().focus();await key('m');
 check(records().some(r=>r.page===1),'spread bookmark capture missing');
 await command('Toggle continuous scrolling');await indexClose();await sleep(200);
 const third=document.querySelector<HTMLElement>('.page[data-page-number="3"]')!;
 viewer().scrollTop+=third.getBoundingClientRect().top-viewer().getBoundingClientRect().top;await sleep(200);viewer().focus();await key('m');
 check(records().some(r=>r.page===3),'continuous bookmark used stale footer or wrong geometry');
 const countBeforeReplacement=records().length;
 await w.__positionApp.open({kind:'pdf',name:'B.pdf',path:'/canonical/B.pdf',bytes:bytes.slice()});await until(()=>document.title==='B.pdf — Clio','replacement missing');await sleep(100);viewer().focus();await key('m');check(store.get('/canonical/B.pdf')?.length===1&&records().length===countBeforeReplacement,'replacement identity isolation');
 await w.__positionApp.open({kind:'pdf',name:'A.pdf',path:'/canonical/A.pdf',bytes:bytes.slice()});await until(()=>document.title==='A.pdf — Clio','reopening missing');await marks();check(document.querySelectorAll('[role=option]').length===countBeforeReplacement,'reopened records missing');
 await indexClose();
 const beforePathless=JSON.stringify([...store]);
 await w.__positionApp.open({kind:'pdf',name:'Browser.pdf',path:null,bytes:bytes.slice()});
 await until(()=>document.title==='Browser.pdf — Clio','pathless replacement missing');await sleep(100);
 viewer().focus();await key('m');
 check(sessions.size===0&&JSON.stringify([...store])===beforePathless,'pathless PDF reused native bookmark identity');
 // Retirement failures happen after the replacement is committed. They must
 // never destroy its PDF.js task or allow new writes to overtake stale sessions.
 await w.__positionApp.open({kind:'pdf',name:'C.pdf',path:'/canonical/C.pdf',bytes:bytes.slice()});
 await until(()=>document.title==='C.pdf — Clio'&&document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'C paint missing');await sleep(100);
 failRetire=true;
 await w.__positionApp.open({kind:'pdf',name:'D.pdf',path:'/canonical/D.pdf',bytes:bytes.slice()});
 await until(()=>document.title==='D.pdf — Clio'&&document.querySelector('.error-banner')?.textContent?.includes('retire previous bookmark'),'cleanup error missing');
 await until(()=>document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'retirement rejection destroyed committed D');
 viewer().focus();await key('PageDown',{ctrlKey:true});
 await until(()=>{const n=Number(document.querySelector('.status-page')?.textContent?.match(/Page (\d+)/)?.[1]);return n>1&&document.querySelector(`.page[data-page-number="${n}"] .textLayer`)?.textContent?.includes(`Status PDF page ${n}`)},'committed D cannot render another page');
 await key('PageUp',{ctrlKey:true});await until(()=>document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'D cannot return to page 1');
 viewer().focus();await key('m');check(!store.get('/canonical/D.pdf')?.length,'write overtook failed retirement');
 failRetire=false;await key('m');await until(()=>store.get('/canonical/D.pdf')?.length===1,'retirement retry did not unblock marks');
 holdRetire=true;
 await w.__positionApp.open({kind:'pdf',name:'C.pdf',path:'/canonical/C.pdf',bytes:bytes.slice()});
 await until(()=>document.title==='C.pdf — Clio'&&rejectRetirement,'deferred retirement missing');
 await w.__positionApp.open({kind:'pdf',name:'invalid.pdf',path:'/canonical/invalid.pdf',bytes:new Uint8Array([0,1,2])});
 await until(()=>document.querySelector('.error-banner')?.textContent?.includes('Could not open'),'invalid replacement did not fail');
 rejectRetirement!(Error('Deferred retirement rejected'));await sleep(200);
 check(document.title==='C.pdf — Clio'&&document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'stale rejection destroyed retained C');
 viewer().focus();await key('m');await until(()=>store.get('/canonical/C.pdf')?.length===1,'retained C unavailable after cleanup retry');
 failRetire=true;
 const oldApp=w.__positionApp;root.unmount();await sleep(100);
 root=createRoot(document.getElementById('root')!);root.render(<StrictMode><App/></StrictMode>);
 await until(()=>w.__positionApp!==oldApp,'new reader did not mount');
 await w.__positionApp.open({kind:'pdf',name:'E.pdf',path:'/canonical/E.pdf',bytes:bytes.slice()});
 await until(()=>document.title==='E.pdf — Clio'&&document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'E paint missing');await sleep(100);
 viewer().focus();await key('m');check(!store.get('/canonical/E.pdf')?.length,'reader remount forgot failed retirement');
 failRetire=false;await key('m');await until(()=>store.get('/canonical/E.pdf')?.length===1,'remount retirement retry failed');
 check((sessions.size as number)===1,'outgoing native session leaked after remount retry');
 bridge({passed:true,errors:[],cases:['native-m','duplicate','distinct-offset','selection','delete-undo','filter-focus','painted-navigation','zoom-resize','spread-continuous','replacement','reopen','retirement-rejection','retirement-retry','stale-retirement-rejection','remount-retirement-barrier']});
}
let root=createRoot(document.getElementById('root')!);root.render(<StrictMode><App/></StrictMode>);
run().catch(error=>bridge({passed:false,error:String(error)}));
