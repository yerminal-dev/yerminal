import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pluginClipboard = vi.hoisted(() => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => pluginClipboard);

import { createTerminalClipboardController, type TerminalClipboardController } from "../../src/features/terminal/terminalClipboardController";
import { clipboardShortcutAction } from "../../src/features/terminal/terminalClipboardShortcut";

const controllers: TerminalClipboardController[] = [];
const terminals: Terminal[] = [];

function stubCanvas() {
  const mm = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: mm });
  const ctx = {
    measureText: () => ({ width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
    fillText() {}, fillRect() {}, clearRect() {}, save() {}, restore() {}, translate() {}, scale() {},
    beginPath() {}, rect() {}, clip() {}, drawImage() {}, putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    createLinearGradient: () => ({ addColorStop() {} }), font: "", fillStyle: "", textBaseline: "", globalCompositeOperation: "", imageSmoothingEnabled: true,
  };
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx as unknown as CanvasRenderingContext2D) as unknown as typeof HTMLCanvasElement.prototype.getContext;
}

type Harness = {
  term: Terminal;
  host: HTMLDivElement;
  textarea: HTMLTextAreaElement;
  data: string[];
  controller: TerminalClipboardController;
  setVisible: (value: boolean) => void;
  setActive: (value: boolean) => void;
  setAccepts: (value: boolean) => void;
  notify: ReturnType<typeof vi.fn>;
};

function makeTerminal(options: { visible?: boolean; active?: boolean; accepts?: boolean; parent?: Element; disabledInput?: boolean } = {}): Harness {
  const host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(host, "clientHeight", { configurable: true, value: 400 });
  (options.parent ?? document.body).appendChild(host);
  const term = new Terminal({ cols: 80, rows: 24 });
  terminals.push(term);
  const data: string[] = [];
  term.onData((chunk) => data.push(chunk));
  term.open(host);
  const textarea = host.querySelector(".xterm-helper-textarea") as HTMLTextAreaElement;
  let visible = options.visible ?? true;
  let active = options.active ?? true;
  let accepts = options.accepts ?? true;
  const notify = vi.fn();
  const controller = createTerminalClipboardController({
    terminal: term,
    host,
    isVisible: () => visible,
    isActive: () => active,
    acceptsInput: () => accepts,
    notify,
    isDisposed: () => false,
  });
  controllers.push(controller);
  if (!options.disabledInput) controller.setInputReady();
  return {
    term, host, textarea, data, controller, notify,
    setVisible: (value) => { visible = value; },
    setActive: (value) => { active = value; },
    setAccepts: (value) => { accepts = value; },
  };
}

function keyboard(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, ...init,
  });
  Object.defineProperty(event, "keyCode", { value: key.toUpperCase().charCodeAt(0) });
  target.dispatchEvent(event);
  return event;
}

function shortcut(target: EventTarget, key: "C" | "V", init: KeyboardEventInit = {}) {
  return keyboard(target, key, { ctrlKey: true, shiftKey: true, ...init });
}

function dataText(harness: Harness) {
  return harness.data.join("");
}

beforeEach(() => {
  stubCanvas();
  pluginClipboard.readText.mockReset().mockResolvedValue("PASTED");
  pluginClipboard.writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { readText: vi.fn().mockRejectedValue(new Error("denied")), writeText: vi.fn().mockRejectedValue(new Error("denied")) },
  });
});

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  for (const term of terminals.splice(0)) term.dispose();
  document.body.innerHTML = "";
});

