import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useClipboardShortcutFallback } from "../../src/shell/useClipboardShortcutFallback";

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : undefined,
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("clipboard shortcut fallback", () => {
  it("shows Click a terminal first for Ctrl+Shift+C and Ctrl+Shift+V when no terminal is open", () => {
    const showToast = vi.fn();
    renderHook(() => useClipboardShortcutFallback(showToast));
    const copy = press("C");
    const paste = press("V");
    expect(copy.defaultPrevented).toBe(true);
    expect(paste.defaultPrevented).toBe(true);
    expect(showToast.mock.calls).toEqual([["Click a terminal first"], ["Click a terminal first"]]);
  });

  it("ignores key repeat", () => {
    const showToast = vi.fn();
    renderHook(() => useClipboardShortcutFallback(showToast));
    const event = press("V", { repeat: true });
    expect(event.defaultPrevented).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("does not toast when focus is in a text field, editor or modal dialog", () => {
    const showToast = vi.fn();
    renderHook(() => useClipboardShortcutFallback(showToast));
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const contenteditable = document.createElement("div");
    contenteditable.setAttribute("contenteditable", "true");
    const editor = document.createElement("div");
    editor.className = "monaco-code-editor";
    const editorChild = document.createElement("div");
    editor.appendChild(editorChild);
    document.body.append(input, textarea, contenteditable, editor);
    for (const target of [input, textarea, contenteditable, editorChild]) {
      const event = press("V", {}, target);
      expect(event.defaultPrevented).toBe(false);
    }
    const modal = document.createElement("section");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    modal.appendChild(button);
    document.body.appendChild(modal);
    const inModal = press("V", {}, button);
    expect(inModal.defaultPrevented).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("ignores plain Ctrl+V and Ctrl+C", () => {
    const showToast = vi.fn();
    renderHook(() => useClipboardShortcutFallback(showToast));
    const event = new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });
});
