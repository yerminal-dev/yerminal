import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const xterm = vi.hoisted(() => ({
  instance: null as null | {
    paste: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    modes: { mouseTrackingMode: string };
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    paste = vi.fn();
    focus = vi.fn();
    blur = vi.fn();
    modes = { mouseTrackingMode: "none" };
    constructor() { xterm.instance = this; }
    attachCustomKeyEventHandler() {}
    loadAddon() {}
    open() {}
    writeln() {}
    write() {}
    onData() {}
    dispose() {}
    hasSelection() { return false; }
    getSelection() { return ""; }
    clearSelection() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { dispose() {} onContextLoss() { return { dispose() {} }; } } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/api/core", () => tauri);
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const pluginClipboard = vi.hoisted(() => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => pluginClipboard);
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose() {} }) }));
vi.mock("../../../src/features/terminal/space/terminalScreens", () => ({ registerTerminalScreen: () => () => {}, syncTerminalViewport: () => {} }));

import { TerminalPane } from "../../../src/features/terminal/TerminalPane";
import { OrbitTerminalDialog } from "../../../src/features/terminal/orbit/OrbitTerminalDialog";
import type { OrbitCardData } from "../../../src/features/terminal/orbit/orbitTypes";

const card: OrbitCardData = {
  id: "t1", name: "orbit terminal", role: "", status: "running", time: "", task: "", lineCount: 0,
  choices: [], satellite: false, childCount: 0, minimized: false,
};

function shortcut(target: EventTarget) {
  const event = new KeyboardEvent("keydown", {
    key: "V", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
  });
  Object.defineProperty(event, "keyCode", { value: 86 });
  target.dispatchEvent(event);
  return event;
}

function renderDialog(active = true) {
  const onNotice = vi.fn();
  render(
    <OrbitTerminalDialog
      card={card}
      cards={[card]}
      stageHeight={700}
      terminalSlot={
        <TerminalPane
          sessionId="t1"
          shell="bash"
          workingDirectory={null}
          active={active}
          visible
          detail="near"
          interactive
          onFocus={() => {}}
          onExit={() => {}}
          onNotice={onNotice}
        />
      }
      onJump={vi.fn()}
      onMinimize={vi.fn()}
      onClose={vi.fn()}
      onChoice={vi.fn()}
    />,
  );
  return { onNotice };
}

beforeEach(() => {
  tauri.isTauri.mockReturnValue(false);
  tauri.invoke.mockReset().mockResolvedValue(undefined);
  pluginClipboard.readText.mockReset().mockResolvedValue("PASTED");
  pluginClipboard.writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText: vi.fn().mockRejectedValue(new Error("denied")), writeText: vi.fn().mockRejectedValue(new Error("denied")) },
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("clipboard shortcuts in the real OrbitTerminalDialog", () => {
  it("sends Ctrl+Shift+V on a button of the dialog to the terminal inside that dialog", async () => {
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "orbit terminal" });
    const button = dialog.querySelector(".orbit-dialog-minimize") as HTMLButtonElement;
    button.focus();
    const event = shortcut(button);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("PASTED"));
  });

  it("works when focus is in the terminal host even with active false", async () => {
    const { onNotice } = renderDialog(false);
    const dialog = await screen.findByRole("dialog", { name: "orbit terminal" });
    const host = dialog.querySelector(".terminal-fit") as HTMLElement;
    const event = shortcut(host);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(xterm.instance!.paste).toHaveBeenCalledWith("PASTED"));
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("blocks both the dialog button and the terminal when another modal is above the dialog", async () => {
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "orbit terminal" });
    const above = document.createElement("section");
    above.setAttribute("role", "alertdialog");
    above.setAttribute("aria-modal", "true");
    const confirm = document.createElement("button");
    confirm.textContent = "confirm";
    above.appendChild(confirm);
    document.body.appendChild(above);

    const button = dialog.querySelector(".orbit-dialog-minimize") as HTMLButtonElement;
    const fromButton = shortcut(button);
    expect(fromButton.defaultPrevented).toBe(false);
    const host = dialog.querySelector(".terminal-fit") as HTMLElement;
    const fromTerminal = shortcut(host);
    expect(fromTerminal.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(xterm.instance!.paste).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: /Minimise/i })).toBeTruthy();
  });
});
