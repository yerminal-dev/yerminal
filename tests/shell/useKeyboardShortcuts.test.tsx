import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeyboardShortcuts } from "../../src/shell/useKeyboardShortcuts";
import type { TerminalSession } from "../../src/features/terminal/terminalTypes";

const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }] as TerminalSession[];

function setup(activeTerminalId = "b") {
  const props = {
    terminalOpenPrompt: null,
    settingsOpen: false,
    quickOpenOpen: false,
    setQuickOpenOpen: vi.fn(),
    setActiveTool: vi.fn(),
    setActiveMainView: vi.fn(),
    startTerminal: vi.fn(async () => null),
    closeTerminal: vi.fn(async () => undefined),
    activeTerminalId,
    splitActiveTerminal: vi.fn(async () => undefined),
    activeGroupTerminals: sessions,
    focusTerminal: vi.fn(),
    focusedTerminalView: null,
    activeTerminalWorkspace: undefined,
    activeViewKey: "k",
    setTerminalViews: vi.fn(),
    exitTerminalFocus: vi.fn(),
  };
  renderHook(() => useKeyboardShortcuts(props));
  return props;
}

function press(init: KeyboardEventInit, target: EventTarget = document.body) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("terminal switching", () => {
  it("goes to the previous terminal on Ctrl+Shift+Tab", () => {
    const props = setup();
    press({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
    expect(props.focusTerminal).toHaveBeenCalledWith("a");
  });

  it("recognises Ctrl+Shift+Tab when WebKitGTK reports an unidentified or ISO_Left_Tab key", () => {
    for (const key of ["Unidentified", "ISO_Left_Tab"]) {
      const props = setup();
      press({ key, code: "Tab", ctrlKey: true, shiftKey: true });
      expect(props.focusTerminal, key).toHaveBeenCalledWith("a");
      cleanup();
    }
  });

  it("still goes to the next terminal on Ctrl+Tab", () => {
    const props = setup();
    press({ key: "Tab", code: "Tab", ctrlKey: true });
    expect(props.focusTerminal).toHaveBeenCalledWith("c");
  });
});
