vi.unmock("../../src/features/editor/MonacoCodeEditor");
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/features/editor/monacoRuntime", () => ({
  loadMonaco: async () => ({ monaco: await import("monaco-editor/editor"), languages: { ensure: async () => "plaintext", setEnabled: () => undefined } }),
}));
import { isEditorTabModelDirty, replaceEditorTabContent, subscribeEditorTabDirty } from "../../src/features/editor/editorModelStore";
import { isPathAffected } from "../../src/features/editor/useEditorExternalChanges";
import { mountRealEditor, stubBrowserForMonaco } from "./realMonaco";

const TAB = "replace-tab";
const numbered = (count: number) => Array.from({ length: count }, (_, index) => "line " + (index + 1)).join("\n");
beforeEach(stubBrowserForMonaco);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function mountedWidget() {
  const monaco = await import("monaco-editor/editor");
  return monaco.editor.getEditors()[0];
}

describe("replacing a tab's text with the disk version", () => {
  it("keeps the cursor and scroll position and never shows the tab as unsaved", async () => {
    const model = await mountRealEditor(TAB, numbered(200));
    const widget = await mountedWidget();
    widget.layout({ width: 400, height: 200 });
    widget.setPosition({ lineNumber: 100, column: 4 });
    widget.setScrollTop(900);
    const scrollTop = widget.getScrollTop();
    expect(scrollTop).toBeGreaterThan(0);
    const flips = vi.fn();
    const unsubscribe = subscribeEditorTabDirty(flips);
    const next = numbered(200).replace("line 50\n", "LINE fifty\n").replace("line 150\n", "LINE one fifty\n");
    act(() => replaceEditorTabContent(TAB, next));
    unsubscribe();
    expect(model.getValue()).toBe(next);
    expect(widget.getPosition()).toMatchObject({ lineNumber: 100, column: 4 });
    expect(widget.getScrollTop()).toBe(scrollTop);
    expect(isEditorTabModelDirty(TAB)).toBe(false);
    expect(flips).not.toHaveBeenCalled();
  }, 30_000);

  it("can be undone, so replaced edits are never lost", async () => {
    const model = await mountRealEditor(TAB, "mine");
    act(() => replaceEditorTabContent(TAB, "theirs\n"));
    expect(model.getValue()).toBe("theirs\n");
    act(() => { void model.undo(); });
    expect(model.getValue()).toBe("mine");
    expect(isEditorTabModelDirty(TAB)).toBe(true);
  }, 30_000);

  it.each([
    { name: "LF content into a model set to CRLF", modelEol: "CRLF" as const, next: "theirs\nnext", expectedEol: "\n" },
    { name: "CRLF content into a model set to LF", modelEol: "LF" as const, next: "theirs\r\nnext", expectedEol: "\r\n" },
  ])("gives a one-line file the line ending of its new content: $name", async ({ modelEol, next, expectedEol }) => {
    const monaco = await import("monaco-editor/editor");
    const model = await mountRealEditor(TAB, "mine");
    model.setEOL(modelEol === "CRLF" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    act(() => replaceEditorTabContent(TAB, next));
    expect(model.getValue()).toBe(next);
    expect(model.getEOL()).toBe(expectedEol);
    expect(isEditorTabModelDirty(TAB)).toBe(false);
    act(() => { void model.undo(); });
    expect(model.getValue()).toBe("mine");
  }, 30_000);

  it("handles CRLF files, a byte order mark and characters outside the basic plane", async () => {
    const model = await mountRealEditor(TAB, "a\r\n\u{1F600}\r\nz");
    act(() => replaceEditorTabContent(TAB, "\uFEFFa\r\n\u{1F601}\r\nb\r\nz"));
    expect(model.getValue()).toBe("a\r\n\u{1F601}\r\nb\r\nz");
  }, 30_000);
});

describe("isPathAffected", () => {
  it("matches the file itself and a changed parent folder, but not a sibling with the same prefix", () => {
    expect(isPathAffected("/repo/src/a.ts", new Set(["/repo/src/a.ts"]))).toBe(true);
    expect(isPathAffected("/repo/src/a.ts", new Set(["/repo/src"]))).toBe(true);
    expect(isPathAffected("/repo/src/a.ts", new Set(["/repo/sr", "/repo/src/a.tsx"]))).toBe(false);
    expect(isPathAffected("C:\\repo\\src\\a.ts", new Set(["C:/repo/src"]))).toBe(true);
  });
});
