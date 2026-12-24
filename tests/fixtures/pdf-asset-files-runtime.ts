import { createPdfLoadingTask } from "../../src/pdf/engine";

// The test embeds the PDFs, so connect-src carries PDF.js's own requests only.
declare const __PDF_SAMPLES__: Record<string, string>;

type Bridge = { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const send = (message: unknown) => (window as unknown as Bridge).webkit.messageHandlers.test.postMessage(JSON.stringify(message));

const violations: string[] = [];
document.addEventListener("securitypolicyviolation", event => violations.push(`${event.violatedDirective} ${event.blockedURI}`));

async function look(encoded: string) {
  const task = createPdfLoadingTask(Uint8Array.from(atob(encoded), character => character.charCodeAt(0)));
  try {
    const page = await (await task.promise).getPage(1);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 200;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.fillStyle = "white";
    context.fillRect(0, 0, 200, 200);
    await page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale: 1 }) }).promise;
    const pixel = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3);
    const text = (await page.getTextContent()).items.map(item => "str" in item ? item.str : "").join("");
    return { center: pixel(100, 100), corner: pixel(10, 10), text };
  } finally {
    await task.destroy();
  }
}

async function run() {
  const pages: Record<string, Awaited<ReturnType<typeof look>>> = {};
  for (const [name, encoded] of Object.entries(__PDF_SAMPLES__)) pages[name] = await look(encoded);
  return pages;
}

run().then(pages => send({ passed: true, pages, violations }), error => send({ passed: false, error: String(error), violations }));
