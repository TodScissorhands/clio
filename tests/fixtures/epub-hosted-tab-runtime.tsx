// A reader hosted in the main window among the shell's tabs (EPUB tabs): it
// has keyboard focus, so it forwards the tab keys, b and @, Alt and the
// Ctrl+Tab release to the shell through its own session, never acting on them
// itself; its footer names the book like a tab and whispers on "whisper".
// Then the same book in the browser path, with no native reader, forwards nothing.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { hexToOklch } from "../../src/ambient/core/themes";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { prepareFoliateSession } from "../../src/epub/foliateSession";
import type { FoliateSession } from "../../src/epub/foliateSession";
import { ReaderFooter } from "../../src/reader/ReaderFooter";
import { useChromeVariables } from "../../src/workspace/bookTint";
import { foliateView } from "./foliate-test-reader";
import "../../src/index.css";
const w=window as any;
const bridge=(v:object)=>w.webkit.messageHandlers.test.postMessage(JSON.stringify(v));
const sleep=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const check=(v:unknown,m:string)=>{if(!v)throw Error(m)};
const until=async(f:()=>unknown,m:string)=>{for(let i=0;i<200;i++){if(f())return;await sleep()}throw Error(`Timed out: ${m}`)};
const fire=async(type:"keydown"|"keyup",init:KeyboardEventInit)=>{(document.activeElement??document.body).dispatchEvent(new KeyboardEvent(type,{bubbles:true,cancelable:true,...init}));await sleep(40)};
const press=async(init:KeyboardEventInit)=>{await fire("keydown",init);await fire("keyup",init)};
const NAME="A Rather Long Book Title For The Footer.epub";
let closed=0,answers=true;
const forwarded:any[]=[];const opened:string[]=[];
let lifecycle:((message:string)=>void)|null=null;
const callbacks=new Map<number,(value:unknown)=>void>();let nextCallback=1;
w.__TAURI_INTERNALS__={transformCallback:(callback:(value:unknown)=>void)=>{const id=nextCallback++;callbacks.set(id,callback);return id},unregisterCallback:(id:number)=>callbacks.delete(id),invoke:async(cmd:string,args:any)=>{
 if(cmd==="ready_epub_session"){const id=args.lifecycle?.id;let index=0;lifecycle=message=>callbacks.get(id)?.({message,index:index++});queueMicrotask(()=>lifecycle!("committed"));return}
 if(cmd==="load_epub_session_position")return {position:null,snapshot:null,preferences:null,chrome:null,name:NAME};
 if(cmd==="forward_epub_tab_event"){check(args.sessionId==="5","forwarded for another session");forwarded.push(args.event);
  // The shell answers a key that may change tabs: here none does.
  if(answers&&["number","ctrl_up","reopen_closed_tab","close","switcher"].includes(args.event.kind))queueMicrotask(()=>lifecycle?.("keys:[]"));return}
 if(cmd==="close_epub_session"){closed++;return}
 if(cmd==="request_epub_open"){opened.push(args.sessionId);return}
 if(cmd==="epub_bookmarks"||cmd==="epub_highlights")return {records:[],changed:false,warning:null};
 return null;
}};
const kinds=()=>forwarded.map(event=>event.kind);
const area=()=>document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!;
const title=()=>document.querySelector('.epub-status__title')?.textContent??null;
let root:Root|null=null;
async function mount(prepared?:FoliateSession){
 root?.unmount();lifecycle=null;forwarded.length=0;
 root=createRoot(document.getElementById('root')!);
 root.render(<StrictMode>{prepared?<FoliateReader prepared={prepared}/>:<FoliateReader sessionId="5"/>}</StrictMode>);
 await until(()=>document.querySelector('.status-commands')&&(prepared||lifecycle),"reader ready");
 await sleep(300);area().focus();
}
(async()=>{
 await mount();
 // The footer names the book like a tab, by its own title (its metadata), not its file name.
 await until(()=>title()==="Acquisition A","the book's title on the left");
 // Opened for the first time, with no saved place: nothing to say, so no message, not even an empty one, takes the title's place.
 check(!document.querySelector('.epub-status [class*="message"]')&&!document.querySelector<HTMLElement>('.epub-status')!.dataset.message,`a message on a first open: ${document.querySelector('.epub-status')?.outerHTML}`);
 // Its location goes to the shell, whose footer lies over this one: drawn all the same, so it is there the moment the shell's goes.
 await until(()=>forwarded.some(event=>event.kind==="location"),"the location was not sent");
 const sent=forwarded.filter(event=>event.kind==="location").at(-1);
 check(sent.progress===0&&sent.own_footer===false&&sent.input===false&&Object.keys(sent).length===4,`location ${JSON.stringify(sent)}`);
 const ownFooter=()=>document.querySelector<HTMLElement>('.epub-status')!;
 const drawn=()=>getComputedStyle(ownFooter()).visibility==="visible"&&ownFooter().textContent==="Acquisition A0 %Commands :";
 await until(drawn,`the reader's own footer is not the shell's: ${ownFooter().textContent}`);
 // Search: the reader's own footer shows, and the shell is told.
 forwarded.length=0;
 window.dispatchEvent(new KeyboardEvent("keydown",{key:"/",code:"Slash",bubbles:true,cancelable:true}));
 await until(()=>forwarded.some(event=>event.kind==="location"&&event.own_footer===true&&event.input===true)&&document.querySelector(".status-input"),"search did not show the reader's own footer");
 document.querySelector<HTMLElement>('.status-input')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true,cancelable:true}));
 await until(()=>forwarded.at(-1)?.kind==="location"&&forwarded.at(-1).own_footer===false&&forwarded.at(-1).input===false&&drawn(),"closing search did not give the footer back to the shell");
 area().focus();await sleep();
 // A search count: this footer from the first moment to the last, never the shell's in between, and the shell's again after.
 await press({key:"/",code:"Slash"});
 const box=document.querySelector<HTMLInputElement>('.status-input')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(box,"book");box.dispatchEvent(new Event("input",{bubbles:true}));await sleep();
 box.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true,cancelable:true}));
 await until(()=>/^\d+ \/ \d+ matches$/.test(document.querySelector('.search-status')?.textContent??""),"no matches for book");
 forwarded.length=0;
 box.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true,cancelable:true}));
 await until(()=>/ for “book” · n next$/.test(document.querySelector('.search-status')?.textContent??""),"closing search does not show the count");
 await until(drawn,"the count stayed");await sleep();
 const footers=forwarded.filter(event=>event.kind==="location").map(event=>`${event.own_footer} ${event.input}`).join();
 check(footers==="true false,false false",`the footer went back and forth: ${footers}`);
 area().focus();await sleep();
 forwarded.length=0;
 // Ctrl+Tab: forwarded, held Tab steps again, Ctrl's release is forwarded once.
 await fire("keydown",{key:"Control",code:"ControlLeft",ctrlKey:true});
 await fire("keydown",{key:"Tab",code:"Tab",ctrlKey:true});
 await fire("keydown",{key:"Tab",code:"Tab",ctrlKey:true,repeat:true});
 await fire("keyup",{key:"Tab",code:"Tab",ctrlKey:true});
 await fire("keyup",{key:"Control",code:"ControlLeft"});
 check(JSON.stringify(forwarded)==='[{"kind":"relative","direction":1},{"kind":"relative","direction":1},{"kind":"ctrl_up"}]',`Ctrl+Tab forwarded ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 // Ctrl+Shift+Tab then Escape cancels; the Escape does not reach the reader.
 await fire("keydown",{key:"Control",code:"ControlLeft",ctrlKey:true});
 await fire("keydown",{key:"Tab",code:"Tab",ctrlKey:true,shiftKey:true});
 await fire("keydown",{key:"Escape",code:"Escape",ctrlKey:true});
 await fire("keyup",{key:"Control",code:"ControlLeft"});
 check(JSON.stringify(forwarded)==='[{"kind":"relative","direction":-1},{"kind":"cancel"}]',`Escape forwarded ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 // The other tab keys, once per press (a repeat is dropped).
 await press({key:"3",code:"Digit3",ctrlKey:true});
 await press({key:"9",code:"Digit9",altKey:true});
 await fire("keydown",{key:"t",code:"KeyT",ctrlKey:true});
 await fire("keydown",{key:"t",code:"KeyT",ctrlKey:true,repeat:true});
 await fire("keyup",{key:"t",code:"KeyT",ctrlKey:true});
 await press({key:"T",code:"KeyT",ctrlKey:true,shiftKey:true});
 await press({key:"PageDown",code:"PageDown",ctrlKey:true,shiftKey:true});
 check(JSON.stringify(forwarded.filter(e=>e.kind!=="alt_down"&&e.kind!=="alt_up"))==='[{"kind":"number","digit":3},{"kind":"number","digit":9},{"kind":"new_tab"},{"kind":"reopen_closed_tab"},{"kind":"move","direction":1}]',
  `tab keys forwarded ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 // Alt alone: down and up are forwarded at once (the shell shows the list).
 await fire("keydown",{key:"Alt",code:"AltLeft",altKey:true});
 await fire("keyup",{key:"Alt",code:"AltLeft"});
 check(JSON.stringify(kinds())==='["alt_down","alt_up"]',`Alt forwarded ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 // Alt held five times in a row, each released in the shell (the keyboard moved
 // there): WebKit still thinks Alt is down here, so each next press says repeat.
 // Each one still shows the list; a key really held still repeats.
 for(let hold=0;hold<5;hold++){
  await fire("keydown",{key:"Alt",code:"AltLeft",altKey:true,repeat:hold>0});
  await fire("keydown",{key:"Alt",code:"AltLeft",altKey:true,repeat:true});
  window.dispatchEvent(new FocusEvent("blur"));await sleep(40);
  window.dispatchEvent(new FocusEvent("focus"));await sleep(40);
 }
 check(JSON.stringify(kinds())==='["alt_down","alt_down","alt_down","alt_down","alt_down"]',`Alt held five times ${JSON.stringify(forwarded)}`);
 await fire("keyup",{key:"Alt",code:"AltLeft"});
 forwarded.length=0;
 // b and @ are the shell's switcher; the reader's palette does not say "No tabs".
 await press({key:"b",code:"KeyB"});
 check(kinds().includes("switcher")&&!document.querySelector('.command-palette'),`b: ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 await press({key:":",code:"Semicolon",shiftKey:true});
 await until(()=>document.querySelector('.command-filter'),"palette opened");
 const input=document.querySelector<HTMLInputElement>('.command-filter')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,"@");input.dispatchEvent(new Event('input',{bubbles:true}));
 await until(()=>kinds().includes("switcher")&&!document.querySelector('.command-palette'),`@ did not reach the shell: ${JSON.stringify(forwarded)}`);
 check(!document.body.textContent?.includes("No tabs in this window"),"the hosted reader said it has no tabs");
 area().focus();
 // Ctrl+W asks the shell to close the tab; the reader closes nothing itself (the shell retires it).
 forwarded.length=0;
 await press({key:"w",code:"KeyW",ctrlKey:true});
 check(JSON.stringify(kinds().filter(kind=>kind!=="read"))==='["close"]'&&closed===0,`Ctrl+W: ${JSON.stringify(forwarded)}, closed ${closed}`);
 // Ctrl+O is the reader's own (request_epub_open): never forwarded.
 forwarded.length=0;
 await press({key:"o",code:"KeyO",ctrlKey:true});
 await until(()=>opened.length===1,"Ctrl+O did not ask the shell to open");
 check(!kinds().some(kind=>kind!=="read"),`Ctrl+O was forwarded as a tab key ${JSON.stringify(forwarded)}`);
 // o is Ctrl+O; O asks the shell for a new tab, as Ctrl+T does. Once a press.
 await fire("keydown",{key:"o",code:"KeyO"});
 await until(()=>opened.length===2,"o did not ask the shell to open");
 await press({key:"o",code:"KeyO",repeat:true});
 check(!kinds().some(kind=>kind!=="read"),`o was forwarded as a tab key ${JSON.stringify(forwarded)}`);
 await fire("keydown",{key:"O",code:"KeyO",shiftKey:true});
 await press({key:"O",code:"KeyO",shiftKey:true,repeat:true});
 check(JSON.stringify(kinds().filter(kind=>kind!=="read"))==='["new_tab"]'&&opened.length===2,`O: ${JSON.stringify(forwarded)}, opened ${opened.length}`);
 // About to be swapped in ("shown:<token>"): ready, with its token, two frames later.
 // Reading: one read per showing, reset when it is shown again.
 forwarded.length=0;
 lifecycle!("shown:7");await sleep();
 // Its title, colour and location again (the shell may not have known this reader yet), then ready. A white cover has no colour.
 check(JSON.stringify(kinds())==='["title","tint","location","ready"]'&&forwarded[0].title==="Acquisition A"&&forwarded[1].hue===null&&forwarded[3].shown===7,`ready ${JSON.stringify(forwarded)}`);
 // Once shown, it reads its cover (Foliate takes this book's only image, a white 1 × 1 PNG):
 // drawn on white, sent as base64 RGBA of exactly its size.
 await until(()=>kinds().includes("no_cover")||kinds().includes("cover"),"no cover answer after it was shown");
 const cover=forwarded.find(event=>event.kind==="cover");
 check(cover&&cover.width===1&&cover.height===1&&atob(cover.pixels).length===4&&Object.keys(cover).length===4,`cover ${JSON.stringify(forwarded)}`);
 forwarded.length=0;
 area().dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));area().dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));await sleep();
 check(JSON.stringify(kinds())==='["read"]',`reads ${JSON.stringify(forwarded)}`);
 // The footer hover is forwarded.
 forwarded.length=0;
 const footer=document.querySelector<HTMLElement>('.epub-status')!;
 footer.dispatchEvent(new PointerEvent("pointerover",{bubbles:true}));footer.dispatchEvent(new PointerEvent("pointerout",{bubbles:true}));await sleep();
 check(JSON.stringify(forwarded)==='[{"kind":"footer_hover","inside":true},{"kind":"footer_hover","inside":false}]',`hover ${JSON.stringify(forwarded)}`);
 // Not with the palette open: the shell's list would take the keyboard from it.
 area().focus();
 await press({key:":",code:"Semicolon",shiftKey:true});
 await until(()=>document.querySelector('.command-filter'),"palette opened for the hover");
 forwarded.length=0;
 footer.dispatchEvent(new PointerEvent("pointerover",{bubbles:true}));await sleep();
 check(!forwarded.some(event=>event.kind==="footer_hover"&&event.inside),`hover under the palette ${JSON.stringify(forwarded)}`);
 await press({key:"Escape",code:"Escape"});
 await until(()=>!document.querySelector('.command-palette'),"palette closed after the hover");
 footer.dispatchEvent(new PointerEvent("pointerout",{bubbles:true}));area().focus();
 // A switch made with no list showing: the full title whispers, then the short one comes back.
 lifecycle!("whisper");
 await until(()=>title()==="Acquisition A","full title whispered");
 await until(()=>title()==="Acquisition A","short title back after the whisper");
 // A book with a blue cover: its hue goes to the shell, and the two footers have the same colours.
 {
  const nativeFetch=window.fetch.bind(window);
  w.fetch=(input:RequestInfo|URL,init?:RequestInit)=>nativeFetch(String(input)==="/publication"?"/tinted":input,init);
  await mount();lifecycle!("shown:8");
  await until(()=>kinds().includes("ready"),"the tinted book is not ready");
  const tints=forwarded.filter(event=>event.kind==="tint");
  const hue=tints[0]?.hue,blue=(hexToOklch("#2846be")[2]*180/Math.PI+360)%360;
  check(tints.length>0&&tints.every(event=>event.hue===hue)&&Math.abs(hue-blue)<=1,`tint ${JSON.stringify(tints)}, not ${blue}`);
  check(kinds().indexOf("tint")<kinds().indexOf("ready"),`its colour came after it was ready ${kinds()}`);
  const other=document.body.appendChild(document.createElement("div"));
  const Shell=()=><main className="clio-app" style={useChromeVariables({id:1,drawn:true},new Map([[1,hue]]))}><ReaderFooter label="Shell" className="shell-footer" title={{ text: "Tinted" }} place="0 %"/></main>;
  const shell=createRoot(other);shell.render(<Shell/>);
  await until(()=>document.querySelector('.shell-footer'),"the shell's footer");
  const colours=(selector:string)=>{const footer=document.querySelector<HTMLElement>(selector)!;return [getComputedStyle(footer).backgroundColor,...["","[class*=title]",".status-commands"].map(part=>getComputedStyle(part?footer.querySelector(part)??footer:footer).color)].join(" | ")};
  check(colours('.shell-footer')===colours('.epub-status')&&!colours('.epub-status').startsWith("rgb(0, 0, 0)"),`footers differ: ${colours('.shell-footer')} / ${colours('.epub-status')}`);
  shell.unmount();other.remove();w.fetch=nativeFetch;
 }
 // A lone modifier counts as used, in the page and in the book: WebKitGTK lets the key after an unused one go unseen when the keyboard has moved.
 for(const target of [document.body,foliateView()!.renderer.getContents()[0]!.doc.body])for(const key of ["Control","Shift","Alt","Meta"]){
  const view=target.ownerDocument.defaultView as any;
  const event=new view.KeyboardEvent("keydown",{key,bubbles:true,cancelable:true});
  target.dispatchEvent(event);target.dispatchEvent(new view.KeyboardEvent("keyup",{key,bubbles:true}));
  check(event.defaultPrevented,`${key} alone was not claimed`);
 }
 // Keys pressed after a tab key are the shell's to give, until it answers; typed ones too, each once.
 {
  await mount();answers=false;
  const typed=()=>document.querySelector<HTMLInputElement>('.status-input')?.value;
  const passedOn=()=>forwarded.filter(event=>event.kind==="key").map(event=>event.key).join("");
  await press({key:"3",code:"Digit3",ctrlKey:true});
  for(const key of ["/","b","o"])await press({key,code:key==="/"?"Slash":`Key${key.toUpperCase()}`});
  check(passedOn()==="/bo"&&typed()===undefined&&!kinds().includes("switcher"),`after a tab key ${JSON.stringify(forwarded)}`);
  // Shown again, and pressed before the shell's keys came: those first, then its own.
  lifecycle!("shown:9");await sleep();
  await press({key:"k",code:"KeyK"});
  check(passedOn()==="/bo"&&typed()===undefined,`a key was not held ${JSON.stringify(forwarded)}`);
  const sent=(key:string)=>({key,code:"",shiftKey:false,ctrlKey:false,altKey:false,metaKey:false});
  lifecycle!(`keys:${JSON.stringify(["/","b","o","o"].map(sent))}`);
  await until(()=>typed()==="book",`typed ${typed()}`);await sleep(600);
  check(typed()==="book"&&passedOn()==="/bo",`played twice: ${typed()}`);
  await press({key:"Escape",code:"Escape"});await sleep();
  check(typed()===undefined,"the keys did not stay the book's");
  // Ctrl released here, pressed elsewhere: it may end a Ctrl+Tab from the page before.
  forwarded.length=0;
  await fire("keyup",{key:"Control",code:"ControlLeft"});
  check(kinds().join()==="ctrl_up",`a strange Ctrl release ${JSON.stringify(forwarded)}`);
  lifecycle!("keys:[]");answers=true;
 }
 // The browser path (no native reader): nothing is forwarded, and b says there are no tabs.
 await mount(await prepareFoliateSession(new File([await (await fetch("/publication")).arrayBuffer()],NAME),new AbortController().signal));
 await until(()=>title()==="Acquisition A","the browser path's footer does not name its book");
 await press({key:"Tab",code:"Tab",ctrlKey:true});
 await press({key:"Alt",code:"AltLeft",altKey:true});
 await press({key:"b",code:"KeyB"});
 await until(()=>document.body.textContent?.includes("No tabs in this window"),"b in the browser path lost its message");
 check(forwarded.length===0,`the browser path forwarded ${JSON.stringify(forwarded)}`);
 bridge({passed:true,cases:['short-title','ctrl-tab-hold-release','escape-cancels','tab-keys-once','alt-at-once','alt-held-five-times','location-to-shell','own-footer-for-search','ready-with-token','b-and-at-to-shell','ctrl-o-own','read-once-per-showing','keys-handed-over','footer-hover','whisper','tint-and-same-footer','browser-path-forwards-nothing'],errors:[]});
})().catch(e=>bridge({passed:false,error:String(e),forwarded:forwarded.slice(0,30)}));
