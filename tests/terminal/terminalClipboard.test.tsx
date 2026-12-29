import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const xterm = vi.hoisted(() => ({
  instance: null as null | {
    hasSelection: ReturnType<typeof vi.fn>;
    getSelection: ReturnType<typeof vi.fn>;
    paste: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    blur: ReturnType<typeof vi.fn>;
    keyHandler: ((e: KeyboardEvent) => boolean) | null;
    flushes: string[];
    modes: { mouseTrackingMode: string } | undefined;
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => "");
    clearSelection = vi.fn();
    paste = vi.fn();
    focus = vi.fn();
    blur = vi.fn();
    keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    flushes: string[] = [];
    modes: { mouseTrackingMode: string } | undefined = { mouseTrackingMode: "none" };
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) { this.keyHandler = h; }
    loadAddon() {}
    open() {}
    writeln() {}
    write() {}
    onData() {}
    dispose() {}
    constructor() { xterm.instance = this; }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/api/core", () => tauri);
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const pluginClipboard = vi.hoisted(() => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => pluginClipboard);
vi.mock("../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));
const terminalOutput = vi.hoisted(() => ({
  args: null as null | { onExit: () => void },
  ready: null as null | { resolve: () => void },
}));
vi.mock("../../src/features/terminal/terminalOutput", () => ({
  openTerminalOutput: vi.fn((args: { onExit: () => void }) => {
    terminalOutput.args = args;
    let resolve!: () => void;
    const ready = new Promise<void>((r) => { resolve = r; });
    terminalOutput.ready = { resolve };
    return { ready, dispose: vi.fn() };
  }),
}));

import { TerminalPane } from "../../src/features/terminal/TerminalPane";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function mount(props: Partial<ComponentProps<typeof TerminalPane>> = {}, onNotice = vi.fn()) {
  const view = render(
    <TerminalPane
      sessionId="s1"
      shell="bash"
      workingDirectory={null}
      active
      visible
      onFocus={() => {}}
      onExit={() => {}}
      onNotice={onNotice}
      {...props}
    />,
  );
  return { view, onNotice, host: view.container.querySelector(".terminal-fit") as HTMLElement };
}

function xtermShortcut(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key, code: key.length === 1 ? `Key${key.toUpperCase()}` : undefined,
    ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true, ...init,
  });
  expect(xterm.instance!.keyHandler!(event)).toBe(false);
  return event;
}

describe("terminal clipboard shortcuts", () => {
  let webClipboard: { readText: ReturnType<typeof vi.fn>; writeText: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    tauri.isTauri.mockReturnValue(false);
    tauri.invoke.mockReset().mockResolvedValue(undefined);
    terminalOutput.args = null;
    terminalOutput.ready = null;
    pluginClipboard.readText.mockReset().mockResolvedValue("pasted text");
    pluginClipboard.writeText.mockReset().mockResolvedValue(undefined);
    webClipboard = {
      readText: vi.fn().mockRejectedValue(new Error("denied")),
      writeText: vi.fn().mockRejectedValue(new Error("denied")),
    };
    Object.defineProperty(navigator, "clipboard", { value: webClipboard, configurable: true });
  });
  afterEach(cleanup);


  it("copies the selection without a toast", async () => {
    const { onNotice } = mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("picked text");
    const event = xtermShortcut("C");
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledWith("picked text"));
    await Promise.resolve();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("tells the user when nothing is selected", () => {
    const { onNotice } = mount();
    xtermShortcut("C");
    expect(onNotice).toHaveBeenCalledWith("Nothing selected to copy");
  });

  it("mentions Shift while selecting when the program uses mouse reporting", () => {
    const { onNotice } = mount();
    xterm.instance!.modes = { mouseTrackingMode: "vt200" };
    xtermShortcut("C");
    expect(onNotice).toHaveBeenCalledWith("Nothing selected to copy. Hold Shift while selecting to copy from this program.");
  });

  it("tells the user when the clipboard write fails", async () => {
    const { onNotice } = mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("picked");
    pluginClipboard.writeText.mockRejectedValue(new Error("busy"));
    xtermShortcut("C");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("Could not copy to the clipboard"));
  });

  it("pastes text with newlines and bracketed paste content unchanged, no toast", async () => {
    const { onNotice } = mount();
    const text = "line 1\nline 2 with spaces\n\x1b[200~literal\x1b[201~";
    pluginClipboard.readText.mockResolvedValue(text);
    xtermShortcut("V");
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith(text));
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("pastes one megabyte intact", async () => {
    const { onNotice } = mount();
    const text = `${"a".repeat(1024 * 1024 - 20)}\nsecond line`;
    pluginClipboard.readText.mockResolvedValue(text);
    xtermShortcut("V");
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith(text));
    expect(xterm.instance!.paste.mock.calls[0][0]).toHaveLength(text.length);
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("tells the user when the clipboard has no text", async () => {
    const { onNotice } = mount();
    pluginClipboard.readText.mockResolvedValue("");
    xtermShortcut("V");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("The clipboard has no text"));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });

  it("tells the user when the clipboard is empty or holds no text (arboard ContentNotAvailable)", async () => {
    const { onNotice } = mount();
    pluginClipboard.readText.mockRejectedValue(new Error("The clipboard contents were not available in the requested format or the clipboard is empty."));
    xtermShortcut("V");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("The clipboard has no text"));
    expect(webClipboard.readText).toHaveBeenCalled();
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });

  it("tells the user when the clipboard could not be read", async () => {
    const { onNotice } = mount();
    pluginClipboard.readText.mockRejectedValue(new Error("The native clipboard is not accessible due to being held by another party."));
    xtermShortcut("V");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("Could not read the clipboard"));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });

  it("treats a missing navigator.clipboard as a failed write", async () => {
    const { onNotice } = mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("picked");
    pluginClipboard.writeText.mockRejectedValue(new Error("busy"));
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    xtermShortcut("C");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("Could not copy to the clipboard"));
  });

  it("falls back to navigator.clipboard when the plugin fails", async () => {
    const { onNotice } = mount();
    pluginClipboard.readText.mockRejectedValue(new Error("denied"));
    webClipboard.readText.mockResolvedValue("from web");
    xtermShortcut("V");
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("from web"));
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("uses event.code when WebKitGTK reports an unidentified key", async () => {
    mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("code copy");
    const event = new KeyboardEvent("keydown", { key: "Unidentified", code: "KeyC", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    expect(xterm.instance!.keyHandler!(event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledWith("code copy"));
  });

  it("uses event.code for a Cyrillic layout but not for a Dvorak Latin letter", async () => {
    mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("cyrillic copy");
    const cyrillic = new KeyboardEvent("keydown", { key: "с", code: "KeyC", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    expect(xterm.instance!.keyHandler!(cyrillic)).toBe(false);
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledWith("cyrillic copy"));
    pluginClipboard.writeText.mockClear();
    // Dvorak: physical KeyC sends Latin "j"; Ctrl+Shift+J must stay free of clipboard handling.
    const dvorak = new KeyboardEvent("keydown", { key: "J", code: "KeyC", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    expect(xterm.instance!.keyHandler!(dvorak)).toBe(true);
    expect(dvorak.defaultPrevented).toBe(false);
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
  });

  it("leaves plain Ctrl+C, Ctrl+V and Ctrl+W to the program", () => {
    const { onNotice } = mount();
    for (const key of ["c", "v", "w"]) {
      const event = new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true });
      expect(xterm.instance!.keyHandler!(event)).toBe(true);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("does not log clipboard text", async () => {
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("SECRET-SELECTION");
    xtermShortcut("C");
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalled());
    pluginClipboard.readText.mockResolvedValue("SECRET-PASTE");
    xtermShortcut("V");
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalled());
    const logged = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n");
    expect(logged).not.toContain("SECRET-SELECTION");
    expect(logged).not.toContain("SECRET-PASTE");
    spies.forEach((spy) => spy.mockRestore());
  });
});
