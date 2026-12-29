import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, createRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const tauri = vi.hoisted(() => ({
  invoke: vi.fn(), isTauri: vi.fn(() => true), listen: vi.fn(async () => () => {}), open: vi.fn(async () => null),
  revealItemInDir: vi.fn(async () => undefined), openUrl: vi.fn(async () => undefined), readText: vi.fn(async () => null),
  writeText: vi.fn(async () => undefined), onFocusChanged: vi.fn(async () => () => {}), resizes: [] as Array<{ cols: number; rows: number }>, focusCalls: 0, liveBuffers: new Map<string, string[]>(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauri.invoke, isTauri: tauri.isTauri,
  Channel: class { id = 1; onmessage: unknown; constructor(onmessage?: unknown) { this.onmessage = onmessage; } },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: tauri.onFocusChanged }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: tauri.open }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: tauri.openUrl, revealItemInDir: tauri.revealItemInDir }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readText: tauri.readText, writeText: tauri.writeText }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() { return { dispose() {} }; } dispose() {} } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    element: HTMLElement | null = null;
    sessionId = "";
    get buffer() {
      const lines = tauri.liveBuffers.get(this.sessionId) ?? [];
      return { active: { length: lines.length, getLine: (index: number) => lines[index] === undefined ? undefined : { translateToString: () => lines[index] } } };
    }
    loadAddon(addon: { terminal?: unknown }) { addon.terminal = this; }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; tauri.resizes.push({ cols, rows }); }
    open(element: HTMLElement) {
      this.element = element;
      this.sessionId = (element.closest(".terminal-instance")?.getAttribute("aria-label") ?? "").replace(/^Terminal /, "");
    }
    writeln() {} write() {} blur() {} onData() {} dispose() {} attachCustomKeyEventHandler() {} paste() {}
    focus() { tauri.focusCalls += 1; }
    hasSelection() { return false; } getSelection() { return ""; } clearSelection() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { element: HTMLElement | null; resize: (cols: number, rows: number) => void } | undefined;
    fit() {
      const host = this.terminal?.element;
      const hidden = Boolean(host?.closest("[hidden]"));
      const width = host?.clientWidth ?? 1024;
      const height = host?.clientHeight ?? 768;
      this.terminal?.resize(hidden ? 11 : Math.max(2, Math.floor(width / 8)), hidden ? 5 : Math.max(2, Math.floor(height / 16)));
    }
  },
}));
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));
import App from "../../../src/App";
import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { OrbitView } from "../../../src/features/terminal/orbit/OrbitView";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { publishTerminalLines, resetTerminalPreviews } from "../../../src/features/terminal/space/spacePreviewStore";
import { clearTerminalAttention, markTerminalAttention, resetTerminalAttention, terminalAttentionIds } from "../../../src/features/terminal/terminalAttentionStore";
import { orbitPrefsStorageKey } from "../../../src/features/terminal/orbit/orbitPrefs";
import { getSpaceLook } from "../../../src/features/terminal/space/spaceViewStore";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";
import type { OrbitCardData } from "../../../src/features/terminal/orbit/orbitTypes";
const terminal = (id: string, overrides: Partial<TerminalSession> = {}): TerminalSession => ({
  id, name: id, shell: "bash", shellLabel: "bash", workingDirectory: null, exited: false, openedAt: Date.now() - 60_000, ...overrides,
});
const terminals = [terminal("a"), terminal("b")];
const group = { id: "g1", name: "Group 1", layout: null, activeTerminalId: "a", terminalIds: ["a", "b"] };
function layoutProps(overrides: Partial<Parameters<typeof TerminalWorkspaceLayout>[0]> = {}): Parameters<typeof TerminalWorkspaceLayout>[0] {
  const noop = () => {};
  return {
    layout: null, focusedTerminalId: null, terminals, visibleTerminalIds: ["a", "b"], workspaceId: "w-orbit",
    onDockToTiledLayout: noop, onModeState: noop, activeTerminalId: "a", onFocus: noop, onExit: noop, onClose: noop,
    onMove: noop, onResize: noop, groups: [group], activeGroupId: "g1", editingTerminalId: null, terminalNameDraft: "",
    nameInputRef: createRef<HTMLInputElement>(), onBeginRename: noop, onChangeRenameDraft: noop, onSaveRename: noop,
    onCancelRename: noop, onMoveToGroup: noop, onSplit: noop, onToggleFocus: noop, ...overrides,
  };
}
function renderLayout(overrides: Partial<Parameters<typeof TerminalWorkspaceLayout>[0]> = {}, wrap: (node: ReactNode) => ReactNode = (node) => node) {
  let setMode: (mode: "tiled" | "floating") => void = () => {};
  const props = layoutProps({ ...overrides, onModeState: (_mode, setter) => { setMode = setter; } });
  const view = render(wrap(<TerminalWorkspaceLayout {...props} />));
  return { view, props, setMode: (mode: "tiled" | "floating") => act(() => setMode(mode)) };
}
const createCalls = () => tauri.invoke.mock.calls.filter(([command]) => command === "create_terminal").length;
const writeCalls = () => tauri.invoke.mock.calls.filter(([command]) => command === "write_terminal");
const resizeCalls = () => tauri.invoke.mock.calls.filter(([command]) => command === "resize_terminal");
beforeEach(() => {
  localStorage.clear();
  resetTerminalPreviews();
  resetTerminalAttention();
  tauri.resizes.length = 0;
  tauri.focusCalls = 0;
  tauri.liveBuffers.clear();
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => (command === "attach_terminal_output" ? { events: [], throughSequence: 0 } : undefined));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.closest(".orbit-dialog-terminal") ? 600 : 1024; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.closest(".orbit-dialog-terminal") ? 300 : 768; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => {
  cleanup();
  resetTerminalPreviews();
  resetTerminalAttention();
  vi.restoreAllMocks();
});
describe("orbit workspace integration", () => {
  it("keeps each terminal DOM node through Split, Free, dialog, minimise and back to Split", async () => {
    const splitLayout = { type: "split" as const, id: "split", direction: "horizontal" as const, ratio: 0.5, children: [{ type: "terminal" as const, sessionId: "a" }, { type: "terminal" as const, sessionId: "b" }] };
    const { view, setMode } = renderLayout({ layout: splitLayout });
    await waitFor(() => expect(createCalls()).toBe(2));
    const nodeA = view.container.querySelector<HTMLElement>('.terminal-pane-frame[data-terminal-id="a"] .terminal-instance');
    const nodeB = view.container.querySelector<HTMLElement>('.terminal-pane-frame[data-terminal-id="b"] .terminal-instance');
    expect(nodeA).toBeTruthy();
    expect(nodeB).toBeTruthy();
    markTerminalAttention("a");
    setMode("floating");
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    expect(view.container.querySelector(".space-scene, .space-toolbar, .space-minimap")).toBeNull();
    expect(view.container.querySelector(".terminal-instance")?.closest(".orbit-pane-parking")).toBeTruthy();
    expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="a"] .terminal-instance')).toBeNull();
    expect(view.container.querySelector('[data-orbit-parking="a"] .terminal-instance')).toBe(nodeA);
    expect(nodeA!.hidden).toBe(true);
    const cardA = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
    expect(cardA.getAttribute("tabindex")).toBeNull();
    expect(within(cardA).getByRole("button", { name: "Open terminal" })).toBeInTheDocument();
    fireEvent.click(view.container.querySelector('.orbit-card[data-orbit-card-id="a"]')!);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(dialog.querySelector(".terminal-instance")).toBe(nodeA));
    expect(nodeA!.hidden).toBe(false);
    expect(nodeB!.hidden).toBe(true);
    expect(terminalAttentionIds().has("a")).toBe(false);
    expect(getSpaceLook()).toEqual({ workspaceId: "w-orbit", selectedId: "a", selectedNearOnScreen: true });
    await waitFor(() => expect(tauri.focusCalls).toBeGreaterThan(0));
    await waitFor(() => expect(resizeCalls()).toHaveLength(1));
    expect(resizeCalls()[0][1]).toEqual({ sessionId: "a", cols: 75, rows: 18 });
    fireEvent.click(within(dialog).getByRole("button", { name: "Minimise" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    expect(view.container.querySelector('[data-orbit-parking="a"] .terminal-instance')).toBe(nodeA);
    expect(nodeA!.hidden).toBe(true);
    expect(resizeCalls()).toHaveLength(1);
    expect(getSpaceLook().selectedId).toBeNull();
    expect(screen.getByTitle("Restore a")).toBeInTheDocument();
    setMode("tiled");
    await waitFor(() => expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="a"] .terminal-instance')).toBe(nodeA));
    expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="b"] .terminal-instance')).toBe(nodeB);
    expect(createCalls()).toBe(2);
    expect(tauri.resizes.some((size) => size.cols === 11 || size.rows === 5)).toBe(false);
  });
  it("uses the live buffer and prompt identity for answer buttons, sends once without Enter and locks until the screen changes", async () => {
    const user = userEvent.setup();
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const waiting = [terminal("a", { agentStatus: "waiting" })];
    const view = renderLayout({ terminals: waiting, visibleTerminalIds: ["a"], groups: [{ ...group, terminalIds: ["a"] }] });
    await waitFor(() => expect(createCalls()).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    const filler = Array.from({ length: 37 }, (_, index) => `output ${index + 1}`);
    const firstPrompt = [...filler, "Run the tests now?", "❯ 1. Yes", "2. No"];
    const secondPrompt = [...filler, "Deploy to production?", "❯ 1. Yes", "2. No"];
    tauri.liveBuffers.set("a", firstPrompt);
    act(() => { publishTerminalLines("a", firstPrompt.slice(-32)); markTerminalAttention("a"); });
    const yes = await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 });
    expect(view.view.container.querySelector(".orbit-card-task")?.textContent).toBe("Run the tests now?");
    expect(view.view.container.querySelector(".orbit-card-lines")?.textContent).toBe("40 lines");
    expect(view.view.container.querySelector(".orbit-summary")?.textContent).toBe("1 terminal · 1 in orbit");
    tauri.liveBuffers.set("a", secondPrompt);
    fireEvent.click(yes);
    expect(writeCalls()).toHaveLength(0);
    expect(view.view.container.querySelector(".orbit-card-task")?.textContent).toBe("Deploy to production?");
    const refreshedYes = screen.getByRole("button", { name: "1. Yes" });
    tauri.liveBuffers.set("a", ["working hard now, no question"]);
    fireEvent.click(refreshedYes);
    expect(writeCalls()).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole("button", { name: "1. Yes" })).not.toBeInTheDocument());
    tauri.liveBuffers.set("a", firstPrompt);
    act(() => { publishTerminalLines("a", firstPrompt.slice(-32)); });
    await user.dblClick(await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 }));
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    expect(writeCalls()[0][1]).toEqual({ sessionId: "a", data: "1" });
    expect(terminalAttentionIds().has("a")).toBe(false);
    await waitFor(() => expect(screen.queryByRole("button", { name: "1. Yes" })).not.toBeInTheDocument());
    const changedOther = [...firstPrompt.slice(0, 2), "output 3 changed", ...firstPrompt.slice(3)];
    tauri.liveBuffers.set("a", changedOther);
    act(() => { publishTerminalLines("a", changedOther.slice(-32)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(screen.queryByRole("button", { name: "1. Yes" })).not.toBeInTheDocument();
    expect(writeCalls()).toHaveLength(1);
    tauri.liveBuffers.set("a", secondPrompt);
    act(() => { publishTerminalLines("a", secondPrompt.slice(-32)); });
    const nextYes = await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 });
    expect(view.view.container.querySelector(".orbit-card-task")?.textContent).toBe("Deploy to production?");
    fireEvent.click(nextYes);
    await waitFor(() => expect(writeCalls()).toHaveLength(2));
    expect(writeCalls()[1][1]).toEqual({ sessionId: "a", data: "1" });
    view.view.unmount();
  });
  it("keeps minimised ids across remounts and restores them from the dock", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const first = renderLayout();
    await waitFor(() => expect(first.view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    fireEvent.click(within(first.view.container.querySelector('.orbit-card[data-orbit-card-id="a"]') as HTMLElement).getByRole("button", { name: "Minimise a" }));
    await waitFor(() => expect(first.view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(orbitPrefsStorageKey("w-orbit")) ?? "{}").minimizedIds).toEqual(["a"]));
    first.view.unmount();
    const second = renderLayout();
    await waitFor(() => expect(second.view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    expect(screen.getByTitle("Restore a")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Restore a"));
    await waitFor(() => expect(second.view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(orbitPrefsStorageKey("w-orbit")) ?? "{}").minimizedIds).toEqual([]));
    second.view.unmount();
    const third = renderLayout();
    await waitFor(() => expect(third.view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    expect(screen.getByText("No minimised terminals")).toBeInTheDocument();
    third.view.unmount();
  });
  it("keeps a closed terminal's saved id while restoring and drops it once restoring ends", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    localStorage.setItem(orbitPrefsStorageKey("w-orbit"), JSON.stringify({ minimizedIds: ["b"], running: true, speed: 1 }));
    const view = renderLayout({ terminals: [terminal("a")], visibleTerminalIds: ["a"], groups: [{ ...group, terminalIds: ["a"] }], restoringTerminals: true });
    await waitFor(() => expect(view.view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    expect(JSON.parse(localStorage.getItem(orbitPrefsStorageKey("w-orbit")) ?? "{}").minimizedIds).toEqual(["b"]);
    view.view.rerender(<TerminalWorkspaceLayout {...view.props} restoringTerminals={false} />);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(orbitPrefsStorageKey("w-orbit")) ?? "{}").minimizedIds).toEqual([]));
  });
  it.each([true, false])("keeps Tab and Shift+Tab in the dialog terminal (choices=%s)", async (withChoices) => {
    const waiting: OrbitCardData = { id: "a", name: "a", role: "Agent", status: withChoices ? "waiting" : "running", time: withChoices ? "Waiting" : "3m", task: "Question?", lineCount: 2, choices: withChoices ? [{ label: "Yes", input: "1" }, { label: "No", input: "2" }] : [], satellite: false, childCount: 0, minimized: false };
    render(<OrbitView cards={[waiting]} engine={createOrbitEngine()} prefs={{ minimizedIds: [], running: true, speed: 1 }} openId="a" onOpen={vi.fn()} onCloseDialog={vi.fn()} onPrefsChange={vi.fn()} onToggleIdle={vi.fn()} onChoice={vi.fn()} onCardMenu={vi.fn()} terminalSlot={<textarea aria-label="terminal input" />} />);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    expect(dialog.querySelector(".orbit-dialog-resize")).toBeNull();
    const terminal = within(dialog).getByLabelText("terminal input") as HTMLTextAreaElement;
    terminal.focus();
    expect(fireEvent.keyDown(terminal, { key: "Tab" })).toBe(true);
    expect(terminal).toHaveFocus();
    expect(fireEvent.keyDown(terminal, { key: "Tab", shiftKey: true })).toBe(true);
    expect(terminal).toHaveFocus();
  });
  it("clears hover when the hovered card is minimised, so the orbit is not dimmed or paused", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view } = renderLayout();
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const cardA = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
    fireEvent.pointerEnter(cardA);
    await waitFor(() => expect(view.container.querySelector('.orbit-card[data-orbit-card-id="b"]')).toHaveClass("is-dimmed"));
    fireEvent.click(within(cardA).getByRole("button", { name: "Minimise a" }));
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const remaining = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="b"]')!;
    expect(remaining).not.toHaveClass("is-dimmed");
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("false"));
  });
  it("stops animation frames while the dialog is open and while the orbit is paused", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view } = renderLayout();
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    fireEvent.click(within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "Open terminal" }));
    await screen.findByRole("dialog", { name: "a" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    const openFrames = vi.spyOn(window, "requestAnimationFrame");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
    expect(openFrames).not.toHaveBeenCalled();
    openFrames.mockRestore();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    fireEvent.click(screen.getByRole("button", { name: /Orbit/ }));
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
    const pausedFrames = vi.spyOn(window, "requestAnimationFrame");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });
    expect(pausedFrames).not.toHaveBeenCalled();
  });
  it("keeps the open dialog terminal after Split and back to Free in StrictMode", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view, setMode } = renderLayout({}, (node) => <StrictMode>{node}</StrictMode>);
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const nodeA = view.container.querySelector('.orbit-pane-parking[data-orbit-parking="a"] .terminal-instance');
    expect(nodeA).not.toBeNull();
    fireEvent.click(view.container.querySelector('.orbit-card[data-orbit-card-id="a"]')!);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(dialog.querySelector(".terminal-instance")).toBe(nodeA));
    setMode("tiled");
    await waitFor(() => expect(view.container.querySelector(".orbit-card")).toBeNull());
    setMode("floating");
    const reopened = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(reopened.querySelector(".terminal-instance")).toBe(nodeA));
  });
  it("moves focus to the minimised chip when a terminal is minimised from its dialog", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view } = renderLayout();
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const open = within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "Open terminal" });
    open.focus();
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Minimise" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(view.container.querySelector('[data-orbit-dock-chip="a"]')));
  });
  it("pauses on keyboard focus inside a card and resumes when focus leaves", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view } = renderLayout();
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const open = within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "Open terminal" });
    open.focus();
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
    open.blur();
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("false"));
  });
  it("returns focus to the stage when the open terminal closes", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view, props } = renderLayout();
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const open = within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "Open terminal" });
    open.focus();
    fireEvent.click(open);
    await screen.findByRole("dialog", { name: "a" });
    view.rerender(<TerminalWorkspaceLayout {...props} terminals={[terminals[1]]} visibleTerminalIds={["b"]} groups={[{ ...group, terminalIds: ["b"] }]} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(view.container.querySelector(".orbit-stage")));
  });
  it("returns a dropped card while paused and snaps it back with reduced motion", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const first = renderLayout();
    await waitFor(() => expect(first.view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    await waitFor(() => expect(first.view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("false"));
    fireEvent.click(screen.getByRole("button", { name: /Orbit/ }));
    await waitFor(() => expect(first.view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
    const card = first.view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
    const initial = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(card.style.transform)!;
    const dx = 512 - Number(initial[1]);
    const dy = 384 - Number(initial[2]);
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(card, { pointerId: 1, clientX: 500 + dx, clientY: 400 + dy });
    const dropped = card.style.transform;
    fireEvent.pointerUp(card, { pointerId: 1, clientX: 500 + dx, clientY: 400 + dy });
    await waitFor(() => expect(card.style.transform).not.toBe(dropped), { timeout: 3000 });
    first.view.unmount();
    localStorage.removeItem(orbitPrefsStorageKey("w-orbit"));
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} }) });
    try {
      const reduced = renderLayout();
      await waitFor(() => expect(reduced.view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
      await waitFor(() => expect(reduced.view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
      const reducedCard = reduced.view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
      const reducedStart = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(reducedCard.style.transform)!;
      const rdx = 512 - Number(reducedStart[1]);
      const rdy = 384 - Number(reducedStart[2]);
      fireEvent.pointerDown(reducedCard, { button: 0, pointerId: 2, clientX: 500, clientY: 400 });
      fireEvent.pointerMove(reducedCard, { pointerId: 2, clientX: 500 + rdx, clientY: 400 + rdy });
      const reducedDropped = reducedCard.style.transform;
      fireEvent.pointerUp(reducedCard, { pointerId: 2, clientX: 500 + rdx, clientY: 400 + rdy });
      expect(reducedCard.style.transform).not.toBe(reducedDropped);
      reduced.view.unmount();
    } finally {
      Object.defineProperty(window, "matchMedia", { configurable: true, value: original });
    }
  });
  it("opens the dialog, restoring a minimised terminal, when it is selected in the sidebar", async () => {
    const user = userEvent.setup();
    localStorage.setItem("yerminal.app-settings.v1", JSON.stringify({ terminalUseDefaults: true }));
    localStorage.setItem("yerminal.terminal-workspaces", JSON.stringify({
      workspaces: [{ id: "workspace-1", name: "Workspace 1", rootPath: "C:/repo", folderPaths: ["C:/repo"] }], activeId: "workspace-1",
    }));
    render(<App />);
    await waitFor(() => expect(createCalls()).toBe(1));
    const freeButton = [...document.querySelectorAll<HTMLButtonElement>(".floating-terminal-mode-toggle button")].find((button) => button.textContent?.trim() === "Free");
    expect(freeButton).toBeTruthy();
    fireEvent.click(freeButton!);
    await waitFor(() => expect(document.querySelectorAll(".orbit-card")).toHaveLength(1));
    const name = document.querySelector<HTMLElement>(".orbit-card")!.getAttribute("aria-label") ?? "";
    fireEvent.click(within(document.querySelector<HTMLElement>(".orbit-card")!).getByRole("button", { name: /^Minimise / }));
    await waitFor(() => expect(document.querySelectorAll(".orbit-card")).toHaveLength(0));
    const sidebarEntry = screen.getByRole("button", { name: `Select terminal ${name}` });
    await user.click(sidebarEntry);
    const dialog = await screen.findByRole("dialog", { name });
    expect(within(dialog).getByRole("button", { name: "Back to orbit" })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector(".orbit-dock-empty")?.textContent).toBe("No minimised terminals"));
    expect(document.querySelector('.orbit-card[data-orbit-card-id]')).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.contextMenu(document.querySelector<HTMLElement>(".orbit-card")!);
    const menu = await screen.findByRole("menu", { name: `${name} actions` });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Rename", "Split right", "Close"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const rename = await screen.findByRole("textbox", { name: `New name for ${name}` });
    await waitFor(() => expect(rename).toHaveFocus());
    await user.clear(rename);
    await user.type(rename, "Orbit shell{Enter}");
    await waitFor(() => expect(document.querySelector(".orbit-card-name")?.textContent).toBe("Orbit shell"));
  });
});
