import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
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
const preview = vi.hoisted(() => ({ onLinesRead: null as null | (() => void) }));
vi.mock("../../../src/features/terminal/space/spacePreviewStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/features/terminal/space/spacePreviewStore")>();
  return { ...actual, getTerminalPreviewLines: (sessionId: string) => { preview.onLinesRead?.(); return actual.getTerminalPreviewLines(sessionId); } };
});
import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { publishTerminalLines, resetTerminalPreviews } from "../../../src/features/terminal/space/spacePreviewStore";
import { markTerminalAttention, resetTerminalAttention } from "../../../src/features/terminal/terminalAttentionStore";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";

const terminal = (id: string, overrides: Partial<TerminalSession> = {}): TerminalSession => ({
  id, name: id, shell: "bash", shellLabel: "bash", workingDirectory: null, exited: false, openedAt: Date.now() - 60_000, ...overrides,
});
const group = { id: "g1", name: "Group 1", layout: null, activeTerminalId: "a", terminalIds: ["a"] };
function renderLayout(terminals: TerminalSession[] = [terminal("a", { agentStatus: "waiting" })]) {
  const noop = () => {};
  const ids = terminals.map((item) => item.id);
  let setMode: (mode: "tiled" | "floating") => void = () => {};
  const props: Parameters<typeof TerminalWorkspaceLayout>[0] = {
    layout: null, focusedTerminalId: null, terminals, visibleTerminalIds: ids, workspaceId: "w-orbit",
    onDockToTiledLayout: noop, onModeState: (_mode, setter) => { setMode = setter; }, activeTerminalId: ids[0], onFocus: noop, onExit: noop, onClose: noop,
    onMove: noop, onResize: noop, groups: [{ ...group, activeTerminalId: ids[0], terminalIds: ids }], activeGroupId: "g1", editingTerminalId: null, terminalNameDraft: "",
    nameInputRef: createRef<HTMLInputElement>(), onBeginRename: noop, onChangeRenameDraft: noop, onSaveRename: noop,
    onCancelRename: noop, onMoveToGroup: noop, onSplit: noop, onToggleFocus: noop,
  };
  const wrap = (node: ReactNode) => <div className="app-shell">{node}</div>;
  const view = render(wrap(<TerminalWorkspaceLayout {...props} />));
  return { view, props, setMode: (mode: "tiled" | "floating") => act(() => setMode(mode)) };
}
const writeCalls = () => tauri.invoke.mock.calls.filter(([command]) => command === "write_terminal");

beforeEach(() => {
  localStorage.clear();
  resetTerminalPreviews();
  resetTerminalAttention();
  tauri.liveBuffers.clear();
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => (command === "attach_terminal_output" ? { events: [], throughSequence: 0 } : undefined));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.closest(".orbit-dialog-terminal") ? 600 : 1024; });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.closest(".orbit-dialog-terminal") ? 300 : 768; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { cleanup(); resetTerminalPreviews(); resetTerminalAttention(); vi.restoreAllMocks(); });

