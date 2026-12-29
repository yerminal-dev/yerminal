import { act, cleanup, render, waitFor } from "@testing-library/react";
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

function shortcut(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key, code: key.length === 1 ? `Key${key.toUpperCase()}` : undefined,
    ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true, ...init,
  });
  target.dispatchEvent(event);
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


  it("keeps the order of two quick pastes", async () => {
    const { host } = mount();
    const first = deferred<string>();
    const second = deferred<string>();
    pluginClipboard.readText.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const order: string[] = [];
    xterm.instance!.paste.mockImplementation((text: string) => order.push(text));
    shortcut("V", host);
    shortcut("V", host);
    await waitFor(() => expect(pluginClipboard.readText).toHaveBeenCalledTimes(1));
    await act(async () => { first.resolve("first"); });
    await waitFor(() => expect(order).toEqual(["first"]));
    await waitFor(() => expect(pluginClipboard.readText).toHaveBeenCalledTimes(2));
    await act(async () => { second.resolve("second"); });
    await waitFor(() => expect(order).toEqual(["first", "second"]));
  });

  it("ignores key repeat for paste and copy", async () => {
    const { host } = mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("picked");
    shortcut("C", host);
    shortcut("C", host, { repeat: true });
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(pluginClipboard.writeText).toHaveBeenCalledTimes(1);
    shortcut("V", host);
    shortcut("V", host, { repeat: true });
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(xterm.instance!.paste).toHaveBeenCalledTimes(1);
  });

  it("never pastes after the terminal became hidden while the clipboard was being read", async () => {
    const { view, onNotice } = mount();
    const pending = deferred<string>();
    pluginClipboard.readText.mockReturnValue(pending.promise);
    shortcut("V");
    await waitFor(() => expect(pluginClipboard.readText).toHaveBeenCalled());
    view.rerender(
      <TerminalPane sessionId="s1" shell="bash" workingDirectory={null} active visible={false}
        onFocus={() => {}} onExit={() => {}} onNotice={onNotice} />,
    );
    await act(async () => { pending.resolve("should not paste"); });
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("Paste cancelled: you switched to another terminal"));
    expect(onNotice).not.toHaveBeenCalledWith("Click a terminal first");
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });

  it("discards a queued paste with a toast when the shell fails to start", async () => {
    tauri.isTauri.mockReturnValue(true);
    const created = deferred<void>();
    tauri.invoke.mockImplementation((command: string) => {
      if (command === "create_terminal") return created.promise;
      return Promise.resolve();
    });
    const { onNotice } = mount();
    shortcut("V");
    await waitFor(() => expect(pluginClipboard.readText).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    await act(async () => {
      created.reject(new Error("shell failed"));
      await Promise.resolve();
    });
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("The terminal did not start"));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });

  it("queues a paste until the terminal input is attached", async () => {
    tauri.isTauri.mockReturnValue(true);
    const created = deferred<void>();
    tauri.invoke.mockImplementation((command: string) => {
      if (command === "create_terminal") return created.promise;
      if (command === "write_terminal") return Promise.resolve();
      return Promise.resolve();
    });
    const { onNotice } = mount();
    shortcut("V");
    await waitFor(() => expect(pluginClipboard.readText).toHaveBeenCalled());
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    await act(async () => { created.resolve(); await Promise.resolve(); });
    await waitFor(() => expect(terminalOutput.args).not.toBeNull());
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    await act(async () => { terminalOutput.ready!.resolve(); });
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("pasted text"));
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("shows a toast instead of pasting into an exited terminal", async () => {
    tauri.isTauri.mockReturnValue(true);
    tauri.invoke.mockResolvedValue(undefined);
    const { onNotice } = mount();
    await waitFor(() => expect(terminalOutput.args).not.toBeNull());
    await act(async () => {
      terminalOutput.ready!.resolve();
      await Promise.resolve();
    });
    await act(async () => { terminalOutput.args!.onExit(); });
    shortcut("V");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("The terminal has exited"));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });
});
