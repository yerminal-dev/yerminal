import type { editor } from "monaco-editor/editor";

// The model is the source of truth for content. savedVersion is the Monaco alternative version id that matches the
// last load or save; the tab is dirty while the model's current id differs from it.
type TabModelEntry = { model: editor.ITextModel; viewState: editor.ICodeEditorViewState | null; savedVersion: number; dirty: boolean; replacing: boolean; keepPosition: KeepPosition | null };
/** Runs a content replacement and puts the mounted editor's cursor and scroll position back afterwards. */
type KeepPosition = (replace: () => void) => void;
// Monaco's EndOfLineSequence values (LF = 0, CRLF = 1). The module imports Monaco types only, so the values are spelled out.
const LF_SEQUENCE = 0 as editor.EndOfLineSequence;
const CRLF_SEQUENCE = 1 as editor.EndOfLineSequence;
const tabModels = new Map<string, TabModelEntry>();
type EditListener = (tabId: string) => void;
type DirtyListener = (tabId: string, dirty: boolean) => void;
const editListeners = new Set<EditListener>();
const dirtyListeners = new Set<DirtyListener>();
// Open tab instances per id, keyed by owner (workspace id). Two workspaces can hold tabs with the same id (same
// file), so the model is shared and disposed only when the last owner releases it.
const tabOwners = new Map<string, Set<string>>();

/** Records that one owner (workspace) has this tab open. A second retain of the same instance is a no-op. */
export function retainEditorTab(tabId: string, owner = ""): void {
  const owners = tabOwners.get(tabId) ?? new Set<string>();
  owners.add(owner);
  tabOwners.set(tabId, owners);
}

/** Returns the tab's persistent model, creating it on first use. Models outlive editor instances so switches keep undo history. */
export function acquireEditorTabModel(tabId: string, create: () => editor.ITextModel): editor.ITextModel {
  const existing = tabModels.get(tabId);
  if (existing) return existing.model;
  const model = create();
  // The content the model was created with is the saved state.
  tabModels.set(tabId, { model, viewState: null, savedVersion: model.getAlternativeVersionId(), dirty: false, replacing: false, keepPosition: null });
  return model;
}

/** Current content of the tab's model, or null when the tab has no model. */
export function getEditorTabModelValue(tabId: string): string | null {
  return tabModels.get(tabId)?.model.getValue() ?? null;
}

/** Version id of the tab's model now; pass it to markEditorTabSaved for the content that was written. */
export function getEditorTabVersion(tabId: string): number | null {
  return tabModels.get(tabId)?.model.getAlternativeVersionId() ?? null;
}

/** Null when the tab has no model. */
export function isEditorTabModelDirty(tabId: string): boolean | null {
  const entry = tabModels.get(tabId);
  return entry ? entry.model.getAlternativeVersionId() !== entry.savedVersion : null;
}

/** Called once per content change of a tab's model. Emits dirty listeners only when the dirty state flips. */
export function noteEditorTabEdit(tabId: string): void {
  const entry = tabModels.get(tabId);
  if (!entry) return;
  syncDirty(tabId, entry);
  for (const listener of editListeners) listener(tabId);
}

/** Records that the content at `version` reached disk. Edits made after that version keep the tab dirty. */
export function markEditorTabSaved(tabId: string, version: number): void {
  const entry = tabModels.get(tabId);
  if (!entry) return;
  entry.savedVersion = version;
  syncDirty(tabId, entry);
}

/** The mounted editor registers how to keep its position. Call the returned function when it unmounts. */
export function keepEditorTabPosition(tabId: string, keepPosition: KeepPosition): () => void {
  const entry = tabModels.get(tabId);
  if (!entry) return () => undefined;
  entry.keepPosition = keepPosition;
  return () => { if (entry.keepPosition === keepPosition) entry.keepPosition = null; };
}

/**
 * Replaces the text with the version on disk and marks it saved. Only the changed span is edited, and as one undo step,
 * so the undo history stays and the replaced text can be brought back. No-op when the tab has no model yet.
 */
