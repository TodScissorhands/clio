// A session reader (its own webview) takes its EPUB preferences from the Rust
// store with its opening and saves them through its session; it never touches
// localStorage, so 9B can give each book its own origin (roadmap item 10C).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { settledSessionPreferenceSaves } from "../../src/epub/sessionPreferences";
import "../../src/index.css";
const w=window as any;
const bridge=(v:object)=>w.webkit.messageHandlers.test.postMessage(JSON.stringify(v));
const sleep=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const check=(v:unknown,m:string)=>{if(!v)throw Error(m)};
const until=async(f:()=>unknown,m:string)=>{for(let i=0;i<200;i++){if(f())return;await sleep()}throw Error(`Timed out: ${m}`)};
const key=async(key:string)=>{document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true}));await sleep()};
let storageTouches=0;
Object.defineProperty(window,"localStorage",{configurable:true,get(){storageTouches++;throw new Error("A session reader must not use localStorage")}});
// The desktop prefers light; the store says dark (Light/dark, chrome.appearance).
const lightDesktop={matches:false,media:"(prefers-color-scheme: dark)",addEventListener(){},removeEventListener(){},addListener(){},removeListener(){},onchange:null,dispatchEvent:()=>false};
const nativeMatchMedia=window.matchMedia.bind(window);
window.matchMedia=(query:string)=>query.includes("prefers-color-scheme")?lightDesktop as unknown as MediaQueryList:nativeMatchMedia(query);
let chrome:any={size:13,appearance:"dark"};const chromeSaves:any[]=[];
const stored={version:1,theme:"sepia",fontFamily:"serif",fontScale:140,lineHeight:null,alignment:"publisher",margins:"publisher",columnWidth:"publisher"};
const saves:any[]=[];const order:string[]=[];
const callbacks=new Map<number,(value:unknown)=>void>();let nextCallback=1;
w.__TAURI_INTERNALS__={transformCallback:(callback:(value:unknown)=>void)=>{const id=nextCallback++;callbacks.set(id,callback);return id},unregisterCallback:(id:number)=>callbacks.delete(id),invoke:async(cmd:string,args:any)=>{
 order.push(cmd);
 if(cmd==="ready_epub_session"){const id=args.lifecycle?.id;if(typeof id==="number")queueMicrotask(()=>callbacks.get(id)?.({message:"committed",index:0}));return}
 if(cmd==="load_epub_session_position")return {position:null,snapshot:null,preferences:{...stored,unknown:true},chrome:{...chrome}};
 if(cmd==="save_epub_session_preferences"){check(args.sessionId==="4","preferences saved through another session");saves.push(args.preferences);return {revision:saves.length,value:args.preferences}}
 // Rust merges a chrome save into the stored section.
 if(cmd==="save_epub_session_chrome"){check(args.sessionId==="4","chrome saved through another session");const {sessionId:_,...patch}=args;chromeSaves.push(patch);chrome={...chrome,...patch};return {revision:9,value:{...chrome}}}
 if(cmd==="load_epub_session_chrome")return {...chrome};
 if(cmd==="epub_bookmarks"||cmd==="epub_highlights")return {records:[],changed:false,warning:null};
}};
// The publication comes over the reader's own origin, not IPC (item 9B).
const nativeFetch=window.fetch.bind(window);
w.fetch=(input:RequestInfo|URL,init?:RequestInit)=>{if(String(input)==="/publication")order.push("publication");return nativeFetch(input,init)};
async function command(name:string){
 if(!document.querySelector('.command-palette')){document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key(':')}
 await key(':');const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,name);input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');await sleep(150);
}
const sepiaSurface=()=>[...document.querySelectorAll<HTMLElement>('*')].some(e=>e.style.background.includes('227, 205, 166'));
(async()=>{
 createRoot(document.getElementById('root')!).render(<StrictMode><FoliateReader sessionId="4"/></StrictMode>);
 await until(()=>document.querySelector('.status-commands'),"reader ready");
 check(order.includes("publication")&&order.indexOf("load_epub_session_position")<order.indexOf("publication"),`preferences must arrive before preparation: ${order}`);
 await until(sepiaSurface,"stored sepia theme applied");
 await sleep(300);await settledSessionPreferenceSaves();
 check(saves.length===0,`opening saved preferences back: ${JSON.stringify(saves)}`);
 await command('epub text larger');await key('Escape');await key('Escape');
 await until(()=>saves.length>0,"preference save");await settledSessionPreferenceSaves();
 const last=saves.at(-1);
 check(last.fontScale===150&&last.theme==="sepia"&&last.fontFamily==="serif",`saved ${JSON.stringify(last)}`);
 check(!("unknown" in last),"unvalidated fields sent back");
 // The Theme list: arrows show, Escape puts back, Enter keeps; only Enter saves, once, and the place stays.
 {
  const surface=()=>[...document.querySelectorAll<HTMLElement>('*')].map(e=>e.style.background).find(colour=>colour.startsWith("rgb"))!;
  const place=()=>document.querySelector('.epub-status')!.textContent;
  const marked=()=>document.querySelector('.command-row:has(.command-current) .command-label')?.textContent;
  const focused=()=>document.querySelector('.command-row[data-focused="true"] .command-label')?.textContent;
  const open=async()=>{document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key(':');
   const input=document.querySelector<HTMLInputElement>('.command-filter')!;
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,"theme");input.dispatchEvent(new Event('input',{bubbles:true}));await sleep();await key('Enter');
   await until(()=>document.querySelector('.command-keys')?.textContent==="↵ keep · esc put back","the Theme list's keys")};
  const before=surface(),at=place(),count=saves.length;
  await open();
  check(focused()===marked()&&!!marked(),`opened on ${focused()}, current ${marked()}`);
  const mark=marked(),seen=new Set<string>();
  for(const arrow of ['ArrowUp','ArrowDown','ArrowDown','ArrowDown']){await key(arrow);seen.add(surface())}
  check(seen.size>=3&&marked()===mark,`arrows showed ${[...seen]}, * on ${marked()}`);
  await settledSessionPreferenceSaves();
  check(saves.length===count,`arrows saved ${JSON.stringify(saves.slice(count))}`);
  await key('Escape');
  check(surface()===before,`Escape left ${surface()}, not ${before}`);
  await key('Escape');await key('Escape');await sleep(300);
  check(saves.length===count&&place()===at,`after Escape: ${saves.length-count} saves, ${place()} not ${at}`);
  // Over r's Original: the preview wins, Escape brings Original back.
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key('r');await until(()=>surface()!==before,"r");
  const original=surface();
  await open();await key("ArrowDown");await key("ArrowDown");check(surface()!==original,"no preview over Original");
  await key('Escape');check(surface()===original,`Escape left ${surface()}, not Original`);
  await key('Escape');await key('Escape');
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key('r');await until(()=>surface()===before,"r back");
  // Typing puts it back; the next arrow shows again; Enter keeps, the list stays, * moves.
  await open();await key('ArrowUp');check(surface()!==before,"no preview");
  const kept=surface();
  await key('Enter');await settledSessionPreferenceSaves();
  check(saves.length===count+1&&surface()===kept&&!!document.querySelector('.command-palette')&&marked()===focused()&&marked()!==mark,`Enter: ${saves.length-count} saves, * on ${marked()}`);
  await key('ArrowDown');await key('ArrowDown');await key('Escape');
  check(surface()===kept,"Escape after a keep did not go back to the kept theme");
  await key('Escape');await key('Escape');await settledSessionPreferenceSaves();check(saves.length===count+1,"more than one save");
 }
 // Light/dark: the stored dark wins over the light desktop; i stores light and keeps the size.
 const night=()=>document.querySelector<HTMLElement>('[data-night-mode]')?.dataset.nightMode;
 check(night()==="true",`stored dark did not open dark: ${night()}`);
 check(chromeSaves.length===0,`opening saved the chrome section back: ${JSON.stringify(chromeSaves)}`);
 document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();await key('i');
 await until(()=>night()==="false","i shows light");
 await until(()=>chromeSaves.length>0,"appearance save");
 check(JSON.stringify(chromeSaves)==='[{"appearance":"light"}]',`saved ${JSON.stringify(chromeSaves)}`);
 check(chrome.size===13&&chrome.appearance==="light",`stored chrome ${JSON.stringify(chrome)}`);
 check(getComputedStyle(document.documentElement).getPropertyValue('--clio-chrome-size').trim()==="13px","the stored chrome size was not kept");
 check(storageTouches===0,`session reader touched localStorage ${storageTouches} times`);
 bridge({passed:true,cases:['opening-preferences-before-preparation','stored-theme-applied','no-save-on-open','save-through-session','theme-preview-saves-once','stored-dark-over-light-desktop','i-saves-light-keeps-size','no-localStorage'],errors:[]});
})().catch(e=>bridge({passed:false,error:String(e),storageTouches,order:order.slice(0,30)}));
