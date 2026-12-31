/** Explicit feature gate: real Tauri IPC and XTEST input on an explicitly chosen display. */
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { mkdtemp, readFile, writeFile, cp, mkdir, readdir, rename, unlink, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (!process.env.CLIO_NATIVE_DISPLAY || process.env.DISPLAY !== process.env.CLIO_NATIVE_DISPLAY)
  throw Error("Set DISPLAY and CLIO_NATIVE_DISPLAY explicitly; no host-display fallback");
const directory = await mkdtemp(join(tmpdir(), "clio-h1a1-native-"));
const results: unknown[] = [];
const requests: Record<string, any[]> = { main: [], epub: [] };
let child: ReturnType<typeof Bun.spawn> | undefined;
let completed = false;
let failure: string | undefined;
const cases: string[] = [];
let epubRuns = 0; let previousEpub: any = null;
const run = async (args: string[], trim = true) => {
  const proc = Bun.spawn(args, { env: { ...process.env, GDK_BACKEND: "x11", WAYLAND_DISPLAY: "" }, stdout: "pipe", stderr: "pipe" });
  const timer=setTimeout(()=>proc.kill(9),args[0]==="cargo"?180_000:15_000);
  let out:string,err:string,code:number;
  try {[out,err,code]=await Promise.all([new Response(proc.stdout).text(),new Response(proc.stderr).text(),proc.exited])}finally{clearTimeout(timer)}
  if (code) throw Error(`${args[0]}: ${err}`);
  return trim ? out.trim() : out;
};
const plugin = {
  name: "h1a1-owned-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    const sourceId = id.split("?")[0]!;
    if (sourceId.endsWith("/src/reader/highlightSession.ts")) {
      if (source.split('return transact({ action: "add"').length !== 2) throw Error("Highlight save observation seam changed");
      source=source.replace('return transact({ action: "add"', "if(window.__h1bHold){window.__h1bAccepted=true;await new Promise(resolve=>{window.__h1bRelease=resolve});if(window.__h1bFail)throw Error('Delayed test-owned save failure')}return transact({ action: \"add\"");
    }
    if (id.endsWith("/src/App.tsx") && source.split('if (nativeId) await invoke("commit_epub_session", { sessionId: nativeId });').length !== 2) throw Error("Native commit observation seam changed");
    if (id.endsWith("/src/App.tsx")) source=source.replace('if (nativeId) await invoke("commit_epub_session", { sessionId: nativeId });', 'if (nativeId) { await new Promise(resolve=>setTimeout(resolve,700)); await invoke("commit_epub_session", {sessionId:nativeId}); }');
    if (id.endsWith("/src/App.tsx")) source = source.replace("  return (\n    <main", "  window.__h1aApp = {open: openReaderSource, closeTab: () => workspace.closeTabId(workspace.tabs.activeId)};\n  return (\n    <main");
    if (id.endsWith("/src/reader/PdfReader.tsx")) source = source.replace("  return (\n", "  window.__h1aPdf = { get session(){return highlightSessionRef.current}, get lease(){return bookmarkSessionRef.current}, command:runReaderCommand, close:closeDocument, search, showMarks:()=>setStepped(true), setZoomState, setViewMode, setContinuousScrolling, get pdf(){return documentRef.current}, get viewer(){return pdfViewerRef.current} };\n  return (\n");
    if (id.endsWith("/src/epub/FoliateReader.tsx")) source = source.replace("  if (!mounted) return <main", "  window.__h1aEpub = { get session(){return highlightSessionRef.current}, get view(){return viewRef.current}, command:runCommand, navigate, setMode, setPreferences, preferences, setSearchQuery, runSearch, get matches(){return matches} };\n  if (!mounted) return <main");
    if (id.endsWith("/src/main.tsx")) {
      source=source.replace('ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(', 'let h1aRoot=ReactDOM.createRoot(document.getElementById("root") as HTMLElement);\nh1aRoot.render(');
      source+='\nwindow.__h1aReplay=()=>{h1aRoot.unmount();h1aRoot=ReactDOM.createRoot(document.getElementById("root"));h1aRoot.render(React.createElement(React.StrictMode,null,React.createElement(App)))};\n';
    }
    // The EPUB's webview unmounts its reader the way a closed document does, without closing the webview.
    if (id.endsWith("/src/epub/main.tsx")) {
      if (source.split('createRoot(document.getElementById("root")!).render(').length !== 2) throw Error("EPUB reader root observation seam changed");
      source=source.replace('createRoot(document.getElementById("root")!).render(', 'const h1aEpubRoot=createRoot(document.getElementById("root")!);\nwindow.__h1aEpubUnmount=()=>h1aEpubRoot.unmount();\nh1aEpubRoot.render(');
    }
    if (id.endsWith("/src/main.tsx") || id.endsWith("/src/epub/main.tsx")) source += '\nimport "/tests/fixtures/highlight-native-driver.ts";\n';
    return source;
  },
};
async function handle(value:any): Promise<any> {

    let response: any = null;
    if (value.kind === "config") { const epubRun=value.role === "epub" ? ++epubRuns : 0; response = { directory, epubRun, previousEpub, scenario: process.env.CLIO_NATIVE_SCENARIO ?? "", holdEpubSave: value.role === "epub" && epubRun===1 }; }
    if (value.kind === "poll") response = requests[value.role].shift() ?? null;
    if (value.kind === "case") { cases.push(value.name); console.info("PASS", value.name); }
    if (value.kind === "result") { results.push(value); if (value.error) failure = value.error; if (value.done) completed = true; }
    if (value.kind === "queue") { requests[value.role].push(value.command); if (value.command.stage === "epub1") previousEpub = value.command; }
    if (value.kind === "future") {
      const path = join(directory, "data/io.github.todscissorhands.clio/highlights.json");
      const store = JSON.parse(await readFile(path, "utf8"));
      store.documents[value.path].push({ version: 9, id: "future", anchor: { model: "future" }, opaque: { keep: true } });
      await writeFile(path, JSON.stringify(store));
    }
    if(value.kind === "writePermission") {
      const parent=join(directory,"data/io.github.todscissorhands.clio");await mkdir(parent,{recursive:true});await chmod(parent,value.blocked?0o500:0o755);
    }
    if (value.kind === "input") {
      if (!child?.pid) throw Error("No task-owned Tauri process");
      let windowId: string | undefined;
      let names: string[] = [];
      // The one window is named after the tab on screen, which may just have changed.
      for (let attempt = 0; attempt < 25 && !windowId; attempt++) {
        if (attempt) await Bun.sleep(200);
        names = [];
        for (const id of (await run(["xdotool", "search", "--pid", String(child.pid)])).split(/\s+/)) {
          const name = await run(["xdotool", "getwindowname", id]);
          names.push(name);
          if (name === value.title && (await run(["xdotool", "getwindowgeometry", "--shell", id])).includes("WIDTH=800\n")) windowId = id;
        }
      }
      if (!windowId) throw Error(`Task-owned native window not found: ${value.title} (${names.join(", ")})`);
      await run(["xdotool", "windowraise", windowId]);
      await run(["xdotool", "windowfocus", "--sync", windowId]);
      if (value.points) {
        const [x, y, endX, endY] = value.points.map((n: number) => String(Math.round(n)));
        // Isolated XTEST drags can leave button state held across requests; begin from a released pointer.
        await run(["xdotool", "mouseup", "1"]);
        // As by hand, the pointer arrives before the press: leaving the footer over an EPUB tab gives the page the pointer again.
        if(value.click) await run(["xdotool","mousemove","--window",windowId,x,y,"click","1"]);
        else await run(["xdotool", "mousemove", "--window", windowId, x, y, "sleep", "0.5", "mousedown", "1", "sleep", "0.15", "mousemove", "--window", windowId, endX, endY, "sleep", "0.15", "mouseup", "1"]);
      }
      if(value.snapshot) {
        const destination=join(directory,value.snapshot+'.png');
        await run(["python3","-c","import gi,sys;gi.require_version('Gtk','3.0');gi.require_version('GdkX11','3.0');from gi.repository import Gtk,Gdk,GdkX11;w=GdkX11.X11Window.foreign_new_for_display(Gdk.Display.get_default(),int(sys.argv[1]));p=Gdk.pixbuf_get_from_window(w,0,0,w.get_width(),w.get_height());p.savev(sys.argv[2],'png',[],[])",windowId,destination]);
      }
      if(value.keys) await run(["xdotool","key","--clearmodifiers",...value.keys]);
      if(value.text) await run(["xdotool","type","--clearmodifiers",value.text]);
      if (value.copy) {
        await run(["xdotool", "key", "--clearmodifiers", "ctrl+c"]);
        response = await run(["python3", "-c", "import gi; gi.require_version('Gtk','3.0'); from gi.repository import Gtk,Gdk; print(Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).wait_for_text() or '',end='')"], false);
      }
    }
    return response;
}
let server: ReturnType<typeof Bun.serve> | undefined;
try {
  await run(["python3", join(import.meta.dir, "create-reader-status-documents.py"), directory]);
  // Two source items on different lines, selected with a physical native drag.
  const original = await readFile(join(directory, "status.pdf"), "utf8");
  const changed = original.replace(/\(Status PDF page (\d)\) Tj/g, "(Anchor alpha page $1) Tj 0 -32 Td (Anchor beta selectable passage) Tj");
  // Rebuild xref/stream lengths rather than shipping malformed PDF offsets.
  const objects = [...changed.matchAll(/\d+ 0 obj\n([\s\S]*?)\nendobj/g)].map(m => m[1]);
  let pdf = "%PDF-1.4\n"; const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    let obj = objects[i]; const stream = obj.match(/stream\n([\s\S]*?)endstream/);
    if (stream) obj = obj.replace(/\/Length \d+/, "/Length " + stream[1].length);
    offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${obj}\nendobj\n`;
  }
  const xref = pdf.length; pdf += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10,"0")} 00000 n \n`).join("") + `trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  await writeFile(join(directory, "status.pdf"), pdf);
  await writeFile(join(directory, "replacement.pdf"), pdf);
  const spool=join(directory,"spool");await mkdir(spool);
  await build({configFile:false,root:resolve(import.meta.dir,"../.."),plugins:[plugin,react()],logLevel:"error",define:{"process.env.NODE_ENV":JSON.stringify(process.env.CLIO_ANCHOR_REACT_MODE ?? "production")},build:{outDir:join(directory,"dist"),rollupOptions:{input:{main:resolve("index.html"),epub:resolve("epub-reader.html")}}}});
  const native=join(directory,"native");await mkdir(native);
  for(const name of ["src","data","icons","permissions","capabilities","build.rs","Cargo.toml","Cargo.lock","tauri.conf.json"]) await cp(resolve("src-tauri",name),join(native,name),{recursive:true});
  const manifest=await readFile(join(native,"Cargo.toml"),"utf8");
  // The app already depends on webkit2gtk on Linux (closing readers end their web process): add glib to that table.
  const linux='[target.\'cfg(target_os = "linux")\'.dependencies]';
  const withLinux=manifest.includes(linux)?manifest.replace(linux,`${linux}\nglib="0.18"`):`${manifest}\n${linux}\nwebkit2gtk="2.0.2"\nglib="0.18"\n`;
  await writeFile(join(native,"Cargo.toml"),withLinux+'\n[[bin]]\nname="clio-h1a1-acceptance"\npath="src/main.rs"\n');
  const lib=await readFile(join(native,"src/lib.rs"),"utf8");
  await writeFile(join(native,"src/lib.rs"),'mod h1a_observer;\n'+lib.replace('create_shell_window(app)?;','create_shell_window(app)?; h1a_observer::install(app);'));
  await cp(join(import.meta.dir,"highlight-native-observer.rs"),join(native,"src/h1a_observer.rs"));
  console.info("Building disposable native observer",directory);
  await run(["cargo","build","--quiet","--manifest-path",join(native,"Cargo.toml"),"--target-dir",resolve("src-tauri/target"),"--bin","clio-h1a1-acceptance"]);
  server=Bun.serve({hostname:"127.0.0.1",port:1420,fetch(req){const path=new URL(req.url).pathname;return new Response(Bun.file(join(directory,"dist",path==='/'?'index.html':path)))}});
  child = Bun.spawn([resolve(import.meta.dir, "../../src-tauri/target/debug/clio-h1a1-acceptance")], {
    env: { ...process.env, GDK_BACKEND: "x11", WAYLAND_DISPLAY: "", GDK_SCALE: "1", GDK_DPI_SCALE: "1", CLIO_H1A_OBSERVATION:spool, XDG_DATA_HOME: join(directory, "data"), XDG_CONFIG_HOME: join(directory, "config") }, stdout: "ignore", stderr: Bun.file(join(directory,"native.log")),
  });
  const deadline = Date.now() + 180_000;
  while (!completed && !failure && Date.now() < deadline) {
    if (child.exitCode !== null) throw Error("Tauri exited: " + await readFile(join(directory,"native.log"),"utf8"));
    for(const name of await readdir(spool)) {
      if(!name.startsWith("request-")||!name.endsWith(".json"))continue;
      const path=join(spool,name);
      const item=JSON.parse(await readFile(path,"utf8"));
      const label=name.slice("request-".length,name.lastIndexOf("-"));
      let reply:any;try {reply={id:item.id,value:await handle(item.value)}}catch(error){reply={id:item.id,error:String(error)}}
      const replyPath=join(spool,`reply-${label}-${item.id}.json`);
      await writeFile(replyPath+".tmp",JSON.stringify(reply));await rename(replyPath+".tmp",replyPath);
      await unlink(path);
    }
    await Bun.sleep(40);
  }
  if (failure || !completed) throw Error(failure ?? "Native acceptance timed out");
  let store:any=null;
  try { store=JSON.parse(await readFile(join(directory,"data/io.github.todscissorhands.clio/highlights.json"),"utf8")); }
  catch(error) { if(process.env.CLIO_NATIVE_SCENARIO!=='epub-failure-search') throw error; }
  if (process.env.CLIO_NATIVE_SCENARIO==='epub-failure-search') {
    const records=store?.documents&&Object.entries(store.documents).filter(([p])=>p.endsWith('.epub')).flatMap(([,rows])=>rows as unknown[]);
    if(records?.length) throw Error("Failed EPUB save left phantom records");
  } else if (process.env.CLIO_NATIVE_SCENARIO?.startsWith("epub-")) {
    if (!Object.keys(store?.documents??{}).some(p=>p.endsWith('.epub'))) throw Error("Missing EPUB document records");
  } else if (process.env.CLIO_NATIVE_SCENARIO==='pdf-search-index') {
    if (!Object.keys(store?.documents??{}).some(p=>p.endsWith('.pdf'))) throw Error("Missing PDF document records");
  } else {
    if (!Object.keys(store.documents).some(p=>p.endsWith('.pdf')) || !Object.keys(store.documents).some(p=>p.endsWith('.epub'))) throw Error("Missing format coexistence");
    if(!Object.values(store.documents).some((records:any)=>records.some((r:any)=>r.id==="future"&&r.opaque?.keep))) throw Error("Opaque future record lost across format transactions");
  }
  console.info(JSON.stringify({ passed: true, cases, results, documents: Object.keys(store?.documents??{}) }));
} finally {
  if(child) {child.kill();await Promise.race([child.exited,Bun.sleep(2000)]);if(child.exitCode===null){child.kill(9);await child.exited}}
  server?.stop(true);
  for(const name of ["native","dist","spool"]) await rm(join(directory,name),{recursive:true,force:true});
  await rm(resolve("src-tauri/target/debug/clio-h1a1-acceptance"),{force:true});
  // Retain only task-owned fixtures, logs and data for review.
  console.info("Native evidence:", directory);
}