export function replaceEditorTabContent(tabId: string, content: string): void {
  const entry = tabModels.get(tabId);
  if (!entry) return;
  const { model } = entry;
  const before = model.getValue();
  // A one-line model has no line break to tell its ending, so it would take the system's default. Take the ending the
  // content itself uses instead; a model with line breaks keeps its own.
  const firstBreak = /\r\n|\r|\n/.exec(content)?.[0];
  const eol = model.getLineCount() === 1 && firstBreak ? (firstBreak === "\r\n" ? "\r\n" : "\n") : model.getEOL();
  const after = content.replace(/^\uFEFF/, "").replace(/\r\n|\r|\n/g, eol);
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  if (start > 0 && isHighSurrogate(before, start - 1)) start -= 1;
  let tail = 0;
  while (tail < shortest - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  if (tail > 0 && isHighSurrogate(before, before.length - tail - 1)) tail -= 1;
  const from = model.getPositionAt(start);
  const to = model.getPositionAt(before.length - tail);
  const replace = () => {
    // Setting the ending of a one-line model is not an edit of the text, so it is not undone and not reported as one.
    if (model.getEOL() !== eol) model.setEOL(eol === "\r\n" ? CRLF_SEQUENCE : LF_SEQUENCE);
    model.pushStackElement();
    model.pushEditOperations([], [{ range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column }, text: after.slice(start, after.length - tail) }], () => null);
    model.pushStackElement();
  };
  // Without this the dirty mark would flash on and off, because the edit itself looks like typing.
  entry.replacing = true;
  try {
    if (entry.keepPosition) entry.keepPosition(replace);
    else replace();
  } finally {
    entry.replacing = false;
  }
  entry.savedVersion = model.getAlternativeVersionId();
  syncDirty(tabId, entry);
}

function isHighSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff;
}

function syncDirty(tabId: string, entry: TabModelEntry): void {
  if (entry.replacing) return;
  const dirty = entry.model.getAlternativeVersionId() !== entry.savedVersion;
  if (dirty === entry.dirty) return;
  entry.dirty = dirty;
  for (const listener of dirtyListeners) listener(tabId, dirty);
}

export function subscribeEditorTabEdits(listener: EditListener): () => void {
  editListeners.add(listener);
  return () => { editListeners.delete(listener); };
}

export function subscribeEditorTabDirty(listener: DirtyListener): () => void {
  dirtyListeners.add(listener);
  return () => { dirtyListeners.delete(listener); };
}

export function getEditorTabViewState(tabId: string): editor.ICodeEditorViewState | null {
  return tabModels.get(tabId)?.viewState ?? null;
}

/** Ignored when the tab has no model (already closed), so a late editor teardown cannot resurrect it. */
export function setEditorTabViewState(tabId: string, viewState: editor.ICodeEditorViewState | null): void {
  const entry = tabModels.get(tabId);
  if (entry) entry.viewState = viewState;
}

/** Drops one owner's instance; the model is disposed when no owner remains. Releasing with no owners disposes at once. */
export function releaseEditorTabModel(tabId: string, owner = ""): void {
  const owners = tabOwners.get(tabId);
  if (owners) {
    owners.delete(owner);
    if (owners.size > 0) return;
    tabOwners.delete(tabId);
  }
  discardEditorTabModel(tabId);
}

/** Disposes the model regardless of references, for a model whose editor could not be created. */
export function discardEditorTabModel(tabId: string): void {
  const entry = tabModels.get(tabId);
  if (!entry) return;
  tabModels.delete(tabId);
  entry.model.dispose();
}

/** Disposes every model and forgets every owner. Test isolation only: the app releases each model when its tab closes. */
export function disposeAllEditorTabModelsForTests(): void {
  for (const tabId of [...tabModels.keys()]) discardEditorTabModel(tabId);
  tabOwners.clear();
}

/** Line count of the tab's model, or null when the tab has no model. */
export function getEditorTabLineCount(tabId: string): number | null {
  return tabModels.get(tabId)?.model.getLineCount() ?? null;
}
