import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { safeExternalUrl } from "../pdf/outline";

/**
 * Opens a link from a document in the system browser through the opener
 * plugin (shell capability `opener:default`), never inside Clio. Only
 * absolute http, https and mailto links are opened; outside the app it does
 * nothing. Resolves to whether the link was handed to the system.
 */
export async function openExternalLink(href: string): Promise<boolean> {
  const url = safeExternalUrl(href);
  if (!url || !isTauri()) return false;
  await openUrl(url);
  return true;
}
