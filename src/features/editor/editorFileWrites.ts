import { invoke } from "@tauri-apps/api/core";

export type EditorWriteRequest = {
  root: string;
  path: string;
  content: string;
  /** Text the app last loaded or saved; the backend refuses the write when the disk holds something else. */
  expectedContent: string;
  /** Replace whatever is on disk now. Used only after the user chose Overwrite. */
  overwrite?: boolean;
  /** Create the file again when it was deleted. Only for a save the user asked for. */
  recreate?: boolean;
};

/** The file was created again but its text could not be written, so the disk now holds an empty file. */
export class EmptyFileLeftError extends Error {
  constructor(readonly reason: unknown) {
    super(String(reason));
  }
}

export function readEditorFile(root: string, path: string): Promise<string> {
  return invoke<string>("read_workspace_text_file", { root, path });
}

/**
 * Writes an editor tab to disk and tells whether a deleted file was created again.
 * Overwrite still goes through the backend's check, against the text read just before.
 */
export async function writeEditorFile({ root, path, content, expectedContent, overwrite, recreate }: EditorWriteRequest): Promise<boolean> {
  const write = (text: string, expected: string) => invoke<void>("write_workspace_text_file", { root, path, content: text, expectedContent: expected });
  try {
    await write(content, overwrite ? await readEditorFile(root, path) : expectedContent);
    return false;
  } catch (reason) {
    if (!recreate || !isMissingOnDiskError(reason)) throw reason;
  }
  // The backend creates only empty files. Both steps expect an empty file, so one that came back meanwhile is not replaced.
  await write("", "");
  if (content === "") return true;
  try {
    await write(content, "");
  } catch (reason) {
    throw isChangedOnDiskError(reason) || isMissingOnDiskError(reason) ? reason : new EmptyFileLeftError(reason);
  }
  return true;
}

function isMissingFolderError(reason: unknown): boolean {
  return /cannot open workspace folder:.*\(os error [23]\)/i.test(String(reason));
}

/** The file, one of its folders or the whole workspace folder is gone. Other read failures say nothing about the file. */
export function isMissingOnDiskError(reason: unknown): boolean {
  return /workspace item no longer exists/i.test(String(reason)) || isMissingFolderError(reason);
}

export function isChangedOnDiskError(reason: unknown): boolean {
  return String(reason).toLowerCase().includes("changed on disk");
}

export function describeSaveError(reason: unknown): string {
  if (reason instanceof EmptyFileLeftError) return describeSaveError(reason.reason);
  if (isMissingFolderError(reason)) return "The workspace folder no longer exists. Create it again, then save.";
  if (isMissingOnDiskError(reason)) return "The folder of this file no longer exists. Create it again, then save.";
  const message = String(reason);
  const normalized = message.toLowerCase();
  if (normalized.includes("outside")) return "This file is outside the included workspace folder and cannot be saved.";
  if (normalized.includes("binary") || normalized.includes("utf-8")) return "This file is not supported for text editing.";
  if (normalized.includes("too large")) return "This file exceeds the 1 MiB editing limit.";
  return message;
}
