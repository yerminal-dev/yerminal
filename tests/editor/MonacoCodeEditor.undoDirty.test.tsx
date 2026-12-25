vi.unmock("../../src/features/editor/MonacoCodeEditor");
import { act, cleanup } from "@testing-library/react";
import type { editor } from "monaco-editor/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The real Monaco widget and model run here: the order of their change events during undo and redo is what matters.
vi.mock("../../src/features/editor/monacoRuntime", () => ({
  loadMonaco: async () => ({ monaco: await import("monaco-editor/editor"), languages: { ensure: async () => "plaintext", setEnabled: () => undefined } }),
}));
import { getEditorTabVersion, isEditorTabModelDirty, markEditorTabSaved, subscribeEditorTabDirty } from "../../src/features/editor/editorModelStore";
import { mountRealEditor, stubBrowserForMonaco } from "./realMonaco";

const TAB = "undo-dirty-tab";
let shownDirty = false;
let unsubscribe = () => {};

beforeEach(() => {
  stubBrowserForMonaco();
  shownDirty = false;
  unsubscribe = subscribeEditorTabDirty((tabId, dirty) => { if (tabId === TAB) shownDirty = dirty; });
});
afterEach(() => { cleanup(); unsubscribe(); vi.unstubAllGlobals(); });

function type(model: editor.ITextModel, text: string) {
  act(() => {
    model.pushStackElement();
    const { lineNumber, column } = model.getPositionAt(model.getValueLength());
    model.pushEditOperations([], [{ range: { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column }, text }], () => null);
    model.pushStackElement();
  });
}
const save = () => act(() => markEditorTabSaved(TAB, getEditorTabVersion(TAB)!));

describe("dirty mark after undo and redo", () => {
  it("follows the saved state through type, save, undo and redo", async () => {
    const model = await mountRealEditor(TAB, "a");
    type(model, "b");
    expect(shownDirty).toBe(true);
    save();
    expect(shownDirty).toBe(false);
    act(() => { void model.undo(); });
    expect(model.getValue()).toBe("a");
    expect(shownDirty).toBe(true);
    act(() => { void model.redo(); });
    expect(model.getValue()).toBe("ab");
    expect(isEditorTabModelDirty(TAB)).toBe(false);
    expect(shownDirty).toBe(false);
  }, 30_000);

  it("clears when an undo returns to the saved text", async () => {
    const model = await mountRealEditor(TAB, "a");
    type(model, "b");
    save();
    type(model, "c");
    expect(shownDirty).toBe(true);
    act(() => { void model.undo(); });
    expect(model.getValue()).toBe("ab");
    expect(isEditorTabModelDirty(TAB)).toBe(false);
    expect(shownDirty).toBe(false);
  }, 30_000);
});
