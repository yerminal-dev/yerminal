import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { EditorFileTab } from "./CodeWorkspace";
import { describeSaveError, isMissingOnDiskError, readEditorFile } from "./editorFileWrites";
import { getEditorTabModelValue, getEditorTabVersion, markEditorTabSaved, replaceEditorTabContent, subscribeEditorTabDirty } from "./editorModelStore";
import { editorOperationKey, editorResourceKey, isEditorTabUnsaved, normalizeEditorNewlines, updateEditorTab, type EditorWorkspaceState } from "./editorWorkspaceState";

const CHECK_DELAY_MS = 250;

type Args = {
  editorWorkspacesRef: RefObject<Record<string, EditorWorkspaceState>>;
  setEditorWorkspaces: Dispatch<SetStateAction<Record<string, EditorWorkspaceState>>>;
  /** Every load and save takes a new id here, so a check can tell that one ran while it was reading. */
  editorOperationIdsRef: RefObject<Map<string, number>>;
  savingEditorFilesRef: RefObject<Set<string>>;
};
type OpenFile = { workspaceId: string; tab: EditorFileTab };

/** Tabs that show an editable file from disk. Diffs, commit snapshots and image previews are never compared. */
function openDiskFiles(workspaces: Record<string, EditorWorkspaceState>): OpenFile[] {
  return Object.entries(workspaces).flatMap(([workspaceId, workspace]) => workspace.tabs
    .filter((tab) => tab.status === "ready" && !tab.sourceCommitId && tab.view !== "diff" && tab.view !== "image" && tab.savedContent !== null)
    .map((tab) => ({ workspaceId, tab })));
}

/** True when the file itself or one of its parent folders is in the changed set. */
export function isPathAffected(path: string, changedKeys: ReadonlySet<string>): boolean {
  for (let key = editorResourceKey(path); key;) {
    if (changedKeys.has(key)) return true;
    const slash = key.lastIndexOf("/");
    if (slash <= 0) return false;
    key = key.slice(0, slash);
  }
  return false;
}

/**
 * Compares open files with the disk when the watcher reports them and whenever the window gets focus (watcher events can
 * be missed). A tab without unsaved edits follows the disk; a tab with unsaved edits is only marked, so the user decides.
 * A deleted file keeps its text in the tab, which is marked until the file is back or saved again.
 * The comparison is by content, so the app's own saves never count as an outside change.
 */
