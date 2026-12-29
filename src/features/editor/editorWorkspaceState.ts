import type { EditorFileTab, EditorGroupState } from "./CodeWorkspace";
import { isEditorTabModelDirty } from "./editorModelStore";

export type EditorWorkspaceState = { tabs: EditorFileTab[]; groups: EditorGroupState[]; activeGroupId: string };
export const DEFAULT_EDITOR_GROUP_ID = "editor-group-default";
export function createEmptyEditorWorkspaceState(): EditorWorkspaceState {
  return { tabs: [], groups: [{ id: DEFAULT_EDITOR_GROUP_ID, name: "Editor 1", tabIds: [], activeTabId: null }], activeGroupId: DEFAULT_EDITOR_GROUP_ID };
}

export function editorOperationKey(workspaceId: string, tabId: string): string {
  return JSON.stringify([workspaceId, tabId]);
}

/** Drops tabs from the workspace and moves each affected group's active tab to the nearest remaining neighbour. Empty groups stay. */
export function withoutEditorTabs(workspace: EditorWorkspaceState, removedIds: Set<string>): EditorWorkspaceState {
  const groups = workspace.groups.map((group) => {
    if (!group.tabIds.some((id) => removedIds.has(id))) return group;
    const tabIds = group.tabIds.filter((id) => !removedIds.has(id));
    const activeIndex = group.activeTabId ? group.tabIds.indexOf(group.activeTabId) : -1;
    const activeTabId = group.activeTabId && removedIds.has(group.activeTabId)
      ? tabIds[Math.min(group.tabIds.slice(0, activeIndex).filter((id) => !removedIds.has(id)).length, tabIds.length - 1)] ?? null
      : group.activeTabId;
    return { ...group, tabIds, activeTabId };
  });
  return { ...workspace, tabs: workspace.tabs.filter((tab) => !removedIds.has(tab.id)), groups };
}

/** Applies a change to one tab. Returns the same object when the tab is gone or the change kept it as it was. */
export function updateEditorTab(workspaces: Record<string, EditorWorkspaceState>, workspaceId: string, tabId: string, change: (tab: EditorFileTab) => EditorFileTab): Record<string, EditorWorkspaceState> {
  const workspace = workspaces[workspaceId];
  const tab = workspace?.tabs.find((item) => item.id === tabId);
  if (!workspace || !tab) return workspaces;
  const next = change(tab);
  if (next === tab) return workspaces;
  return { ...workspaces, [workspaceId]: { ...workspace, tabs: workspace.tabs.map((item) => item.id === tabId ? next : item) } };
}

export function editorResourceKey(path: string): string {
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const key = normalize(path);
  return navigator.userAgent.includes("Windows") ? key.toLowerCase() : key;
}

export function normalizeEditorNewlines(content: string | null): string {
  return (content ?? "").replace(/\r\n/g, "\n");
}

/** Live answer: a tab with a Monaco model is dirty by the model's version, so guards see edits not yet rendered. */
export function isEditorTabUnsaved(tab: EditorFileTab): boolean {
  const modelDirty = isEditorTabModelDirty(tab.id);
  if (modelDirty !== null) return modelDirty;
  return tab.content !== null && normalizeEditorNewlines(tab.content) !== normalizeEditorNewlines(tab.savedContent);
}

export function preserveEditorLineEndings(content: string, original: string): string {
  return original.includes("\r\n") ? content.replace(/\r?\n/g, "\r\n") : content.replace(/\r\n/g, "\n");
}
