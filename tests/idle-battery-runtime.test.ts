import { expect, test } from "bun:test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";

// The shell's idle screen and the art are real; only Rust's answer is a stand-in
// (src-tauri/src/battery.rs reads the real one, and has its own tests).
const plugin = {
  name: "idle-battery-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    const replace = (anchor: string, value: string) => {
      if (source.split(anchor).length !== 2) throw new Error(`Idle battery seam changed: ${anchor}`);
      source = source.replace(anchor, value);
    };
    if (id.endsWith("/src/workspace/IdleScreen.tsx")) {
      replace("screen: mountIdleScreen(host, { style, theme })", "screen: (h => { (window.__idleHandles ??= []).push(h); return h; })(mountIdleScreen(host, { style, theme }))");
    }
    if (id.endsWith("/src/platform/battery.ts")) {
      replace("!isTauriRuntime() || ", "");
      replace('invoke<unknown>("on_battery")', "(window.__battery.asked++, Promise.resolve(window.__battery.unplugged))");
    }
    return source;
  },
};

test("idle art: still on battery, moving with the charger, and no jump between them in WebKitGTK", async () => {
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
    build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/idle-battery-runtime.html") } } });
  if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
  const assets = new Map<string, string | Uint8Array>();
  let html = "";
  for (const output of built.output) {
    const content = output.type === "chunk" ? output.code : output.source;
    assets.set("/" + output.fileName, content);
    if (output.fileName.endsWith(".html")) html = String(content);
  }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    const value = path === "/" ? html : assets.get(path);
    return new Response(assetBody(value), { status: value === undefined ? 404 : 200, headers: { "content-type": path === "/" ? "text/html" : path.endsWith(".js") ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream" } });
  } });
  const child = Bun.spawn(["python3", join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`, "170"], {
    env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
  });
  try {
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    console.info("Idle battery evidence:", stdout);
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(JSON.parse(stdout).passed).toBe(true);
  } finally {
    child.kill(); server.stop(true);
  }
}, 180_000);
