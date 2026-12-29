import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
  terminals: [] as Array<{
    textarea: HTMLTextAreaElement | null;
    dataListeners: Array<(data: string) => void>;
    focus: () => void;
    blur: () => void;
  }>,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: state.invoke, isTauri: state.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: vi.fn(async () => () => {}) }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock("../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose() {} }) }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    terminal: { resize: (cols: number, rows: number) => void } | undefined;
    fit() { this.terminal?.resize(80, 24); }
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    element: HTMLElement | null = null;
    textarea: HTMLTextAreaElement | null = null;
    dataListeners: Array<(data: string) => void> = [];
    buffer = { active: { length: 0, getLine: () => undefined, viewportY: 0, baseY: 0 } };
    constructor(options?: Record<string, unknown>) { this.options = { ...(options ?? {}) }; }
    loadAddon(addon: { terminal?: unknown }) { addon.terminal = this; }
    resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
    open(host: HTMLElement) {
      const root = document.createElement("div");
      root.className = "xterm";
      const textarea = document.createElement("textarea");
      textarea.className = "xterm-helper-textarea";
      textarea.setAttribute("aria-label", "Terminal input");
      root.appendChild(textarea);
      host.appendChild(root);
      this.element = root;
      this.textarea = textarea;
      const emit = (data: string) => { for (const listener of this.dataListeners) listener(data); };
      textarea.addEventListener("keydown", (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key === "Enter") emit("\r");
        else if (event.key === "Backspace") emit("\x7f");
        else if (event.key.length === 1) emit(event.key);
      });
    }
    focus() { this.textarea?.focus(); }
    blur() { this.textarea?.blur(); }
    onData(callback: (data: string) => void) { this.dataListeners.push(callback); return { dispose() {} }; }
    onWriteParsed() { return { dispose() {} }; }
    onScroll() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    attachCustomKeyEventHandler() {}
    writeln() {}
    write() {}
    hasSelection() { return false; }
    getSelection() { return ""; }
    clearSelection() {}
    paste() {}
    dispose() { this.textarea?.remove(); }
  },
}));

import App from "../../src/App";

const writes = () => state.invoke.mock.calls.filter(([command]) => command === "write_terminal");
const inputByName = (name: string) => screen.getByRole("textbox", { name: `New name for ${name}` }) as HTMLInputElement;
const menuRename = async (element: HTMLElement) => {
  fireEvent.contextMenu(element);
  const menu = await screen.findByRole("menu", { name: /actions$/ });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
};
const typeAndVerifyNoPty = async (user: ReturnType<typeof userEvent.setup>, input: HTMLInputElement, text: string) => {
  await user.clear(input);
  await user.type(input, text);
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 80)); });
  expect(input).toHaveValue(text);
  expect(input).toHaveFocus();
  expect(writes()).toHaveLength(0);
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("yerminal.app-settings.v1", JSON.stringify({ terminalUseDefaults: true }));
  localStorage.setItem("yerminal.terminal-workspaces", JSON.stringify({
    workspaces: [{ id: "workspace-1", name: "Workspace 1", rootPath: "C:/repo", folderPaths: ["C:/repo"] }],
    activeId: "workspace-1",
  }));
  state.terminals.length = 0;
  state.invoke.mockReset();
  state.invoke.mockImplementation(async (command: string) => {
    if (command === "attach_terminal_output") return { events: [] };
    if (command === "list_workspace_directory") return [];
    if (command === "terminal_resource_usage") return [];
    return undefined;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderFree() {
  render(<App />);
  await waitFor(() => expect(state.invoke).toHaveBeenCalledWith("create_terminal", expect.anything()));
  await waitFor(() => expect(document.querySelectorAll(".xterm-instance, .terminal-instance").length).toBeGreaterThan(0));
  await waitFor(() => expect(document.querySelectorAll(".orbit-card, .terminal-pane-frame").length).toBeGreaterThan(0));
  const free = [...document.querySelectorAll<HTMLButtonElement>(".floating-terminal-mode-toggle button")].find((button) => button.textContent?.trim() === "Free");
  fireEvent.click(free!);
  await waitFor(() => expect(document.querySelectorAll(".orbit-card")).toHaveLength(1));
  await waitFor(() => expect(document.querySelector(".xterm-helper-textarea")).toBeTruthy());
}

describe("rename fields in Free do not hand focus to the terminal", () => {
  it("keeps focus while renaming from the card menu, saves on Enter and returns focus to the dialog", async () => {
    const user = userEvent.setup();
    await renderFree();
    const card = document.querySelector<HTMLElement>(".orbit-card")!;
    const name = card.getAttribute("aria-label")!;
    await menuRename(card);
    const input = await screen.findByRole("textbox", { name: `New name for ${name}` }) as HTMLInputElement;
    await waitFor(() => expect(input).toHaveFocus());
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 80)); });
    expect(input).toHaveFocus();
    expect(input.isConnected).toBe(true);
    await typeAndVerifyNoPty(user, input, "renamed one");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: `New name for ${name}` })).not.toBeInTheDocument());
    await waitFor(() => expect(document.querySelector(".orbit-card-name")?.textContent).toBe("renamed one"));
    expect(writes()).toHaveLength(0);
    expect(document.activeElement?.closest(".orbit-dialog")).toBeTruthy();
  });

  it("keeps focus while renaming from the sidebar, cancels on Escape and never writes to the PTY", async () => {
    const user = userEvent.setup();
    await renderFree();
    const sidebarEntry = document.querySelector<HTMLElement>(".ts-card")!;
    const name = document.querySelector<HTMLElement>(".orbit-card")!.getAttribute("aria-label")!;
    await menuRename(sidebarEntry);
    const input = await screen.findByRole("textbox", { name: `New name for ${name}` }) as HTMLInputElement;
    await waitFor(() => expect(input).toHaveFocus());
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 80)); });
    expect(input).toHaveFocus();
    await typeAndVerifyNoPty(user, input, "cancel me");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: `New name for ${name}` })).not.toBeInTheDocument());
    expect(document.querySelector(".orbit-card-name")?.textContent).toBe(name);
    expect(writes()).toHaveLength(0);
    expect(document.activeElement?.closest(".orbit-dialog")).toBeTruthy();
  });

  it("keeps focus while renaming from an already open dialog, saves on Enter and keeps the terminal focused", async () => {
    const user = userEvent.setup();
    await renderFree();
    const card = document.querySelector<HTMLElement>(".orbit-card")!;
    const name = card.getAttribute("aria-label")!;
    fireEvent.click(within(card).getByRole("button", { name: "Open terminal" }));
    const dialog = await screen.findByRole("dialog", { name });
    const terminalTextarea = dialog.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")!;
    await waitFor(() => expect(document.activeElement).toBe(terminalTextarea));
    await menuRename(document.querySelector<HTMLElement>(".ts-card")!);
    const input = await screen.findByRole("textbox", { name: `New name for ${name}` }) as HTMLInputElement;
    await waitFor(() => expect(input).toHaveFocus());
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 80)); });
    expect(input).toHaveFocus();
    await typeAndVerifyNoPty(user, input, "dialog rename");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: `New name for ${name}` })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "dialog rename" })).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
    expect(document.activeElement?.closest(".orbit-dialog")).toBeTruthy();
  });
});
