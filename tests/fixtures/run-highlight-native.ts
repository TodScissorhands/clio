/** Explicit feature gate: real Tauri IPC and XTEST input on an explicitly chosen display. */
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { mkdtemp, readFile, writeFile, cp, mkdir, readdir, rename, unlink, rm } from "node:fs/promises";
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
    if (id.endsWith("/src/App.tsx")) source = source.replace("  return (\n    <main", "  window.__h1aApp = {open: openReaderSource};\n  return (\n    <main");
    if (id.endsWith("/src/reader/PdfReader.tsx")) source = source.replace("  return (\n", "  window.__h1aPdf = { get session(){return highlightSessionRef.current}, get lease(){return bookmarkSessionRef.current}, command:runReaderCommand, close:closeDocument, search, setZoomState, setViewMode, setContinuousScrolling, get pdf(){return documentRef.current}, get viewer(){return pdfViewerRef.current} };\n  return (\n");
    if (id.endsWith("/src/epub/FoliateReader.tsx")) source = source.replace("  if (!mounted) return <main", "  window.__h1aEpub = { get session(){return highlightSessionRef.current}, get view(){return viewRef.current}, command:runCommand, navigate, setMode, setPreferences, preferences, setSearchQuery, runSearch, get matches(){return matches} };\n  if (!mounted) return <main");
    if (id.endsWith("/src/main.tsx")) {
      source=source.replace('ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(', 'let h1aRoot=ReactDOM.createRoot(document.getElementById("root") as HTMLElement);\nh1aRoot.render(');
      source+='\nwindow.__h1aReplay=()=>{h1aRoot.unmount();h1aRoot=ReactDOM.createRoot(document.getElementById("root"));h1aRoot.render(React.createElement(React.StrictMode,null,React.createElement(App)))};\n';
    }
    if (id.endsWith("/src/main.tsx") || id.endsWith("/src/epub/main.tsx")) source += '\nimport "/tests/fixtures/highlight-native-driver.ts";\n';
    return source;
  },
};
async function handle(value:any): Promise<any> {

    let response: any = null;
    if (value.kind === "config") response = { directory, epubRun: value.role === "epub" ? ++epubRuns : 0, previousEpub };
    if (value.kind === "poll") response = requests[value.role].shift() ?? null;
    if (value.kind === "case") { cases.push(value.name); console.info("PASS", value.name); }
    if (value.kind === "result") { results.push(value); if (value.error) failure = value.error; if (value.done) completed = true; }
    if (value.kind === "queue") { requests[value.role].push(value.command); if (value.command.stage === "epub1") previousEpub = value.command; }
    if (value.kind === "future") {
      const path = join(directory, "data/com.tod.tauri-app/highlights.json");
      const store = JSON.parse(await readFile(path, "utf8"));
      store.documents[value.path].push({ version: 9, id: "future", anchor: { model: "future" }, opaque: { keep: true } });
      await writeFile(path, JSON.stringify(store));
    }
    if (value.kind === "input") {
      if (!child?.pid) throw Error("No task-owned Tauri process");
      const ids = (await run(["xdotool", "search", "--pid", String(child.pid)])).split(/\s+/);
      let windowId: string | undefined;
      for (const id of ids) if (await run(["xdotool", "getwindowname", id]) === value.title) windowId = id;
      if (!windowId) throw Error("Task-owned native window not found: " + value.title);
      await run(["xdotool", "windowfocus", "--sync", windowId]);
      if (value.points) {
        const [x, y, endX, endY] = value.points.map((n: number) => String(Math.round(n)));
        await run(["xdotool", "mousemove", "--window", windowId, x, y, "mousedown", "1", "sleep", "0.15", "mousemove", "--window", windowId, endX, endY, "sleep", "0.15", "mouseup", "1"]);
      }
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
  for(const name of ["src","icons","permissions","capabilities","build.rs","Cargo.toml","Cargo.lock","tauri.conf.json"]) await cp(resolve("src-tauri",name),join(native,name),{recursive:true});
  const manifest=await readFile(join(native,"Cargo.toml"),"utf8");
  await writeFile(join(native,"Cargo.toml"),manifest+'\n[target.\'cfg(target_os = "linux")\'.dependencies]\nwebkit2gtk="2.0.2"\nglib="0.18"\n\n[[bin]]\nname="clio-h1a1-acceptance"\npath="src/main.rs"\n');
  const lib=await readFile(join(native,"src/lib.rs"),"utf8");
  await writeFile(join(native,"src/lib.rs"),'mod h1a_observer;\n'+lib.replace('tauri::Builder::default()','tauri::Builder::default().setup(|app| { h1a_observer::install(app); Ok(()) })'));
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
  const store = JSON.parse(await readFile(join(directory,"data/com.tod.tauri-app/highlights.json"),"utf8"));
  if (!Object.keys(store.documents).some(p=>p.endsWith('.pdf')) || !Object.keys(store.documents).some(p=>p.endsWith('.epub'))) throw Error("Missing format coexistence");
  if(!Object.values(store.documents).some((records:any)=>records.some((r:any)=>r.id==="future"&&r.opaque?.keep))) throw Error("Opaque future record lost across format transactions");
  console.info(JSON.stringify({ passed: true, cases, results, documents: Object.keys(store.documents) }));
} finally {
  if(child) {child.kill();await Promise.race([child.exited,Bun.sleep(2000)]);if(child.exitCode===null){child.kill(9);await child.exited}}
  server?.stop(true);
  for(const name of ["native","dist","spool"]) await rm(join(directory,name),{recursive:true,force:true});
  await rm(resolve("src-tauri/target/debug/clio-h1a1-acceptance"),{force:true});
  // Retain only task-owned fixtures, logs and data for review.
  console.info("Native evidence:", directory);
}