describe("terminal clipboard controller with real xterm 5.5", () => {
  it("consumes Ctrl+Shift+C/V inside the terminal host when the pane is not visible or not accepting input, never sending ^C or ^V", () => {
    const hidden = makeTerminal({ visible: false });
    hidden.textarea.focus();
    for (const key of ["C", "V"] as const) {
      const event = shortcut(hidden.textarea, key);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(dataText(hidden)).not.toContain("\x03");
    expect(dataText(hidden)).not.toContain("\x16");
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();

    const nonInteractive = makeTerminal({ accepts: false });
    nonInteractive.textarea.focus();
    for (const key of ["C", "V"] as const) {
      expect(shortcut(nonInteractive.textarea, key).defaultPrevented).toBe(true);
    }
    expect(dataText(nonInteractive)).not.toContain("\x03");
    expect(dataText(nonInteractive)).not.toContain("\x16");
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
  });

  it("consumes Ctrl+Shift+C/V when another modal blocks the terminal", () => {
    const blocked = makeTerminal();
    const modal = document.createElement("section");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    blocked.textarea.focus();
    for (const key of ["C", "V"] as const) {
      expect(shortcut(blocked.textarea, key).defaultPrevented).toBe(true);
    }
    expect(dataText(blocked)).not.toContain("\x03");
    expect(dataText(blocked)).not.toContain("\x16");
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();
  });

  it("keeps plain Ctrl+C and Ctrl+V going to the program as ^C and ^V", () => {
    const harness = makeTerminal();
    harness.textarea.focus();
    keyboard(harness.textarea, "c", { ctrlKey: true });
    keyboard(harness.textarea, "v", { ctrlKey: true });
    expect(dataText(harness)).toContain("\x03");
    expect(dataText(harness)).toContain("\x16");
  });

  it("lets the focused terminal copy and paste even when inactive and another eligible terminal exists", async () => {
    const focused = makeTerminal({ active: false });
    const other = makeTerminal({ active: true });
    focused.textarea.focus();
    await new Promise<void>((resolve) => focused.term.write("abc", () => resolve()));
    focused.term.select(0, 0, 3);
    const copyEvent = shortcut(focused.textarea, "C");
    expect(copyEvent.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(pluginClipboard.writeText).toHaveBeenCalledWith("abc"));
    expect(dataText(focused)).not.toContain("\x03");
    shortcut(focused.textarea, "V");
    await vi.waitFor(() => expect(dataText(focused)).toContain("PASTED"));
    expect(dataText(focused)).not.toContain("\x16");
    expect(dataText(other)).toBe("");
    expect(other.notify).not.toHaveBeenCalled();
  });

  it("works inside its own modal dialog, but another modal above blocks it", async () => {
    const dialog = document.createElement("article");
    dialog.className = "orbit-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    const harness = makeTerminal({ parent: dialog });
    harness.textarea.focus();
    shortcut(harness.textarea, "V");
    await vi.waitFor(() => expect(dataText(harness)).toContain("PASTED"));
    expect(dataText(harness)).not.toContain("\x16");

    const above = document.createElement("section");
    above.setAttribute("role", "alertdialog");
    above.setAttribute("aria-modal", "true");
    document.body.appendChild(above);
    harness.data.length = 0;
    shortcut(harness.textarea, "V");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.data).toEqual([]);
    expect(dataText(harness)).not.toContain("\x16");
  });

  it("routes focus on a button of the terminal's own dialog to that terminal", async () => {
    const dialog = document.createElement("article");
    dialog.className = "orbit-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    const harness = makeTerminal({ parent: dialog });
    button.focus();
    shortcut(button, "V");
    await vi.waitFor(() => expect(dataText(harness)).toContain("PASTED"));
    expect(dataText(harness)).not.toContain("\x16");
  });

  it("ignores Dvorak Ctrl+Shift+J (code KeyC) and accepts Cyrillic layout code fallback", async () => {
    const dvorak = new KeyboardEvent("keydown", { key: "J", code: "KeyC", ctrlKey: true, shiftKey: true, cancelable: true });
    expect(clipboardShortcutAction(dvorak)).toBeNull();
    const cyrillic = new KeyboardEvent("keydown", { key: "с", code: "KeyC", ctrlKey: true, shiftKey: true, cancelable: true });
    expect(clipboardShortcutAction(cyrillic)).toBe("copy");
    const harness = makeTerminal();
    harness.textarea.focus();
    const event = shortcut(harness.textarea, "C", { key: "J", code: "KeyC" });
    expect(event.defaultPrevented).toBe(false);
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
  });
});
