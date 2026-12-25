vi.unmock("../../src/features/editor/MonacoCodeEditor");
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { editor } from "monaco-editor/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The real Monaco widget and model run here: the order of their change events during undo and redo is what matters.
vi.mock("../../src/features/editor/monacoRuntime", () => ({
  loadMonaco: async () => ({ monaco: await import("monaco-editor/editor"), languages: { ensure: async () => "plaintext", setEnabled: () => undefined } }),
}));
import { MonacoCodeEditor } from "../../src/features/editor/MonacoCodeEditor";
import { acquireEditorTabModel, getEditorTabVersion, isEditorTabModelDirty, markEditorTabSaved, subscribeEditorTabDirty } from "../../src/features/editor/editorModelStore";

const TAB = "undo-dirty-tab";
let shownDirty = false;
let unsubscribe = () => {};

beforeEach(() => {
  // jsdom has no canvas and no matchMedia; Monaco only paints with the first and watches the pixel ratio with the second.
  const context = new Proxy({}, { get: (_target, key) => key === "measureText" ? () => ({ width: 8 }) : key === "createImageData" || key === "getImageData" ? (width: number, height: number) => new ImageData(new Uint8ClampedArray(Math.max(4, width * height * 4)), width, height) : () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
  shownDirty = false;
  unsubscribe = subscribeEditorTabDirty((tabId, dirty) => { if (tabId === TAB) shownDirty = dirty; });
});
afterEach(() => { cleanup(); unsubscribe(); vi.unstubAllGlobals(); });

async function mountEditor(): Promise<editor.ITextModel> {
  const view = render(<MonacoCodeEditor id={TAB} path="/repo/a.txt" name="a.txt" value="a" readOnly={false} enabledLanguages={[]} fontFamily="monospace" fontSize={13} minimap={false} theme="obsidian" onSave={() => {}} />);
  await waitFor(() => expect(view.container.querySelector(".monaco-editor")).not.toBeNull(), { timeout: 20_000 });
  return acquireEditorTabModel(TAB, () => { throw new Error("the editor created no model"); });
}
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
    const model = await mountEditor();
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
    const model = await mountEditor();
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
