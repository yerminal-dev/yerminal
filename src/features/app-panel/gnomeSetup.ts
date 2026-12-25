import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

export type GnomeSetupState = "notNeeded" | "notInstalled" | "signOutRequired" | "active" | "updateRequired" | "disabled" | "extensionsOff" | "unsupportedShell" | "error";

/** Result of the `gnome_setup_*` commands. */
export type GnomeSetupStatus = { state: GnomeSetupState; detail: string | null; installed: boolean };

export type GnomeSetupView = {
  /** Null until the backend answered, and for good where no extension is involved. */
  status: GnomeSetupStatus | null;
  busy: boolean;
  /** Why the last Allow or Remove failed. */
  problem: string | null;
  /** The last Allow replaced the files of an extension that keeps running until the next session. */
  updated: boolean;
  /** The user said "Not now"; the question does not come back by itself. */
  declined: boolean;
};

const STORAGE_KEY = "yerminal.gnome-extension";

export function readDeclined(storage: Pick<Storage, "getItem"> = localStorage): boolean {
  try {
    return storage.getItem(STORAGE_KEY) === "declined";
  } catch {
    return false;
  }
}

function writeDeclined(declined: boolean): void {
  try {
    if (declined) localStorage.setItem(STORAGE_KEY, "declined");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the answer holds until yerminal closes.
  }
}

let view: GnomeSetupView = { status: null, busy: false, problem: null, updated: false, declined: readDeclined() };
const listeners = new Set<() => void>();

function change(patch: Partial<GnomeSetupView>) {
  view = { ...view, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Null for a session that needs no extension, and for an answer this version does not know. */
function known(status: GnomeSetupStatus | null | undefined): GnomeSetupStatus | null {
  return status && gnomeSetupText({ status, updated: false }) ? status : null;
}

/** Only Linux has sessions that need the extension; other platforms are not even asked. */
function isLinux(): boolean {
  return typeof navigator !== "undefined" && /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);
}

/** Reads the status again. An answer that arrives during Allow or Remove is dropped: theirs is newer. */
export async function refreshGnomeSetup(): Promise<void> {
  if (!isLinux() || view.busy) return;
  try {
    const status = known(await invoke<GnomeSetupStatus | undefined>("gnome_setup_status"));
    if (!view.busy) change({ status });
  } catch {
    // Not in the desktop app: no extension is involved.
  }
}

async function run(command: "gnome_setup_install" | "gnome_setup_remove", declined: boolean): Promise<void> {
  if (view.busy) return;
  const updating = command === "gnome_setup_install" && view.status?.state === "updateRequired";
  writeDeclined(declined);
  change({ busy: true, problem: null, updated: false, declined });
  try {
    const status = known(await invoke<GnomeSetupStatus>(command));
    change({ busy: false, status, updated: updating });
  } catch (error) {
    change({ busy: false, problem: String(error) });
    await refreshGnomeSetup();
  }
}

/** Installs the extension. Call it only from the user's click on "Allow". */
export const allowGnomeSetup = () => run("gnome_setup_install", false);

/** Removing is a "no" as well: the panel does not ask again by itself. */
export const removeGnomeSetup = () => run("gnome_setup_remove", true);

export function declineGnomeSetup(): void {
  writeDeclined(true);
  change({ declined: true });
}

export function useGnomeSetup(): GnomeSetupView {
  return useSyncExternalStore(subscribe, () => view);
}

/** Keeps the status fresh while mounted: the extension can be changed outside yerminal at any time. */
export function useGnomeSetupRefresh(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { void refreshGnomeSetup(); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [enabled]);
}

/** Without a running extension the panel cannot hold a window. An old version keeps working until it is updated. */
export function blocksApps(status: GnomeSetupStatus | null): boolean {
  return status !== null && status.state !== "active" && status.state !== "updateRequired";
}

export type GnomeSetupText = { label: string; text: string; allow: string | null };

/** The status in words; `allow` is the button that helps, if one does. */
export function gnomeSetupText({ status, updated }: Pick<GnomeSetupView, "status" | "updated">): GnomeSetupText | null {
  switch (status?.state) {
    case "notInstalled":
      return { label: "Not installed", text: "The Apps panel needs a small GNOME extension to work on this desktop.", allow: "Allow" };
    case "signOutRequired":
      return { label: "Sign out required", text: "The extension is installed. Save your work, then sign out and back in once to start it.", allow: null };
    case "active":
      return { label: "Active", text: updated ? "The extension is updated. The new version starts the next time you sign in." : "The extension is running.", allow: null };
    case "updateRequired":
      return { label: "Update required", text: "This version of yerminal comes with a different version of the extension.", allow: "Allow update" };
    case "disabled":
      return { label: "Turned off", text: "The extension is installed but turned off.", allow: "Allow" };
    case "extensionsOff":
      return { label: "Turned off", text: "All extensions are turned off in GNOME. Turn them on in the Extensions app to use the Apps panel.", allow: null };
    case "unsupportedShell":
      return { label: "Not supported", text: status.detail ?? "This GNOME version is not supported.", allow: null };
    case "error":
      return { label: "Error", text: status.detail ?? "The extension could not be checked.", allow: "Allow" };
    default:
      return null;
  }
}
