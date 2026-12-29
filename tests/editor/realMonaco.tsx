import { render, waitFor } from "@testing-library/react";
import type { editor } from "monaco-editor/editor";
import { expect, vi } from "vitest";
import { MonacoCodeEditor } from "../../src/features/editor/MonacoCodeEditor";
import { acquireEditorTabModel } from "../../src/features/editor/editorModelStore";

// Helpers for tests that need the real Monaco widget and model. The test file unmocks MonacoCodeEditor and mocks
// monacoRuntime so that loadMonaco returns the real "monaco-editor/editor" module.

/** jsdom has no canvas and no matchMedia; Monaco only paints with the first and watches the pixel ratio with the second. */
export function stubBrowserForMonaco() {
  const context = new Proxy({}, { get: (_target, key) => key === "measureText" ? () => ({ width: 8 }) : key === "createImageData" || key === "getImageData" ? (width: number, height: number) => new ImageData(new Uint8ClampedArray(Math.max(4, width * height * 4)), width, height) : () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
}

export async function mountRealEditor(tabId: string, value: string): Promise<editor.ITextModel> {
  const view = render(<MonacoCodeEditor id={tabId} path="/repo/a.txt" name="a.txt" value={value} readOnly={false} enabledLanguages={[]} fontFamily="monospace" fontSize={13} minimap={false} theme="obsidian" onSave={() => {}} />);
  await waitFor(() => expect(view.container.querySelector(".monaco-editor")).not.toBeNull(), { timeout: 20_000 });
  return acquireEditorTabModel(tabId, () => { throw new Error("the editor created no model"); });
}
