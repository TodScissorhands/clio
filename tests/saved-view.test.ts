import { expect, spyOn, test } from "bun:test";
import { createViewSaver } from "../src/reader/viewSaver";
import type { ReaderSnapshotView } from "../src/reader/snapshot";

const pdf = (continuous: boolean): ReaderSnapshotView => ({ kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "single", continuous });

test("opening never saves; a change does, once, for the book it was made in", async () => {
  const saved: string[] = [];
  const saver = createViewSaver(async (key, view) => { saved.push(`${key} ${view.kind === "pdf" && view.continuous}`); });
  saver.changed("a", pdf(true));
  saver.opened("a", pdf(true));
  saver.changed("a", pdf(true));
  await saver.flush();
  expect(saved).toEqual([]);
  saver.changed("a", pdf(false));
  saver.changed("a", pdf(false));
  saver.changed("b", pdf(true));
  await saver.flush();
  expect(saved).toEqual(["a false"]);
});

test("saves run one at a time, the newest view last, and a failed one does not stop the next", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const saved: boolean[] = [];
  let running = 0;
  const saver = createViewSaver(async (_, view) => {
    expect(++running).toBe(1);
    await Promise.resolve();
    running -= 1;
    saved.push(view.kind === "pdf" && view.continuous);
    if (saved.length === 1) throw new Error("disk full");
  });
  saver.opened("a", pdf(false));
  saver.changed("a", pdf(true));
  saver.changed("a", pdf(false));
  saver.changed("a", pdf(true));
  saver.changed("a", pdf(false));
  await saver.flush();
  expect(saved).toEqual([true, false]);
  expect(warned).toHaveBeenCalledTimes(1);
  warned.mockRestore();
});
