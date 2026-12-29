import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

export type ClipboardReadResult = { ok: true; text: string } | { ok: false };

// WebKitGTK rejects navigator.clipboard.readText, so go through the Tauri clipboard plugin and fall back to the web API only if it throws.
export async function readClipboard(): Promise<ClipboardReadResult> {
  try {
    const text = (await readText()) ?? "";
    return text ? { ok: true, text } : { ok: false };
  } catch {
    try {
      const text = (await navigator.clipboard?.readText()) ?? "";
      return text ? { ok: true, text } : { ok: false };
    } catch {
      return { ok: false };
    }
  }
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await writeText(text);
    return true;
  } catch {
    try {
      await navigator.clipboard?.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}
