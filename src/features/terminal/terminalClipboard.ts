import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

export type ClipboardReadResult =
  | { ok: true; text: string }
  | { ok: false; reason: "empty" | "error" };

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error ?? "");
}

/** arboard reports empty or non-text clipboards, and wrong target types, as ContentNotAvailable. */
function isNoTextError(error: unknown): boolean {
  return /not available in the requested format|clipboard is empty|incorrect type received from clipboard/i.test(errorMessage(error));
}

function webReadText(): ((this: Clipboard) => Promise<string>) | undefined {
  const clipboard = navigator.clipboard;
  return clipboard && typeof clipboard.readText === "function" ? clipboard.readText : undefined;
}

// WebKitGTK rejects navigator.clipboard.readText, so go through the Tauri clipboard plugin and fall back to the web API only if it throws.
export async function readClipboard(): Promise<ClipboardReadResult> {
  let pluginReason: "empty" | "error" = "error";
  try {
    const text = (await readText()) ?? "";
    return text ? { ok: true, text } : { ok: false, reason: "empty" };
  } catch (error) {
    pluginReason = isNoTextError(error) ? "empty" : "error";
  }
  try {
    const read = webReadText();
    if (!read) return { ok: false, reason: pluginReason };
    const text = (await read.call(navigator.clipboard)) ?? "";
    return text ? { ok: true, text } : { ok: false, reason: "empty" };
  } catch {
    return { ok: false, reason: pluginReason };
  }
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await writeText(text);
    return true;
  } catch {
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return false;
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}
