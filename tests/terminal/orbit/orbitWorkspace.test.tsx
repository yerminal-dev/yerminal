import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(), isTauri: vi.fn(() => true), listen: vi.fn(async () => () => {}),
  open: vi.fn(async () => null), revealItemInDir: vi.fn(async () => undefined), openUrl: vi.fn(async () => undefined),
  readText: vi.fn(async () => null), writeText: vi.fn(async () => undefined), onFocusChanged: vi.fn(async () => () => {}),
  resizes: [] as Array<{ cols: number; rows: number }>, focusCalls: 0,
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
    buffer = { active: { length: 0, getLine: () => undefined } };
    loadAddon(addon: { terminal?: unknown }) { addon.terminal = this; }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; tauri.resizes.push({ cols, rows }); }
    open(element: HTMLElement) { this.element = element; }
    writeln() {}
    write() {}
    focus() { tauri.focusCalls += 1; }
    blur() {}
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
    terminal: { element: HTMLElement | null; resize: (cols: number, rows: number) => void } | undefined;
    fit() {
      const hidden = Boolean(this.terminal?.element?.closest("[hidden]"));
      this.terminal?.resize(hidden ? 11 : 120, hidden ? 5 : 40);
    }
  },
}));
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));

import App from "../../../src/App";
import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { publishTerminalLines, resetTerminalPreviews } from "../../../src/features/terminal/space/spacePreviewStore";
import { clearTerminalAttention, markTerminalAttention, resetTerminalAttention, terminalAttentionIds } from "../../../src/features/terminal/terminalAttentionStore";
import { orbitPrefsStorageKey } from "../../../src/features/terminal/orbit/orbitPrefs";
import { getSpaceLook } from "../../../src/features/terminal/space/spaceViewStore";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";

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

function renderLayout(overrides: Partial<Parameters<typeof TerminalWorkspaceLayout>[0]> = {}) {
  let setMode: (mode: "tiled" | "floating") => void = () => {};
  const props = layoutProps({ ...overrides, onModeState: (_mode, setter) => { setMode = setter; } });
  const view = render(<TerminalWorkspaceLayout {...props} />);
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
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => (command === "attach_terminal_output" ? { events: [], throughSequence: 0 } : undefined));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768, toJSON: () => ({}),
  } as DOMRect);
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

    fireEvent.click(view.container.querySelector('.orbit-card[data-orbit-card-id="a"]')!);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(dialog.querySelector(".terminal-instance")).toBe(nodeA));
    expect(nodeA!.hidden).toBe(false);
    expect(nodeB!.hidden).toBe(true);
    expect(terminalAttentionIds().has("a")).toBe(false);
    expect(getSpaceLook()).toEqual({ workspaceId: "w-orbit", selectedId: "a", selectedNearOnScreen: true });
    await waitFor(() => expect(tauri.focusCalls).toBeGreaterThan(0));

    fireEvent.click(within(dialog).getByRole("button", { name: "Minimise" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    expect(view.container.querySelector('[data-orbit-parking="a"] .terminal-instance')).toBe(nodeA);
    expect(nodeA!.hidden).toBe(true);
    expect(getSpaceLook().selectedId).toBeNull();
    expect(screen.getByTitle("Restore a")).toBeInTheDocument();

    setMode("tiled");
    await waitFor(() => expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="a"] .terminal-instance')).toBe(nodeA));
    expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="b"] .terminal-instance')).toBe(nodeB);
    expect(createCalls()).toBe(2);
    expect(tauri.resizes.some((size) => size.cols === 11 || size.rows === 5)).toBe(false);
  });

  it("sends an offered choice once without Enter and ignores it after the question changes", async () => {
    const user = userEvent.setup();
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const waiting = [terminal("a", { agentStatus: "waiting" })];
    const view = renderLayout({ terminals: waiting, visibleTerminalIds: ["a"], groups: [{ ...group, terminalIds: ["a"] }] });
    await waitFor(() => expect(createCalls()).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    act(() => { publishTerminalLines("a", ["Run the tests now?", "1. Yes", "2. No"]); markTerminalAttention("a"); });
    const yes = await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 });
    await user.dblClick(yes);
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    expect(writeCalls()[0][1]).toEqual({ sessionId: "a", data: "1" });
    expect(terminalAttentionIds().has("a")).toBe(false);

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 330)); });
    act(() => { publishTerminalLines("a", ["Another question?", "1. Maybe", "2. Cancel"]); });
    fireEvent.click(yes);
    expect(writeCalls()).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "1. Maybe" })).toBeInTheDocument(), { timeout: 1500 });
    expect(writeCalls()).toHaveLength(1);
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
