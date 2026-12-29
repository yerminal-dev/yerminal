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
import { useClipboardShortcutFallback } from "../../src/shell/useClipboardShortcutFallback";

function Fallback({ showToast }: { showToast: (message: string) => void }) {
  useClipboardShortcutFallback(showToast);
  return null;
}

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


  it("works when DOM focus is outside the terminal (pane header, sidebar, body)", async () => {
    const { onNotice } = mount();
    xterm.instance!.hasSelection.mockReturnValue(true);
    xterm.instance!.getSelection.mockReturnValue("outside copy");
    const header = document.createElement("div");
    header.className = "terminal-pane-header";
    document.body.appendChild(header);
    const event = shortcut("C", header);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledWith("outside copy"));
    shortcut("V", header);
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("pasted text"));
    expect(xterm.instance!.focus).toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    header.remove();
  });

  it("shows Click a terminal first instead of pasting when several terminals are candidates", async () => {
    const showToast = vi.fn();
    render(
      <>
        <TerminalPane sessionId="s1" shell="bash" workingDirectory={null} active visible onFocus={() => {}} onExit={() => {}} />
        <TerminalPane sessionId="s2" shell="bash" workingDirectory={null} active visible onFocus={() => {}} onExit={() => {}} />
        <Fallback showToast={showToast} />
      </>,
    );
    const event = shortcut("V");
    expect(event.defaultPrevented).toBe(true);
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("Click a terminal first");
  });

  it("shows Click a terminal first in the Free view when no terminal accepts input", async () => {
    const showToast = vi.fn();
    render(
      <>
        <TerminalPane sessionId="s1" shell="bash" workingDirectory={null} active visible detail="far" interactive={false} onFocus={() => {}} onExit={() => {}} />
        <Fallback showToast={showToast} />
      </>,
    );
    const event = shortcut("V");
    expect(event.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("Click a terminal first");
  });

  it("does not steal paste from inputs, rename fields, editors or modal dialogs", async () => {
    const { onNotice } = mount();
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editor = document.createElement("div");
    editor.className = "monaco-code-editor";
    const inner = document.createElement("div");
    editor.appendChild(inner);
    const modal = document.createElement("section");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-modal", "true");
    const modalButton = document.createElement("button");
    modal.appendChild(modalButton);
    document.body.append(input, textarea, editor, modal);
    for (const target of [input, textarea, inner, modalButton]) {
      const event = shortcut("V", target);
      expect(event.defaultPrevented).toBe(false);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    input.remove(); textarea.remove(); editor.remove(); modal.remove();
  });

  it("only handles the active, visible, interactive near terminal when focus is outside every terminal", async () => {
    for (const props of [{ active: false }, { visible: false }, { interactive: false }, { detail: "far" as const }]) {
      const { onNotice } = mount(props);
      const event = shortcut("V");
      expect(event.defaultPrevented, JSON.stringify(props)).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(xterm.instance!.paste, JSON.stringify(props)).not.toHaveBeenCalled();
      expect(onNotice).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("lets the focused terminal win even when active is false", async () => {
    const { host } = mount({ active: false });
    const event = shortcut("V", host);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("pasted text"));
  });

  it("routes a button of the dialog that contains the terminal to that terminal", async () => {
    const view = render(
      <article role="dialog" aria-modal="true">
        <button id="dialog-button" type="button">button</button>
        <TerminalPane sessionId="s1" shell="bash" workingDirectory={null} active visible onFocus={() => {}} onExit={() => {}} />
      </article>,
    );
    const button = view.getByRole("button");
    const event = shortcut("V", button);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("pasted text"));
    expect(xterm.instance!.focus).toHaveBeenCalled();
  });

  it("a second modal above the terminal dialog blocks the shortcut", async () => {
    const view = render(
      <>
        <article role="dialog" aria-modal="true">
          <button id="dialog-button" type="button">button</button>
          <TerminalPane sessionId="s1" shell="bash" workingDirectory={null} active visible onFocus={() => {}} onExit={() => {}} />
        </article>
        <section role="alertdialog" aria-modal="true">
          <button id="confirm" type="button">confirm</button>
        </section>
      </>,
    );
    const confirm = view.getByRole("button", { name: "confirm" });
    const outside = shortcut("V", confirm);
    expect(outside.defaultPrevented).toBe(false);
    const host = view.container.querySelector(".terminal-fit") as HTMLElement;
    const inside = shortcut("V", host);
    // Focus in the terminal still consumes the key, but the modal above blocks paste.
    expect(inside.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
  });
});
