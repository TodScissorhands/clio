import { invoke, isTauri } from "@tauri-apps/api/core";
import { open as openNativeDialog } from "@tauri-apps/plugin-dialog";

export type ReaderFileSource =
  // A snapshot handed over with a PDF; PdfReader validates it (untrusted).
  | { kind: "pdf"; name: string; bytes: Uint8Array; path: string | null; snapshot?: unknown }
  // A snapshot handed over with an EPUB; Rust and the reader validate it (untrusted).
  | { kind: "epub"; name: string; bytes: Uint8Array | null; path: string | null; snapshot?: unknown };

export function isTauriRuntime(): boolean {
  return isTauri();
}

type PickedFile = { status: "picked"; path: string } | { status: "cancelled" } | { status: "unavailable" };

/** The desktop's own picker, or Clio's GTK dialog when there is none (file_picker.rs); off Linux, the dialog plugin's. */
async function pickPath(): Promise<string | null> {
  let picked = await invoke<PickedFile>("pick_book_file", { dialog: false });
  if (picked.status === "unavailable") picked = await invoke<PickedFile>("pick_book_file", { dialog: true });
  if (picked.status === "picked") return picked.path;
  if (picked.status === "cancelled") return null;
  return openNativeDialog({
    multiple: false,
    filters: [{ name: "Documents", extensions: ["pdf", "epub"] }],
  });
}

/** One picker at a time: an open asked for while it is up waits for the same choice. */
let pendingPath: Promise<string | null> | null = null;

/** `onChosen` hears the file's name as soon as it is chosen, before it is read. */
export async function pickNativeReaderFile(onChosen?: (name: string) => void): Promise<ReaderFileSource | null> {
  pendingPath ??= pickPath().finally(() => { pendingPath = null; });
  const selected = await pendingPath;
  if (typeof selected !== "string") return null;

  const extension = selected.split(".").pop()?.toLowerCase();
  if (extension !== "pdf" && extension !== "epub") {
    throw new Error("Choose a PDF or EPUB file.");
  }
  const kind = extension;
  onChosen?.(selected.split(/[/\\]/).pop() || selected);
  const path = await invoke<string>(`canonicalize_${kind}_path`, { path: selected });
  const name = path.split(/[/\\]/).pop() || path;
  if (kind === "epub") return { kind, name, path, bytes: null };
  const bytes = await invoke<ArrayBuffer>("read_pdf_file", { path });
  return { kind, name, path, bytes: new Uint8Array(bytes) };
}