describe("orbit answer choices", () => {
  it("shows context and refuses to send when only the context changed", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout().view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const lines = ["Bash command", "Do you want to proceed?", "❯ 1. Yes", "2. No"];
    const live = ["DROP DATABASE", "Do you want to proceed?", "❯ 1. Yes", "2. No"];
    tauri.liveBuffers.set("a", lines);
    act(() => { publishTerminalLines("a", lines); markTerminalAttention("a"); });
    const yes = await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 });
    expect(view.container.querySelector(".orbit-card-context")?.textContent).toBe("Bash command");
    expect(view.container.querySelector(".orbit-card-context")?.getAttribute("title")).toBe("Bash command");
    tauri.liveBuffers.set("a", live);
    fireEvent.click(yes);
    expect(writeCalls()).toHaveLength(0);
    await waitFor(() => expect(view.container.querySelector(".orbit-card-context")?.textContent).toBe("DROP DATABASE"));
    expect(view.container.querySelector(".orbit-card-task")?.textContent).toBe("Do you want to proceed?");
    fireEvent.click(screen.getByRole("button", { name: "1. Yes" }));
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    expect(writeCalls()[0][1]).toEqual({ sessionId: "a", data: "1" });
  });

  it("does not pause or dim after pointer-opening a card and closing its dialog", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const original = Element.prototype.matches;
    let focusVisible = false;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
      if (selector === ":focus-visible") return focusVisible;
      return original.call(this, selector);
    });
    const view = renderLayout([terminal("a"), terminal("b")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const open = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!.querySelector<HTMLElement>(".orbit-card-open")!;
    open.focus();
    expect(view.container.querySelector(".orbit-card.is-dimmed")).toBeNull();
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(open).not.toHaveFocus());
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(open).toHaveFocus());
    expect(view.container.querySelector(".orbit-card.is-dimmed")).toBeNull();
    expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("false");
    void focusVisible;
  });

  it("still pauses and dims when a keyboard-focused card opens and closes its dialog", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const original = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
      if (selector === ":focus-visible") return true;
      return original.call(this, selector);
    });
    const view = renderLayout([terminal("a"), terminal("b")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const open = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!.querySelector<HTMLElement>(".orbit-card-open")!;
    open.focus();
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(open).not.toHaveFocus());
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-stage")!.dataset.paused).toBe("true"));
    expect(view.container.querySelector('.orbit-card[data-orbit-card-id="b"]')).toHaveClass("is-dimmed");
  });

  it("shows the prompt block's context, preferring the lines nearest the question, with the full text in the title", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout().view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const lines = [
      "I will check the files first.", "Read 3 files", "The build folder is stale.", "",
      "Bash command", "", "  rm -rf build", "  Remove the build folder", "  It deletes build output", "",
      "Do you want to proceed?", "❯ 1. Yes", "2. No",
    ];
    tauri.liveBuffers.set("a", lines);
    act(() => { publishTerminalLines("a", lines); markTerminalAttention("a"); });
    const context = await waitFor(() => {
      const node = view.container.querySelector(".orbit-card-context");
      expect(node).toBeTruthy();
      return node as HTMLElement;
    });
    expect(context.textContent).toBe("rm -rf build\nRemove the build folder\nIt deletes build output");
    expect(context.getAttribute("title")).toBe("rm -rf build\nRemove the build folder\nIt deletes build output");
  });

  it("sets the card waiting after a prompt answered by typing in its open dialog (no button lock exists)", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout().view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const card = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
    fireEvent.click(within(card).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name: "a" });
    const lines = ["Bash command", "rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No"];
    tauri.liveBuffers.set("a", lines);
    act(() => { publishTerminalLines("a", lines); });
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(view.container.querySelector(".orbit-card")?.getAttribute("data-status")).toBe("waiting"), { timeout: 1500 });
    await waitFor(() => expect(within(view.container.querySelector<HTMLElement>(".orbit-card")!).getByRole("button", { name: "1. Yes" })).toBeInTheDocument(), { timeout: 1500 });
  });


  it("marks a plain shell running on output activity and returns it to idle after the activity expires", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout([terminal("a")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const now = Date.now();
    publishTerminalLines("a", ["working"], now - 8_500);
    publishTerminalLines("a", ["still working"], now - 500);
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("running"), { timeout: 1500 });
    await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("idle"), { timeout: 2500 });
  });

  it("returns a plain shell to idle when its activity timer fires early and the clock moves on during the rebuild", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout([terminal("a")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const base = Date.now();
    const expires = base + 1_500;
    let clock = base;
    const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      publishTerminalLines("a", ["working"], base - 8_500);
      publishTerminalLines("a", ["still working"], base - 500);
      await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("running"), { timeout: 1500 });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
      clock = expires - 1;
      preview.onLinesRead = () => { clock = expires; preview.onLinesRead = null; };
      publishTerminalLines("a", ["still working again"], expires - 1);
      await waitFor(() => expect(view.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("idle"), { timeout: 2500 });
    } finally {
      preview.onLinesRead = null;
      clockSpy.mockRestore();
    }
  });

  it("keeps the terminal open in the dialog inactive and re-evaluates activity after the page becomes visible", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const first = renderLayout([terminal("a")]).view;
    await waitFor(() => expect(first.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const card = first.container.querySelector<HTMLElement>(".orbit-card")!;
    fireEvent.click(within(card).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name: "a" });
    let now = Date.now();
    publishTerminalLines("a", ["echo one"], now - 5_000);
    publishTerminalLines("a", ["echo two"], now - 500);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(card.getAttribute("data-status")).toBe("idle");
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(card.getAttribute("data-status")).toBe("running"), { timeout: 1500 });
    cleanup();
    resetTerminalPreviews();

    const second = renderLayout([terminal("a")]).view;
    await waitFor(() => expect(second.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    now = Date.now();
    publishTerminalLines("a", ["work one"], now - 9_000);
    publishTerminalLines("a", ["work two"], now - 100);
    await waitFor(() => expect(second.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("running"), { timeout: 1500 });
    let hidden = true;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1300)); });
    expect(second.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("running");
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(second.container.querySelector<HTMLElement>(".orbit-card")?.getAttribute("data-status")).toBe("idle"), { timeout: 1500 });
  });

  it("keeps an answered prompt locked and not waiting after its dialog is reopened and closed", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout([terminal("a")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const lines = ["Bash command", "rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No"];
    tauri.liveBuffers.set("a", lines);
    act(() => { publishTerminalLines("a", lines); markTerminalAttention("a"); });
    fireEvent.click(await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 }));
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    await waitFor(() => expect(view.container.querySelector(".orbit-card")?.getAttribute("data-status")).toBe("idle"), { timeout: 1500 });
    const card = view.container.querySelector<HTMLElement>(".orbit-card")!;
    fireEvent.click(within(card).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name: "a" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(view.container.querySelector(".orbit-card")?.getAttribute("data-status")).toBe("idle");
    expect(within(card).queryByRole("button", { name: "1. Yes" })).toBeNull();
  });

  it("marks a different command under the same question waiting and keeps locks per terminal", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const view = renderLayout([terminal("a"), terminal("b")]).view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const first = ["Bash command", "rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No"];
    const second = ["Bash command", "rm -rf other", "Do you want to proceed?", "❯ 1. Yes", "  2. No"];
    for (const id of ["a", "b"]) {
      tauri.liveBuffers.set(id, first);
      act(() => { publishTerminalLines(id, first); markTerminalAttention(id); });
    }
    const cardA = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!;
    const cardB = view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="b"]')!;
    await waitFor(() => expect(within(cardB).getByRole("button", { name: "1. Yes" })).toBeInTheDocument(), { timeout: 1500 });
    fireEvent.click(within(cardA).getByRole("button", { name: "1. Yes" }));
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    await waitFor(() => expect(within(cardA).queryByRole("button", { name: "1. Yes" })).toBeNull(), { timeout: 1500 });
    expect(within(cardB).getByRole("button", { name: "1. Yes" })).toBeInTheDocument();

    fireEvent.click(within(cardA).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name: "a" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(within(cardA).queryByRole("button", { name: "1. Yes" })).toBeNull();
    expect(within(cardB).getByRole("button", { name: "1. Yes" })).toBeInTheDocument();

    tauri.liveBuffers.set("a", second);
    act(() => { publishTerminalLines("a", second); });
    fireEvent.click(within(cardA).getByRole("button", { name: "Open terminal" }));
    const secondDialog = await screen.findByRole("dialog", { name: "a" });
    fireEvent.click(within(secondDialog).getByRole("button", { name: "Back to orbit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(view.container.querySelector('.orbit-card[data-orbit-card-id="a"]')?.getAttribute("data-status")).toBe("waiting"), { timeout: 1500 });
    await waitFor(() => expect(within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "1. Yes" })).toBeInTheDocument(), { timeout: 1500 });
    expect(within(cardB).getByRole("button", { name: "1. Yes" })).toBeInTheDocument();
  });

  it("portals the dialog into the app shell and unmounts it cleanly on Split and workspace switch while keeping the terminal node", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    writeSpaceDoc("w-other", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    const { view, props, setMode } = renderLayout([terminal("a"), terminal("b")]);
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(2));
    const appShell = view.container.querySelector<HTMLElement>(".app-shell")!;
    const scrollport = view.container.querySelector<HTMLElement>(".terminal-layout-scrollport")!;
    const nodeA = view.container.querySelector<HTMLElement>('[data-orbit-parking="a"] .terminal-instance');
    expect(nodeA).toBeTruthy();
    fireEvent.click(within(view.container.querySelector<HTMLElement>('.orbit-card[data-orbit-card-id="a"]')!).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name: "a" });
    expect(scrollport.contains(dialog)).toBe(false);
    expect(appShell.querySelector(".orbit-dialog-backdrop")?.parentElement).toBe(appShell);
    expect(dialog.contains(nodeA)).toBe(true);
    setMode("tiled");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(appShell.querySelector(".orbit-dialog-backdrop")).toBeNull();
    await waitFor(() => expect(view.container.querySelector('.terminal-pane-frame[data-terminal-id="a"] .terminal-instance')).toBe(nodeA));
    setMode("floating");
    const reopened = await screen.findByRole("dialog", { name: "a" });
    await waitFor(() => expect(reopened.querySelector(".terminal-instance")).toBe(nodeA));
    view.rerender(<div className="app-shell"><TerminalWorkspaceLayout {...props} workspaceId="w-other" /></div>);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.querySelector(".orbit-dialog-backdrop")).toBeNull();
    expect(nodeA?.isConnected).toBe(true);
  });

  it("releases the lock when the write fails so the answer can be retried", async () => {
    writeSpaceDoc("w-orbit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "write_terminal") throw new Error("closed");
      return command === "attach_terminal_output" ? { events: [], throughSequence: 0 } : undefined;
    });
    const view = renderLayout().view;
    await waitFor(() => expect(view.container.querySelectorAll(".orbit-card")).toHaveLength(1));
    const lines = ["Bash command", "Do you want to proceed?", "❯ 1. Yes", "2. No"];
    tauri.liveBuffers.set("a", lines);
    act(() => { publishTerminalLines("a", lines); markTerminalAttention("a"); });
    fireEvent.click(await screen.findByRole("button", { name: "1. Yes" }, { timeout: 1500 }));
    await waitFor(() => expect(writeCalls()).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "1. Yes" })).toBeInTheDocument();
  });
});
