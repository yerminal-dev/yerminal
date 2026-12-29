import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pane = vi.hoisted(() => ({ cols: 120, rows: 40 }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    constructor(options?: Record<string, unknown>) { this.options = { ...(options ?? {}) }; }
    loadAddon(addon: { terminal?: unknown }) { addon.terminal = this; }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
    element: HTMLElement | null = null;
    open(element: HTMLElement) { this.element = element; }
    writeln() {}
    write() {}
    focus() {}
    onData() {}
    dispose() {}
    attachCustomKeyEventHandler() {}
    hasSelection() { return false; }
    getSelection() { return ""; }
    clearSelection() {}
    paste() {}
  },
}));
// Like the real addon: inside a hidden element the computed size is "100%", read as 100 px, so the fit gives 11 columns.
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { element: HTMLElement; resize: (cols: number, rows: number) => void } | undefined;
    fit() {
      const hidden = Boolean(this.terminal?.element.closest("[hidden]"));
      this.terminal?.resize(hidden ? 11 : pane.cols, hidden ? 5 : pane.rows);
    }
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: tauri.isTauri, Channel: class { id = 1; onmessage: unknown; constructor(onmessage?: unknown) { this.onmessage = onmessage; } } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));

import { TerminalPane } from "../../src/features/terminal/TerminalPane";

const element = (sessionId: string, visible: boolean) => <TerminalPane sessionId={sessionId} shell="bash" workingDirectory={null} active={visible} visible={visible} onFocus={() => {}} onExit={() => {}} />;
const createdSize = (sessionId: string) => {
  const call = tauri.invoke.mock.calls.find(([command, args]) => command === "create_terminal" && args.sessionId === sessionId);
  return call && { cols: call[1].cols, rows: call[1].rows };
};

describe("size of a terminal opened while hidden", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    pane.cols = 120;
    pane.rows = 40;
    tauri.invoke.mockReset();
    tauri.invoke.mockImplementation(async (command: string) => (command === "attach_terminal_output" ? { events: [] } : undefined));
    for (const property of ["clientWidth", "clientHeight"] as const) {
      vi.spyOn(HTMLElement.prototype, property, "get").mockImplementation(function (this: HTMLElement) { return this.closest("[hidden]") ? 0 : 900; });
    }
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // Runs first: no pane has been visible yet in this module.
  it("keeps the terminal default when no visible size is known", async () => {
    render(element("first", false));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(createdSize("first")).toEqual({ cols: 80, rows: 24 });
  });

  it("starts with the size of the last visible pane", async () => {
    render(<>{element("shown", true)}{element("hidden", false)}</>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(createdSize("shown")).toEqual({ cols: 120, rows: 40 });
    expect(createdSize("hidden")).toEqual({ cols: 120, rows: 40 });
  });

  it("takes its own size on the first frame after it is shown", async () => {
    const view = render(element("later", false));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    pane.cols = 90;
    view.rerender(element("later", true));
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(tauri.invoke).toHaveBeenCalledWith("resize_terminal", { sessionId: "later", cols: 90, rows: 40 });
  });
});
