import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

// WebKitGTK rejects navigator.clipboard.readText, so go through the Tauri clipboard plugin and fall back to the web API only if it throws.
export async function readClipboard(): Promise<string> {
  try { return (await readText()) ?? ""; } catch {
    try { return (await navigator.clipboard?.readText()) ?? ""; } catch { return ""; }
  }
}
export async function writeClipboard(text: string): Promise<void> {
  try { await writeText(text); } catch { await navigator.clipboard?.writeText(text).catch(() => {}); }
}
