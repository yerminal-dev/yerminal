import { invoke } from "@tauri-apps/api/core";

export type EditorWriteRequest = {
  root: string;
  path: string;
  content: string;
  /** Text the app last loaded or saved; the backend refuses the write when the disk holds something else. */
  expectedContent: string;
  /** Replace whatever is on disk now. Used only after the user chose Overwrite. */
  overwrite?: boolean;
};

export function readEditorFile(root: string, path: string): Promise<string> {
  return invoke<string>("read_workspace_text_file", { root, path });
}

/** Writes an editor tab to disk. Overwrite still goes through the backend's check, against the text read just before. */
export async function writeEditorFile({ root, path, content, expectedContent, overwrite }: EditorWriteRequest): Promise<void> {
  const expected = overwrite ? await readEditorFile(root, path) : expectedContent;
  await invoke<void>("write_workspace_text_file", { root, path, content, expectedContent: expected });
}

export function isChangedOnDiskError(reason: unknown): boolean {
  return String(reason).toLowerCase().includes("changed on disk");
}

export function describeSaveError(reason: unknown): string {
  const message = String(reason);
  const normalized = message.toLowerCase();
  if (normalized.includes("outside")) return "This file is outside the included workspace folder and cannot be saved.";
  if (normalized.includes("binary") || normalized.includes("utf-8")) return "This file is not supported for text editing.";
  if (normalized.includes("too large")) return "This file exceeds the 1 MiB editing limit.";
  return message;
}
