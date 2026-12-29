import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => tauri);
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const pluginClipboard = vi.hoisted(() => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => pluginClipboard);
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { activate() { return { dispose() {} }; } fit() {} dispose() {} } }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { activate() { return { dispose() {} }; } dispose() {} onContextLoss() { return { dispose() {} }; } } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose() {} }) }));
vi.mock("../../src/features/terminal/space/terminalScreens", () => ({ registerTerminalScreen: () => () => {} }));
const terminalOutput = vi.hoisted(() => ({ openTerminalOutput: vi.fn() }));
vi.mock("../../src/features/terminal/terminalOutput", () => ({
  openTerminalOutput: (args: { onExit: () => void }) => {
    terminalOutput.openTerminalOutput(args);
    return { ready: Promise.resolve(), dispose: vi.fn() };
  },
}));

import { TerminalPane } from "../../src/features/terminal/TerminalPane";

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

function key(target: EventTarget, keyName: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: keyName, code: `Key${keyName.toUpperCase()}`, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "keyCode", { value: keyName.toUpperCase().charCodeAt(0) });
  target.dispatchEvent(event);
  return event;
}

function writtenData(): string[] {
  return tauri.invoke.mock.calls
    .filter(([command]) => command === "write_terminal")
    .map(([, args]) => String((args as { data?: string }).data ?? ""));
}

async function renderTerminal(props: { visible?: boolean; active?: boolean } = {}) {
  const view = render(
    <TerminalPane
      sessionId="s1"
      shell="bash"
      workingDirectory={null}
      active={props.active ?? true}
      visible={props.visible ?? true}
      onFocus={() => {}}
      onExit={() => {}}
      onNotice={() => {}}
    />,
  );
  await waitFor(() => expect(document.querySelector(".xterm-helper-textarea")).toBeTruthy());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const textarea = document.querySelector(".xterm-helper-textarea") as HTMLTextAreaElement;
  textarea.focus();
  // Prove the PTY input path is attached before testing consumed shortcuts.
  key(textarea, "a");
  await waitFor(() => expect(writtenData().some((data) => data.includes("a"))).toBe(true));
  tauri.invoke.mockClear();
  return { view, textarea };
}

beforeEach(() => {
  stubCanvas();
  tauri.isTauri.mockReturnValue(true);
  tauri.invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "attach_terminal_output") return { events: [] };
    return undefined;
  });
  terminalOutput.openTerminalOutput.mockReset();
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

describe("terminal clipboard shortcuts with real xterm never leak control characters", () => {
  it("consumes Ctrl+Shift+C/V when the terminal is not visible", async () => {
    const { textarea } = await renderTerminal({ visible: false });
    const copy = key(textarea, "C", { ctrlKey: true, shiftKey: true });
    const paste = key(textarea, "V", { ctrlKey: true, shiftKey: true });
    expect(copy.defaultPrevented).toBe(true);
    expect(paste.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const data = writtenData().join("");
    expect(data).not.toContain("\x03");
    expect(data).not.toContain("\x16");
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
  });

  it("consumes Ctrl+Shift+C/V when another modal is open", async () => {
    const { textarea } = await renderTerminal();
    const modal = document.createElement("section");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    const copy = key(textarea, "C", { ctrlKey: true, shiftKey: true });
    const paste = key(textarea, "V", { ctrlKey: true, shiftKey: true });
    expect(copy.defaultPrevented).toBe(true);
    expect(paste.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const data = writtenData().join("");
    expect(data).not.toContain("\x03");
    expect(data).not.toContain("\x16");
    expect(pluginClipboard.readText).not.toHaveBeenCalled();
    expect(pluginClipboard.writeText).not.toHaveBeenCalled();
  });

  it("lets the focused terminal win over an inactive flag and another eligible terminal", async () => {
    render(
      <>
        <TerminalPane sessionId="a" shell="bash" workingDirectory={null} active={false} visible onFocus={() => {}} onExit={() => {}} onNotice={() => {}} />
        <TerminalPane sessionId="b" shell="bash" workingDirectory={null} active visible onFocus={() => {}} onExit={() => {}} onNotice={() => {}} />
      </>,
    );
    await waitFor(() => expect(document.querySelectorAll(".xterm-helper-textarea")).toHaveLength(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const textarea = document.querySelectorAll(".xterm-helper-textarea")[0] as HTMLTextAreaElement;
    textarea.focus();
    const paste = key(textarea, "V", { ctrlKey: true, shiftKey: true });
    expect(paste.defaultPrevented).toBe(true);
    await waitFor(() => expect(writtenData().some((data) => data.includes("PASTED"))).toBe(true));
    const data = writtenData().join("");
    expect(data).not.toContain("\x03");
    expect(data).not.toContain("\x16");
  });
});
