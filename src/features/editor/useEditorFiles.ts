import { useCallback, useEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { DiffVersions } from "../git/diffEditorModel";
import type { CommitFileChange, CommitInfo } from "../git/gitTypes";
import type { AppSettings } from "../settings/SettingsDialog";
import type { ToolId } from "../workspace/toolDefinitions";
import type { TerminalWorkspace } from "../terminal/terminalTypes";
import type { EditorFileTab } from "./CodeWorkspace";
import { describeSaveError, EmptyFileLeftError, isChangedOnDiskError, isMissingOnDiskError, writeEditorFile } from "./editorFileWrites";
import { useEditorExternalChanges } from "./useEditorExternalChanges";
import { getEditorTabModelValue, getEditorTabVersion, markEditorTabSaved, releaseEditorTabModel, retainEditorTab, subscribeEditorTabDirty, subscribeEditorTabEdits } from "./editorModelStore";
import { detectEditorLanguage } from "./editorLanguages";
import { isImagePath } from "./imageFiles";
import { disposeTypeScriptTabSync, syncOpenTypeScriptTabs } from "./monacoRuntime";
import { createEmptyEditorWorkspaceState, editorOperationKey, editorResourceKey, isEditorTabUnsaved, preserveEditorLineEndings, updateEditorTab, withoutEditorTabs, type EditorWorkspaceState } from "./editorWorkspaceState";

const WORKSPACE_FILE_PREVIEW_LIMIT = 1024 * 1024;
const AUTO_SAVE_DELAY_MS = 1000;
type EditorSnapshot = { shortId: string; message: string; changeKind: string; author: string; timestamp: number };
type EditorFileRequest = { diffSummary?: string; id: string; root: string; path: string; name: string; size?: number; sourceCommitId?: string; sourceLabel?: string; snapshot?: EditorSnapshot; view?: "text" | "diff" | "image"; diffStaged?: boolean };

/** `overwrite`: the user chose to replace the version on disk. `auto`: a timer save, which never decides a conflict. */
type SaveOptions = { overwrite?: boolean; auto?: boolean };

type UseEditorFilesArgs = {
  activeTerminalWorkspace: TerminalWorkspace | undefined;
  editorWorkspaces: Record<string, EditorWorkspaceState>;
  setEditorWorkspaces: Dispatch<SetStateAction<Record<string, EditorWorkspaceState>>>;
  editorOperationIdsRef: RefObject<Map<string, number>>;
  settings: AppSettings;
  repoPath: string;
  setActiveMainView: Dispatch<SetStateAction<"code" | "terminals">>;
  setActiveTool: Dispatch<SetStateAction<ToolId>>;
  showToast?: (message: string) => void;
};

export function useEditorFiles({ activeTerminalWorkspace, editorWorkspaces, setEditorWorkspaces, editorOperationIdsRef, settings, repoPath, setActiveMainView, setActiveTool, showToast }: UseEditorFilesArgs) {
  const nextEditorOperationIdRef = useRef(0);
  const savingEditorFilesRef = useRef(new Set<string>());
  const pendingEditorSavesRef = useRef(new Map<string, Promise<unknown>>());
  // One pending auto-save per open tab instance. Edits only reset these timers; no React state changes per keystroke.
  const autoSaveTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const editorWorkspacesRef = useRef(editorWorkspaces);
  editorWorkspacesRef.current = editorWorkspaces;
  const { reloadEditorFile } = useEditorExternalChanges({ editorWorkspacesRef, setEditorWorkspaces, editorOperationIdsRef, savingEditorFilesRef });
  const openEditorFile = useCallback(async (request: EditorFileRequest, targetWorkspaceId?: string) => {
    const workspaceId = targetWorkspaceId ?? activeTerminalWorkspace?.id;
    if (!workspaceId) return;
    const tabId = request.id;
    const operationKey = editorOperationKey(workspaceId, tabId);
    const resourceKey = editorResourceKey(request.path);
    setActiveMainView("code");
    setActiveTool((tool) => (tool === "terminal" ? "explorer" : tool));
    const workspace = editorWorkspaces[workspaceId] ?? createEmptyEditorWorkspaceState();
    const existing = workspace.tabs.find((tab) => tab.id === tabId);
    const isDiffRequest = request.view === "diff";
    // Images open as a read-only preview unless the source was asked for (SVG) or the tab already shows it.
    const view = request.view ?? existing?.view ?? (!request.sourceCommitId && isImagePath(request.path) ? "image" : undefined);
    const switchesToSource = request.view === "text" && existing?.view === "image";
    // Diff tabs reload on every open so the patch never goes stale.
    const shouldLoad = !existing || existing.status === "error" || switchesToSource || (isDiffRequest && existing.view === "diff");
    if (!existing) retainEditorTab(tabId, workspaceId);
    const operationId = shouldLoad ? ++nextEditorOperationIdRef.current : null;
    if (operationId !== null) editorOperationIdsRef.current.set(operationKey, operationId);
    setEditorWorkspaces((current) => {
      const currentWorkspace = current[workspaceId] ?? workspace;
      const currentTab = currentWorkspace.tabs.find((tab) => tab.id === tabId);
      const currentGroup = currentWorkspace.groups.find((group) => group.tabIds.includes(tabId));
      const targetGroupId = currentGroup?.id ?? currentWorkspace.activeGroupId;
      const groups = currentWorkspace.groups.map((group) => {
        if (group.id !== targetGroupId) return group;
        return {
          ...group,
          tabIds: currentTab ? group.tabIds : [...group.tabIds, tabId],
          activeTabId: tabId,
        };
      });
      const tabs = currentTab
        ? currentWorkspace.tabs.map((tab) => tab.id === tabId && (tab.status === "error" || switchesToSource || (isDiffRequest && tab.view === "diff")) ? { ...tab, view, status: "loading" as const, error: null } : tab)
        : [...currentWorkspace.tabs, { id: tabId, root: request.root, path: request.path, name: request.name, status: "loading" as const, content: null, savedContent: null, error: null, sourceLabel: request.sourceLabel ?? null, sourceCommitId: request.sourceCommitId ?? null, snapshot: request.snapshot ?? null, view, diffStaged: request.diffStaged ?? null, diffSummary: request.diffSummary ?? null, isSaving: false, saveError: null }];
      return { ...current, [workspaceId]: { ...currentWorkspace, tabs, groups, activeGroupId: targetGroupId } };
    });
    if (!shouldLoad || operationId === null) return;

    const isCurrentOperation = () => editorOperationIdsRef.current.get(operationKey) === operationId;
    const updateTab = (update: (tab: EditorFileTab) => EditorFileTab) => {
      if (!isCurrentOperation()) return;
      setEditorWorkspaces((current) => {
      const workspace = current[workspaceId];
      if (!workspace) return current;
      return { ...current, [workspaceId]: { ...workspace, tabs: workspace.tabs.map((tab) => tab.id === tabId ? update(tab) : tab) } };
      });
    };

    // The preview component reads the bytes itself; the tab holds no content, so it is never dirty or saved.
    if (view === "image") {
      updateTab((tab) => ({ ...tab, status: "ready", error: null }));
      return;
    }

    if (request.size !== undefined && request.size > WORKSPACE_FILE_PREVIEW_LIMIT) {
      updateTab((tab) => ({ ...tab, status: "error", error: "This file exceeds the 1 MiB preview limit." }));
      return;
    }
    if (!isTauri()) {
      updateTab((tab) => ({ ...tab, status: "error", error: "File preview is available in the desktop app." }));
      return;
    }

    if (request.view === "diff") {
      try {
        const patchRequest = request.sourceCommitId
          ? invoke<string>("git_commit_file_diff", { path: request.root, commitId: request.sourceCommitId, filePath: request.path })
          : invoke<string>("git_diff", { path: request.root, filePath: request.path, staged: request.diffStaged });
        // Full texts feed the Monaco diff; if they cannot be read the tab keeps the patch view.
        const versionsRequest = request.sourceCommitId
          ? invoke<DiffVersions>("git_commit_file_versions", { path: request.root, commitId: request.sourceCommitId, filePath: request.path })
          : invoke<DiffVersions>("git_diff_versions", { path: request.root, filePath: request.path, staged: request.diffStaged === true });
        const [diff, versions] = await Promise.all([patchRequest, versionsRequest.catch((): null => null)]);
        if (!isCurrentOperation()) return;
        if (diff.length > WORKSPACE_FILE_PREVIEW_LIMIT) {
          updateTab((tab) => ({ ...tab, status: "error", error: "This diff exceeds the 1 MiB preview limit." }));
          return;
        }
        updateTab((tab) => request.sourceCommitId
          ? ({ ...tab, status: "ready", content: diff, savedContent: diff, diffVersions: versions, sourceLabel: request.sourceLabel ?? "Commit changes", sourceCommitId: request.sourceCommitId, snapshot: request.snapshot ?? null, saveError: null })
          : ({ ...tab, status: "ready", content: diff, savedContent: diff, diffVersions: versions, sourceLabel: request.diffStaged ? "Index snapshot" : "Working tree snapshot", sourceCommitId: null, snapshot: null, saveError: null }));
      } catch (reason) {
        // The backend reports an oversized patch as a raw "too large" error; show the same state as the length check.
        const message = String(reason);
        const error = message.toLowerCase().includes("too large") ? "This diff exceeds the 1 MiB preview limit." : message;
        updateTab((tab) => ({ ...tab, status: "error", error }));
      }
      return;
    }

    try {
      const pendingSave = pendingEditorSavesRef.current.get(resourceKey);
      if (pendingSave) await pendingSave.catch(() => undefined);
      if (!isCurrentOperation()) return;
      const result = request.sourceCommitId
        ? await invoke<{ content: string; sourceLabel: string }>("git_commit_file_content", { path: request.root, commitId: request.sourceCommitId, filePath: request.path })
        : { content: await invoke<string>("read_workspace_text_file", { root: request.root, path: request.path }), sourceLabel: "Workspace file" };
      updateTab((tab) => ({ ...tab, status: "ready", content: result.content, savedContent: result.content, sourceLabel: result.sourceLabel, sourceCommitId: request.sourceCommitId ?? null, snapshot: request.snapshot ?? null, saveError: null }));
    } catch (reason) {
      const message = String(reason);
      const normalized = message.toLowerCase();
      const error = normalized.includes("binary")
        ? "Binary file preview is unavailable."
        : normalized.includes("utf-8")
          ? "This file isn't UTF-8 text and can't be previewed."
          : normalized.includes("too large")
            ? "This file exceeds the 1 MiB preview limit."
            : isMissingOnDiskError(reason)
              ? "This file no longer exists on disk."
              : message;
      updateTab((tab) => ({ ...tab, status: "error", error }));
    }
  }, [activeTerminalWorkspace?.id, editorWorkspaces]);
  const openCommitFileInEditor = useCallback((commit: CommitInfo, file: CommitFileChange, root: string = repoPath) => {
    void openEditorFile({ id: `commitdiff:${root}:${commit.id}:${file.path}`, view: "diff", root, path: file.path, name: file.path.split(/[\\/]/).pop() ?? file.path, sourceCommitId: commit.id, sourceLabel: `${commit.shortId} · ${file.kind}`, snapshot: { shortId: commit.shortId, message: commit.message, changeKind: file.kind, author: commit.author, timestamp: commit.timestamp } });
    setActiveMainView("code");
  }, [openEditorFile, repoPath]);
  const saveEditorFile = useCallback(async (tabId: string, targetWorkspaceId?: string, { overwrite = false, auto = false }: SaveOptions = {}) => {
    const workspaceId = targetWorkspaceId ?? activeTerminalWorkspace?.id;
    if (!workspaceId || !isTauri()) return;
    const tab = editorWorkspaces[workspaceId]?.tabs.find((candidate) => candidate.id === tabId);
    if (!tab || tab.status !== "ready" || tab.sourceCommitId || tab.view === "diff" || tab.content === null || tab.savedContent === null) return;
    // The Monaco model owns the content and the dirty state; React state holds the last loaded or saved snapshot.
    if (!isEditorTabUnsaved(tab) && !overwrite && tab.diskState !== "deleted") return;
    // While the disk holds another version only the user decides; auto-save must not repeat the refused write.
    if (auto && tab.diskState) return;
    const content = getEditorTabModelValue(tabId) ?? tab.content;
    const savedVersion = getEditorTabVersion(tabId);

    const operationKey = editorOperationKey(workspaceId, tabId);
    const resourceKey = editorResourceKey(tab.path);
    if (savingEditorFilesRef.current.has(resourceKey)) return;
    const operationId = ++nextEditorOperationIdRef.current;
    editorOperationIdsRef.current.set(operationKey, operationId);
    savingEditorFilesRef.current.add(resourceKey);
    const contentToSave = preserveEditorLineEndings(content, tab.lineEndingSample ?? tab.savedContent);
    const expectedContent = tab.savedContent;
    const isCurrentOperation = () => editorOperationIdsRef.current.get(operationKey) === operationId;
    setEditorWorkspaces((current) => {
      const workspace = current[workspaceId];
      if (!workspace) return current;
      return { ...current, [workspaceId]: { ...workspace, tabs: workspace.tabs.map((item) => item.id === tabId ? { ...item, isSaving: true, saveError: null } : item) } };
    });

    let pendingSave: Promise<boolean> | null = null;
    try {
      pendingSave = writeEditorFile({ root: tab.root, path: tab.path, content: contentToSave, expectedContent, overwrite, recreate: !auto });
      pendingEditorSavesRef.current.set(resourceKey, pendingSave);
      const recreated = await pendingSave;
      if (recreated) showToast?.(`Created ${tab.name} again`);
      if (!isCurrentOperation()) return;
      // Edits made while the write was in flight keep the tab dirty: the mark is the version that was written.
      if (savedVersion !== null) markEditorTabSaved(tabId, savedVersion);
      setEditorWorkspaces((current) => {
        const workspace = current[workspaceId];
        if (!workspace) return current;
        return {
          ...current,
          [workspaceId]: {
            ...workspace,
            tabs: workspace.tabs.map((item) => item.id === tabId ? { ...item, savedContent: contentToSave, isSaving: false, saveError: null, diskState: undefined, lineEndingSample: undefined } : item),
          },
        };
      });
    } catch (reason) {
      if (!isCurrentOperation()) return;
      // A conflict is not an error text: the tab keeps its edits and offers Reload and Overwrite.
      const conflict = isChangedOnDiskError(reason);
      const missing = isMissingOnDiskError(reason);
      // The disk now holds the empty file this save created: the text here counts as an unsaved edit of it.
      const emptyFileLeft = reason instanceof EmptyFileLeftError;
      if (emptyFileLeft) markEditorTabSaved(tabId, -1);
      setEditorWorkspaces((current) => updateEditorTab(current, workspaceId, tabId, (item) => {
        if (conflict) return { ...item, isSaving: false, saveError: null, diskState: "changed" };
        if (missing) return { ...item, isSaving: false, saveError: auto ? null : describeSaveError(reason), diskState: "deleted" };
        return { ...item, isSaving: false, saveError: describeSaveError(reason), ...(emptyFileLeft ? { savedContent: "", diskState: undefined, lineEndingSample: contentToSave } : {}) };
      }));
    } finally {
      savingEditorFilesRef.current.delete(resourceKey);
      if (pendingSave && pendingEditorSavesRef.current.get(resourceKey) === pendingSave) {
        pendingEditorSavesRef.current.delete(resourceKey);
      }
    }
  }, [activeTerminalWorkspace?.id, editorWorkspaces, showToast]);
  const saveEditorFileRef = useRef(saveEditorFile);
  saveEditorFileRef.current = saveEditorFile;
  // Restarts the tab's 1-second quiet period. An in-flight save for the same file defers the attempt by another period.
  const scheduleAutoSave = useCallback((workspaceId: string, tabId: string) => {
    const timers = autoSaveTimersRef.current;
    const key = editorOperationKey(workspaceId, tabId);
    const pending = timers.get(key);
    if (pending) clearTimeout(pending);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      const tab = editorWorkspacesRef.current[workspaceId]?.tabs.find((item) => item.id === tabId);
      if (!tab) return;
      if (savingEditorFilesRef.current.has(editorResourceKey(tab.path))) {
        scheduleAutoSave(workspaceId, tabId);
        return;
      }
      void saveEditorFileRef.current(tabId, workspaceId, { auto: true });
    }, AUTO_SAVE_DELAY_MS));
  }, []);
  useEffect(() => {
    const timers = autoSaveTimersRef.current;
    if (!settings.autoSave || !isTauri()) return;
    const unsubscribe = subscribeEditorTabEdits((tabId) => {
      for (const [workspaceId, workspace] of Object.entries(editorWorkspacesRef.current)) {
        if (workspace.tabs.some((tab) => tab.id === tabId)) scheduleAutoSave(workspaceId, tabId);
      }
    });
    return () => {
      unsubscribe();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [settings.autoSave, scheduleAutoSave]);
  // Mirrors each dirty flip into the tab for rendering. Fires once per flip, never per keystroke.
  useEffect(() => subscribeEditorTabDirty((tabId, dirty) => {
    setEditorWorkspaces((current) => {
      let changed = false;
      const next: Record<string, EditorWorkspaceState> = {};
      for (const [workspaceId, workspace] of Object.entries(current)) {
        if (!workspace.tabs.some((tab) => tab.id === tabId && tab.dirty !== dirty)) {
          next[workspaceId] = workspace;
          continue;
        }
        changed = true;
        next[workspaceId] = { ...workspace, tabs: workspace.tabs.map((tab) => tab.id === tabId ? { ...tab, dirty } : tab) };
      }
      return changed ? next : current;
    });
  }), [setEditorWorkspaces]);
  useEffect(() => {
    // Diff tabs and non-TS tabs never need the TypeScript worker.
    const openTypeScriptTabs = new Set<string>();
    for (const workspace of Object.values(editorWorkspaces)) {
      for (const tab of workspace.tabs) {
        if (tab.view === "diff" || tab.sourceCommitId) continue;
        const language = detectEditorLanguage(tab.path).id;
        if (language === "typescript" || language === "javascript") openTypeScriptTabs.add(tab.id);
      }
    }
    syncOpenTypeScriptTabs(openTypeScriptTabs);
  }, [editorWorkspaces]);
  // Separate from the sync effect: its cleanup runs on every workspace change, which must not cancel a pending release.
  useEffect(() => disposeTypeScriptTabSync, []);
  const hasUnsavedEditorTabs = useMemo(
    () => Object.values(editorWorkspaces).some((workspace) => workspace.tabs.some((tab) => tab.isSaving || isEditorTabUnsaved(tab))),
    [editorWorkspaces],
  );

  useEffect(() => {
    if (!hasUnsavedEditorTabs) return;
    const blockUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Legacy browsers only show the prompt when returnValue is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", blockUnload);
    return () => window.removeEventListener("beforeunload", blockUnload);
  }, [hasUnsavedEditorTabs]);
  const closeEditorTab = useCallback(async (tabId: string) => {
    const workspaceId = activeTerminalWorkspace?.id;
    if (!workspaceId) return;
    const tab = editorWorkspaces[workspaceId]?.tabs.find((item) => item.id === tabId);
    const name = tab?.name ?? "this file";
    // A tab whose write is still in flight may look clean while the disk is about to change.
    const prompt = tab?.isSaving
      ? `${name} is still saving. Close it anyway? The save will finish in the background.`
      : tab && isEditorTabUnsaved(tab) ? `Discard unsaved changes to ${name}?` : null;
    if (prompt && !(await window.confirm(prompt))) return;
    const operationKey = editorOperationKey(workspaceId, tabId);
    editorOperationIdsRef.current.delete(operationKey);
    const pendingAutoSave = autoSaveTimersRef.current.get(operationKey);
    if (pendingAutoSave) clearTimeout(pendingAutoSave);
    autoSaveTimersRef.current.delete(operationKey);
    releaseEditorTabModel(tabId, workspaceId);
    setEditorWorkspaces((current) => {
      const workspace = current[workspaceId];
      if (!workspace) return current;
      return { ...current, [workspaceId]: withoutEditorTabs(workspace, new Set([tabId])) };
    });
  }, [activeTerminalWorkspace?.id, editorWorkspaces]);

  return { openEditorFile, openCommitFileInEditor, saveEditorFile, reloadEditorFile, closeEditorTab, editorWorkspacesRef };
}
