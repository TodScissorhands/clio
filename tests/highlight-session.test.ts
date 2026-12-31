import { expect, test } from "bun:test";
import { createHighlightSession } from "../src/reader/highlightSession";
import type { CapturedHighlight } from "../src/reader/highlightSession";
const draft = (): CapturedHighlight => ({ excerpt: "selected", anchor: { model: "pdf-text-offset-v1", segments: [] } });
test("retirement rejects an outstanding capture and prevents later adapter calls", async () => {
 let release!: (value: any) => void, calls=0;
 const session=createHighlightSession({format:"pdf",current:()=>true,capture:async()=>{calls++;return new Promise(resolve=>{release=resolve})},resolve:async()=>({status:"resolved",value:[]})});
 const pending=session.capture();await Promise.resolve();await Promise.resolve();
 session.retire();release({status:"resolved",value:draft()});
 expect((await pending).status).toBe("unavailable");
 expect((await session.capture()).status).toBe("unavailable");expect(calls).toBe(1);
});
test("committed owner identity rather than mount state guards resolution", async () => {
 let owner={};const original=owner;
 let release!: (value:any)=>void;
 const session=createHighlightSession({format:"pdf",current:()=>owner===original,capture:async()=>({status:"resolved",value:draft()}),resolve:async()=>new Promise(resolve=>{release=resolve})});
 const captured=await session.capture();expect(captured.status).toBe("resolved");
 const pending=session.resolve(draft().anchor);await Promise.resolve();await Promise.resolve();
 owner={};release({status:"resolved",value:[]});expect((await pending).status).toBe("unavailable");
 expect(await session.add(draft())).toBeNull();
});
test("capture authorizes the lease without reading malformed storage", async () => {
 const previous=(globalThis as any).window;
 const actions:string[]=[];
 let allowed=true,calls=0;
 (globalThis as any).window={__TAURI_INTERNALS__:{invoke:async (_command:string,args:any)=>{
   actions.push(args.action);
   if(!allowed)throw Error("Closed PDF session");
   if(args.action==="list")throw Error("Malformed highlights");
   return args.action==="authorize"?{authorized:true}:{records:[],changed:true};
 }}};
 try {
   const session=createHighlightSession({format:"pdf",sessionId:"pdf:live",current:()=>true,capture:async()=>{calls++;return {status:"resolved",value:draft()}},resolve:async()=>({status:"resolved",value:[]})});
   const result=await session.capture();expect(result.status).toBe("resolved");expect(actions).toEqual(["authorize"]);
   if(result.status==="resolved") expect((await session.add(result.value))?.changed).toBe(true);
   allowed=false;expect((await session.capture()).status).toBe("unavailable");expect(calls).toBe(2);
 }finally{(globalThis as any).window=previous}
});
test("capture snapshots selection before deferred native authorization", async () => {
 const previous=(globalThis as any).window;
 let release!: (v:unknown)=>void;
 (globalThis as any).window={__TAURI_INTERNALS__:{invoke:()=>new Promise(resolve=>{release=resolve})}};
 let text="first selection";
 const session=createHighlightSession({format:"pdf",sessionId:"pdf:1",current:()=>true,capture:async()=>({status:"resolved",value:{...draft(),excerpt:text}}),resolve:async()=>({status:"resolved",value:[]})});
 try {
  const pending=session.capture();text="replacement selection";await Promise.resolve();release({authorized:true});
  const result=await pending;expect(result.status).toBe("resolved");if(result.status==="resolved")expect(result.value.excerpt).toBe("first selection");
  session.retire();expect(session.isCurrent()).toBe(false);
 }finally{(globalThis as any).window=previous}
});
test("remove, undo and locate check the owner before and after, and remove sends exact ids", async () => {
 const previous=(globalThis as any).window;
 const calls:any[]=[];let release:null|((v:unknown)=>void)=null,hold=false,ready=false;
 (globalThis as any).window={__TAURI_INTERNALS__:{invoke:async (command:string,args:any)=>{calls.push([command,args]);
   if(hold)return new Promise(resolve=>{release=resolve});return {records:[],changed:true};}}};
 const make=()=>createHighlightSession({format:"epub",sessionId:"7",current:()=>true,beforeTransaction:async()=>{ready=true},capture:async()=>({status:"resolved",value:draft()}),resolve:async()=>({status:"resolved",value:[]}),
   locate:async()=>({page:3,offset:.5,top:.6})});
 try {
  const session=make(),ids=["a","b"];
  const removing=session.remove(ids);ids.push("c");
  expect((await removing)?.changed).toBe(true);expect(ready).toBe(true);
  expect((await session.undo())?.changed).toBe(true);
  expect(calls).toEqual([["epub_highlights",{sessionId:"7",action:"delete",draft:null,ids:["a","b"]}],["epub_highlights",{sessionId:"7",action:"undo",draft:null}]]);
  calls.length=0;await session.recolor(["a"],"blue");
  expect(calls).toEqual([["epub_highlights",{sessionId:"7",action:"color",draft:{color:"blue"},ids:["a"]}]]);
  expect(await session.locate(draft().anchor)).toEqual({page:3,offset:.5,top:.6});
  hold=true;const late=session.remove(["a"]);await Promise.resolve();await Promise.resolve();await Promise.resolve();
  session.retire();release!({records:[],changed:true});expect(await late).toBeNull();
  hold=false;const count=calls.length;
  expect(await session.remove(["a"])).toBeNull();expect(await session.undo()).toBeNull();expect(await session.locate(draft().anchor)).toBeNull();
  expect(calls.length).toBe(count);
 }finally{(globalThis as any).window=previous}
});
