import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../src/App';
import type { ReaderFileSource } from '../../src/platform/tauriReaderFiles';
import type { ReadingPosition } from '../../src/platform/readingPosition';
import {indexFilter,indexClose} from './index-driver';
import '../../src/index.css';
declare global {interface Window {
 __zoomTrace:Record<string,unknown>[];__zoomState:{mode:string;factor?:number};__holdDone:boolean;__rapidDone:boolean;
}}
const w=window as typeof window & {webkit:{messageHandlers:{test:{postMessage:(value:string)=>void}}}};
window.__zoomTrace=[];window.__holdDone=false;
window.__positionCommits=0;window.__positionLoad=async()=>null;window.__positionSave=async()=>{};
const bridge=(value:object)=>w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep=(ms=80)=>new Promise(r=>setTimeout(r,ms));
function check(value:unknown,message:string):asserts value{if(!value)throw Error(message)}
async function until(f:()=>unknown,message:string){for(let i=0;i<200;i++){if(f())return;await sleep()}throw Error(message)}
const viewer=()=>document.querySelector<HTMLElement>('.document-viewport')!;
for(const type of ['keydown','keyup'])window.addEventListener(type,event=>{const e=event as KeyboardEvent;window.__zoomTrace.push({kind:type,time:performance.now(),key:e.key,code:e.code,repeat:e.repeat,trusted:e.isTrusted})},true);
async function key(key:string){document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));document.activeElement!.dispatchEvent(new KeyboardEvent('keyup',{key,bubbles:true}));await sleep()}
async function command(query:string){
 if(!document.querySelector('.command-palette')){viewer().focus();await key(':')}
 await indexFilter();const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query);input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');await indexClose();await sleep(200);
}
let previousFrame='';
function observeFrame(){
 const page=document.querySelector<HTMLElement>('.page');const canvas=page?.querySelector('canvas');
 const signature=JSON.stringify([page?.getBoundingClientRect().width,canvas?.width,canvas?.height]);
 if(signature!==previousFrame){window.__zoomTrace.push({kind:'frame-change',time:performance.now(),signature});previousFrame=signature;}
 requestAnimationFrame(observeFrame);
}
requestAnimationFrame(observeFrame);
const diagnostic=new URLSearchParams(location.search).get('user')==='1';
const evidence:Record<string,unknown>[]=[];
async function hold(key:string,ms:number,label:string,expectZoom=true,focusAfter?:number,overlayAfter?:number){
 const start=window.__zoomTrace.length;const before=window.__zoomState.factor??1;
 window.__holdDone=false;bridge({hold:key,ms,focusAfter,overlayAfter});await until(()=>window.__holdDone,'native hold not acknowledged');
 const code=key.includes('KP_Add')?'NumpadAdd':key.includes('KP_Subtract')?'NumpadSubtract':key.includes('minus')?'Minus':'Equal';
 await until(()=>window.__zoomTrace.slice(start).some(e=>e.kind==='keyup'&&e.trusted&&e.code===code),'current hold native keyup missing');
 const released=window.__zoomTrace.slice(start).filter(e=>e.kind==='keyup'&&e.trusted&&e.code===code).at(-1)!;
 await sleep(80);
 const settledFactor=window.__zoomState.factor??1;
 const width=document.querySelector('.page')!.getBoundingClientRect().width;
 await sleep(550);
 const trace=window.__zoomTrace.slice(start);const commands=trace.filter(e=>e.kind==='command');
 const repeated=trace.filter(e=>e.kind==='keydown'&&e.repeat&&e.trusted);
 // Event order remains exact even when WebKit rounds timestamps to one millisecond.
 const afterDeliveredRelease=trace.slice(trace.indexOf(released)+1);
 const afterRelease=afterDeliveredRelease.filter(e=>e.kind==='command');
 const commitsAfterRelease=afterDeliveredRelease.filter(e=>e.kind==='commit');
 const framesAfterRelease=afterDeliveredRelease.filter(e=>e.kind==='frame-change');
 evidence.push({label,before,settledFactor,after:window.__zoomState.factor??1,commands:commands.length,repeats:repeated.length,afterRelease:afterRelease.length,commitsAfterRelease,framesAfterRelease,width,afterWidth:document.querySelector('.page')!.getBoundingClientRect().width,trace});
 if(ms>700)check(repeated.length>0,'X server did not deliver trusted native autorepeat');
 check(!afterRelease.length,'zoom commands continued after key release');
 if(label!=='replacement-cancels-hold')check(!commitsAfterRelease.length,'keyboard zoom state committed after delivered keyup');
 const cutoff=trace.find(e=>e.kind==='focus-cutoff'||e.kind==='overlay-cutoff');if(cutoff)check(!commands.some(e=>Number(e.time)>Number(cutoff.time)),'focus transfer did not cancel held zoom');
 check((window.__zoomState.factor??1)===settledFactor,'zoom state continued after release');
 if(!diagnostic)check(Math.abs(document.querySelector('.page')!.getBoundingClientRect().width-width)<.1,'page geometry continued after release grace period');
 if(expectZoom)check(commands.length>0,'held zoom command missing');else check(!commands.length,'overlay allowed reader zoom');
}
async function run(){
 await until(()=>window.__positionApp,'app missing');const bytes=new Uint8Array(await(await fetch('/status.pdf')).arrayBuffer());
 if(diagnostic){
 await window.__positionApp.open({kind:'pdf',name:'local-reproduction.pdf',path:null,bytes});
 await until(()=>document.querySelector('.textLayer')?.textContent?.trim(),'user PDF paint missing');await sleep(300);
 await command('theme_dark');viewer().focus();await hold('plus',1500,'user-single-plus');await hold('minus',1500,'user-single-minus');
 await command('Two page spread');viewer().focus();await hold('plus',1500,'user-spread-plus');await hold('minus',1500,'user-spread-minus');
 await command('Toggle continuous scrolling');viewer().focus();await hold('plus',3000,'user-continuous-plus');await hold('minus',3000,'user-continuous-minus');
 bridge({passed:true,errors:[],evidence});return;
 }
 await window.__positionApp.open({kind:'pdf',name:'zoom.pdf',path:null,bytes:bytes.slice()});await until(()=>document.querySelector('.textLayer')?.textContent?.includes('Status PDF page 1'),'PDF paint missing');await sleep(250);
 viewer().focus();await hold('plus',80,'single-plus-tap');await hold('minus',80,'single-minus-tap');
 const rapidStart=window.__zoomTrace.length;const rapidFactor=window.__zoomState.factor??1;window.__rapidDone=false;bridge({rapid:['plus','minus','plus','minus']});await until(()=>window.__rapidDone&&window.__zoomTrace.slice(rapidStart).filter(e=>e.kind==='keyup'&&['Equal','Minus'].includes(String(e.code))).length===4,'rapid native taps missing');await sleep(80);
 check(window.__zoomTrace.slice(rapidStart).filter(e=>e.kind==='command').length===4,'rapid press/release lost or duplicated zoom steps');check(Math.abs((window.__zoomState.factor??1)-rapidFactor)<.000001,'alternating taps did not restore factor');
 evidence.push({label:'rapid-alternating-taps',commands:4});await hold('plus',1100,'single-plus-hold');await hold('minus',1100,'single-minus-hold');await hold('plus',800,'single-plus-second-cycle');
 await command('Two page spread');viewer().focus();await hold('plus',900,'spread-plus-hold');await hold('minus',900,'spread-minus-hold');
 await command('Toggle continuous scrolling');viewer().focus();await hold('plus',900,'continuous-plus-hold');await hold('minus',900,'continuous-minus-hold');
 viewer().focus();await hold('Control_L+plus',900,'ctrl-plus');await hold('Control_L+minus',900,'ctrl-minus');
 await hold('Shift_L+equal',900,'shift-equal-plus');await hold('Control_L+KP_Add',900,'ctrl-numpad-plus');await hold('Control_L+KP_Subtract',900,'ctrl-numpad-minus');
 await hold('plus',2500,'upper-limit');check(window.__zoomState.factor===3,'upper zoom limit');await hold('plus',900,'upper-limit-repeat');check(window.__zoomState.factor===3,'upper limit escaped');
 await hold('minus',3500,'lower-limit');check(window.__zoomState.factor===.5,'lower zoom limit');await hold('minus',900,'lower-limit-repeat');check(window.__zoomState.factor===.5,'lower limit escaped');
 await hold('plus',900,'focus-cancels-hold',true,300);
 viewer().focus();await hold('plus',1500,'overlay-cancels-hold',true,undefined,750);check(document.querySelector('.command-palette'),'overlay did not activate during hold');await indexClose();
 viewer().focus();await key(':');await indexFilter();document.querySelector<HTMLInputElement>('.command-filter')!.focus();await hold('minus',900,'filter-input-isolation',false);
 await indexClose();
 const large=new Uint8Array(await(await fetch('/progressive-1000.pdf')).arrayBuffer());
 await window.__positionApp.open({kind:'pdf',name:'1000.pdf',path:null,bytes:large});
 await until(()=>document.querySelector('.textLayer')?.textContent?.includes('Benchmark page 1'),'large PDF paint missing');
 await command('theme_dark');viewer().focus();await hold('plus',1100,'1000-page-dark-plus-hold');await hold('minus',1100,'1000-page-dark-minus-hold');
 viewer().focus();
 const replaceTimer=window.setTimeout(()=>{void window.__positionApp.open({kind:'pdf',name:'replacement.pdf',path:null,bytes:bytes.slice()});},300);
 await hold('plus',1100,'replacement-cancels-hold');window.clearTimeout(replaceTimer);
 await until(()=>document.title==='replacement.pdf — Clio','replacement did not commit');
 const replaced=window.__zoomTrace.filter(e=>e.kind==='pdf-document').at(-1);check(replaced,'replacement commit marker missing');
 const afterReplacement=window.__zoomTrace.filter(e=>e.kind==='command'&&Number(e.time)>Number(replaced.time));
 check(!afterReplacement.length,'retired held zoom restarted in replacement document');
 bridge({passed:true,errors:[],evidence});
}
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>);
run().catch(error=>bridge({passed:false,error:String(error),evidence,trace:window.__zoomTrace}));
