import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauri.invoke,
  isTauri: tauri.isTauri,
  Channel: class { id = 1; onmessage: unknown; constructor(onmessage?: unknown) { this.onmessage = onmessage; } },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    element: HTMLElement | null = null;
    loadAddon(addon: { terminal?: unknown }) { addon.terminal = this; }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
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
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { resize: (cols: number, rows: number) => void } | undefined;
    fit() { this.terminal?.resize(120, 40); }
  },
}));
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));

import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";

const terminals: TerminalSession[] = ["a", "b"].map((id) => ({
  id, name: id, shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false,
}));

function resizeCalls() {
  return tauri.invoke.mock.calls.filter(([command]) => command === "resize_terminal").length;
}
function createCalls() {
  return tauri.invoke.mock.calls.filter(([command]) => command === "create_terminal").length;
}

beforeEach(() => {
  localStorage.clear();
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => command === "attach_terminal_output" ? { events: [], throughSequence: 0 } : undefined);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768, toJSON: () => ({}),
  } as DOMRect);
  writeSpaceDoc("w-pane", {
    ...defaultSpaceDoc(),
    mode: "floating",
    layout: "constellations",
    motion: "off",
    cameraSet: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type SetMode = (mode: "tiled" | "floating") => void;

function renderLayout(onModeState: (mode: "tiled" | "floating", setMode: SetMode) => void = () => {}) {
  const noop = () => {};
  return render(<TerminalWorkspaceLayout
    layout={null}
    focusedTerminalId={null}
    terminals={terminals}
    visibleTerminalIds={["a", "b"]}
    workspaceId="w-pane"
    onDockToTiledLayout={noop}
    onModeState={onModeState}
    activeTerminalId="a"
    onFocus={noop}
    onExit={noop}
    onClose={noop}
    onMove={noop}
    onResize={noop}
    groups={[{ id: "g1", name: "Group 1", layout: null, activeTerminalId: "a", terminalIds: ["a", "b"] }]}
    activeGroupId="g1"
    editingTerminalId={null}
    terminalNameDraft=""
    nameInputRef={createRef<HTMLInputElement>()}
    onBeginRename={noop}
    onChangeRenameDraft={noop}
    onSaveRename={noop}
    onCancelRename={noop}
    onMoveToGroup={noop}
    onSplit={noop}
    onToggleFocus={noop}
  />);
}

const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

describe("space terminal pane stability", () => {
  it("keeps the same terminal DOM node and sends no resize while zooming and switching layouts", async () => {
    const { container } = renderLayout();
    await waitFor(() => expect(container.querySelectorAll(".space-card")).toHaveLength(2));
    await waitFor(() => expect(createCalls()).toBe(2));
    const nodeA = container.querySelector<HTMLElement>('.space-card[data-card-id="a"] .terminal-instance');
    expect(nodeA).toBeTruthy();
    const resizeBaseline = resizeCalls();
    const scrollport = container.querySelector<HTMLElement>(".terminal-layout-scrollport")!;

    const setZoomWithWheel = async (target: number, current: number) => {
      const deltaY = -Math.log(target / current) / 0.00135;
      await act(async () => {
        fireEvent.wheel(scrollport, { deltaY, deltaMode: 0, clientX: 400, clientY: 300, ctrlKey: true });
      });
    };

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "100%" })); });
    await waitFor(() => expect(container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')?.dataset.fullZoom).toBe("true"));
    await setZoomWithWheel(0.2, 1);
    await waitFor(() => expect(container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')?.dataset.fullZoom).toBe("false"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "100%" })); });
    await waitFor(() => expect(container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')?.dataset.fullZoom).toBe("true"));
    await setZoomWithWheel(0.2, 1);
    await waitFor(() => expect(container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')?.dataset.fullZoom).toBe("false"));

    for (const name of ["Lanes", "Orbit", "Constellations"]) {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
      await waitFor(() => expect(container.querySelectorAll(".space-card")).toHaveLength(2));
    }
    expect(container.querySelector('.space-card[data-card-id="a"] .terminal-instance')).toBe(nodeA);
    expect(createCalls()).toBe(2);
    expect(resizeCalls()).toBe(resizeBaseline);

    // Below 100% the terminal box has pointer-events: none, so the card itself is the hit target.
    const cardA = container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')!;
    expect(cardA.dataset.interactive).toBeUndefined();
    expect(fireEvent.pointerDown(cardA, { button: 0, pointerId: 1, clientX: 300, clientY: 300 })).toBe(false);
    fireEvent.pointerUp(cardA, { button: 0, pointerId: 1, clientX: 300, clientY: 300 });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "100%" })); });
    await waitFor(() => expect(container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')?.dataset.interactive).toBe("true"));
    expect(fireEvent.pointerDown(container.querySelector<HTMLElement>('.space-card[data-card-id="a"] .terminal-instance')!, { button: 0, pointerId: 2, clientX: 300, clientY: 300 })).toBe(true);
  });

  it("keeps the same terminal DOM node when switching between Split and Space", async () => {
    let setMode: SetMode = () => {};
    const { container } = renderLayout((_mode, set) => { setMode = set; });
    await waitFor(() => expect(createCalls()).toBe(2));
    const node = container.querySelector(".terminal-instance");
    await act(async () => { setMode("tiled"); });
    await waitFor(() => expect(container.querySelectorAll(".space-card")).toHaveLength(0));
    expect(container.querySelector(".terminal-pane-body .terminal-instance")).toBe(node);
    await act(async () => { setMode("floating"); });
    await waitFor(() => expect(container.querySelectorAll(".space-card")).toHaveLength(2));
    expect(container.querySelector(".space-card-terminal .terminal-instance")).toBe(node);
    await wait(50);
    expect(createCalls()).toBe(2);
  });

  it("sleeps while nothing moves, runs in Orbit and adds up quick wheel steps", async () => {
    const { container } = renderLayout();
    await waitFor(() => expect(createCalls()).toBe(2));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "100%" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Lively" })); });
    await wait(150);
    const card = container.querySelector<HTMLElement>(".space-card")!;
    const paint = vi.spyOn(card.style, "setProperty");
    await wait(200);
    expect(paint).not.toHaveBeenCalled();

    const scrollport = container.querySelector(".terminal-layout-scrollport")!;
    await act(async () => {
      for (let step = 0; step < 5; step += 1) fireEvent.wheel(scrollport, { deltaY: 100, clientX: 400, clientY: 300, ctrlKey: true });
    });
    await waitFor(() => expect(Number(/scale\(([\d.]+)/.exec(card.style.transform)?.[1])).toBeLessThan(Math.exp(-0.00135 * 500) + 0.001), { timeout: 3000 });

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Orbit" })); });
    await wait(900);
    // The first terminal leads its group and sits still in the middle; the other one circles it.
    const circling = vi.spyOn(container.querySelectorAll<HTMLElement>(".space-card")[1].style, "setProperty");
    await wait(900);
    expect(circling).toHaveBeenCalled();
  });
});
