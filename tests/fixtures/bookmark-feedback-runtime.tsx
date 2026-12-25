import { createRoot } from "react-dom/client";
import { useState } from "react";
import { useBookmarks } from "../../src/reader/useBookmarks";
import type { BookmarkResult } from "../../src/reader/useBookmarks";

const nativeSetTimeout = window.setTimeout.bind(window);
let now = 0;
let nextTimer = 0;
const timers = new Map<number, { at: number; run: () => void }>();
window.setTimeout = ((run: () => void, delay = 0) => {
  const id = ++nextTimer; timers.set(id, { at: now + delay, run }); return id;
}) as typeof setTimeout;
window.clearTimeout = ((id?: number) => { if (id !== undefined) timers.delete(id); }) as typeof clearTimeout;
const settle = () => new Promise<void>(resolve => nativeSetTimeout(resolve, 30));
const check = (value: unknown, message: string) => { if (!value) throw Error(message); };
let manager!: ReturnType<typeof useBookmarks>;
let identity!: (value: string) => void;
let replaceMessage!: (value: string) => void;
let response: BookmarkResult | Error = { records: [], changed: true, warning: null };
let release: ((value: BookmarkResult) => void) | null = null;
let held = false;
let lasting: boolean | undefined;
function Harness() {
  const [owner, setOwner] = useState("A"); identity = setOwner;
  const [message, setMessage] = useState(""); replaceMessage = setMessage;
  manager = useBookmarks({ identity: owner,
    transact: async () => {
      if (held) return new Promise<BookmarkResult>(resolve => { release = resolve; });
      if (response instanceof Error) throw response;
      return response;
    },
    onMessage: (text, previous, stays) => { if (text) lasting = stays; setMessage(current => previous === undefined || current === previous ? text : current); },
  });
  return <><output id="feedback">{manager.feedback}</output><output id="message">{message}</output></>;
}
const read = (id: string) => document.getElementById(id)?.textContent;
async function advance(ms: number) {
  now += ms;
  for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.run();
  await settle();
}
const root = createRoot(document.getElementById("root")!);
(async () => {
  root.render(<Harness />); await settle();
  for (const [action, changed, text] of [
    ["add", true, "Bookmark saved"], ["add", false, "Already bookmarked"],
    ["delete", true, "Bookmarks removed"], ["undo", true, "Bookmarks restored"],
    ["undo", false, "Nothing to undo"],
  ] as const) {
    response = { records: [], changed };
    await manager.action(action); await settle();
    check(read("feedback") === text && read("message") === text, `${action} feedback missing`);
    check(lasting === false, `${action} said to stay`);
    await advance(2999); check(read("feedback") === text, `${action} expired early`);
    await advance(1); check(read("feedback") === "" && read("message") === "", `${action} did not expire`);
    await manager.action(action); await advance(2500);
    await manager.action(action); await advance(500);
    check(read("feedback") === text && read("message") === text, `repeated ${action} did not restart expiry`);
    await advance(2500); check(read("feedback") === "" && read("message") === "", `repeated ${action} never expired`);
  }
  response = { records: [], changed: false, warning: null };
  await manager.action("add"); await advance(2500);
  await manager.action("add"); await advance(500);
  check(read("message") === "Already bookmarked", "identical duplicate action did not restart timer");
  await advance(2499); check(read("feedback") === "Already bookmarked", "repeated notice expired early");
  await advance(1); check(read("message") === "", "repeated notice did not expire");
  response = { records: [], changed: true, warning: null };
  await manager.action("delete"); await advance(500);
  response = new Error("Storage unavailable"); await manager.action("delete"); await advance(5000);
  check(read("feedback")?.includes("Storage unavailable") && read("message")?.includes("Storage unavailable"), "old success timer cleared error");
  check(lasting === true, "an error was not said to stay");
  response = { records: [], changed: true, warning: "Updated; directory sync failed" };
  await manager.action("undo"); await advance(5000);
  check(read("feedback") === response.warning && read("message") === response.warning, "warning expired");
  check(lasting === true, "a warning was not said to stay");
  response = { records: [], changed: true, warning: null };
  await manager.action("add"); await settle(); replaceMessage("Publication error"); await advance(3000);
  check(read("message") === "Publication error", "expiry cleared unrelated reader message");
  await manager.action("add"); await advance(2000);
  const staleExpiry = [...timers.values()][0]!.run;
  identity("B"); await settle();
  check(read("feedback") === "" && read("message") === "", "replacement retained success feedback");
  response = { records: [], changed: false, warning: null }; await manager.action("add"); staleExpiry(); await advance(1000);
  check(read("message") === "Already bookmarked", "old document timer cleared replacement feedback");
  held = true; const pending = manager.action("delete"); identity("C"); await settle();
  release!({ records: [], changed: true, warning: null }); await pending; await settle();
  check(read("feedback") === "" && read("message") === "", "retired completion wrote feedback");
  held = false; response = { records: [], changed: true, warning: null }; await manager.action("add"); await settle();
  root.unmount(); await settle(); check(timers.size === 0, "unmount retained feedback timer");
  (window as any).webkit.messageHandlers.test.postMessage(JSON.stringify({passed:true,errors:[]}));
})().catch(error => (window as any).webkit.messageHandlers.test.postMessage(JSON.stringify({passed:false,error:String(error)})));