export function useEditorExternalChanges({ editorWorkspacesRef, setEditorWorkspaces, editorOperationIdsRef, savingEditorFilesRef }: Args) {
  // Checks run one after another: an older read must never be applied after a newer one.
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const applyDiskContent = useCallback(({ workspaceId, tab }: OpenFile, disk: string, force: boolean) => {
    const update = (change: (item: EditorFileTab) => EditorFileTab) => setEditorWorkspaces((current) => updateEditorTab(current, workspaceId, tab.id, change));
    const adopt = () => update((item) => ({ ...item, content: disk, savedContent: disk, diskState: undefined, lineEndingSample: undefined, saveError: null }));
    if (!force && disk === tab.savedContent) {
      update((item) => item.diskState && item.savedContent === disk ? { ...item, diskState: undefined, saveError: null } : item);
      return;
    }
    const current = getEditorTabModelValue(tab.id) ?? tab.content;
    if (normalizeEditorNewlines(current) === normalizeEditorNewlines(disk)) {
      const version = getEditorTabVersion(tab.id);
      if (version !== null) markEditorTabSaved(tab.id, version);
      adopt();
      return;
    }
    if (force || !isEditorTabUnsaved(tab)) {
      replaceEditorTabContent(tab.id, disk);
      adopt();
      return;
    }
    // The tab state may be newer than the snapshot this check started from, so the last comparison is made there.
    update((item) => item.savedContent === disk ? item : item.diskState === "changed" ? item : { ...item, diskState: "changed" });
  }, [setEditorWorkspaces]);

  const checkFile = useCallback(async (key: string, forcedTabId?: string) => {
    const sameFile = () => openDiskFiles(editorWorkspacesRef.current).filter(({ tab }) => editorResourceKey(tab.path) === key);
    const before = sameFile();
    if (before.length === 0 || savingEditorFilesRef.current.has(key)) return;
    const operationOf = ({ workspaceId, tab }: OpenFile) => editorOperationIdsRef.current.get(editorOperationKey(workspaceId, tab.id));
    const operations = new Map(before.map((file) => [editorOperationKey(file.workspaceId, file.tab.id), operationOf(file)]));
    let disk: string | null = null;
    let failure: unknown = null;
    try {
      disk = await readEditorFile(before[0].tab.root, before[0].tab.path);
    } catch (reason) {
      failure = reason;
    }
    if (savingEditorFilesRef.current.has(key)) return;
    for (const file of sameFile()) {
      const operationKey = editorOperationKey(file.workspaceId, file.tab.id);
      // A load or save that ran meanwhile already compared the disk itself.
      if (!operations.has(operationKey) || operations.get(operationKey) !== operationOf(file)) continue;
      const forced = file.tab.id === forcedTabId;
      if (disk !== null) applyDiskContent(file, disk, forced);
      else if (isMissingOnDiskError(failure)) setEditorWorkspaces((current) => updateEditorTab(current, file.workspaceId, file.tab.id, (item) => item.diskState === "deleted" ? item : { ...item, diskState: "deleted" }));
      else if (forced) setEditorWorkspaces((current) => updateEditorTab(current, file.workspaceId, file.tab.id, (item) => ({ ...item, saveError: describeSaveError(failure) })));
    }
  }, [applyDiskContent, editorOperationIdsRef, editorWorkspacesRef, savingEditorFilesRef, setEditorWorkspaces]);

  const enqueue = useCallback((key: string, forcedTabId?: string) => {
    const next = queueRef.current.then(() => checkFile(key, forcedTabId)).catch(() => undefined);
    queueRef.current = next;
    return next;
  }, [checkFile]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let changedKeys = new Set<string>();
    const unlisteners: Array<() => void> = [];
    const checkOpenFiles = (isAffected: (path: string) => boolean) => {
      const keys = new Set(openDiskFiles(editorWorkspacesRef.current).filter(({ tab }) => isAffected(tab.path)).map(({ tab }) => editorResourceKey(tab.path)));
      for (const key of keys) void enqueue(key);
    };
    const register = async (subscribe: () => Promise<() => void>) => {
      try {
        const unlisten = await subscribe();
        if (cancelled) unlisten();
        else unlisteners.push(unlisten);
      } catch {
        // Best effort: a save still compares the disk before it writes.
      }
    };
    void register(() => listen<string[]>("workspace-fs-changed", (event) => {
      if (cancelled || !Array.isArray(event.payload)) return;
      for (const path of event.payload) changedKeys.add(editorResourceKey(path));
      clearTimeout(timer);
      timer = setTimeout(() => {
        const batch = changedKeys;
        changedKeys = new Set();
        checkOpenFiles((path) => isPathAffected(path, batch));
      }, CHECK_DELAY_MS);
    }));
    void register(async () => getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused && !cancelled) checkOpenFiles(() => true);
    }));
    // Undoing every edit of a marked tab leaves nothing to lose, so it may follow the disk again.
    unlisteners.push(subscribeEditorTabDirty((tabId, dirty) => {
      if (dirty) return;
      const marked = openDiskFiles(editorWorkspacesRef.current).find(({ tab }) => tab.id === tabId && tab.diskState === "changed");
      if (marked) void enqueue(editorResourceKey(marked.tab.path));
    }));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [editorWorkspacesRef, enqueue]);

  /** Replaces the tab's text with the disk version. The user's choice; undo still brings the edits back. */
  const reloadEditorFile = useCallback(async (tabId: string) => {
    const file = openDiskFiles(editorWorkspacesRef.current).find(({ tab }) => tab.id === tabId);
    if (file) await enqueue(editorResourceKey(file.tab.path), tabId);
  }, [editorWorkspacesRef, enqueue]);

  return { reloadEditorFile };
}
