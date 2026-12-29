import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
  listen: vi.fn(async () => () => {}),
  onFocusChanged: vi.fn(async () => () => {}),
  open: vi.fn(async () => null),
  confirm: vi.fn(async () => true),
  revealItemInDir: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: tauri.onFocusChanged }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: tauri.open, confirm: tauri.confirm }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: tauri.revealItemInDir }));
vi.mock("../../src/features/terminal/TerminalPane", async () => {
  const React = await import("react");
  return {
    default: ({ sessionId }: { sessionId: string }) => React.createElement("div", { "data-testid": "mock-terminal", "data-session-id": sessionId }),
  };
});

import App from "../../src/App";
import { TerminalsSidebar } from "../../src/features/terminal/TerminalsSidebar";
import type { TerminalGroup } from "../../src/features/terminal/terminalWorkspaceActions";

type User = ReturnType<typeof userEvent.setup>;
type SeededGroup = { id: string; name: string };

const STORAGE_KEY = "yerminal.terminal-workspaces";

function seedWorkspace(groups: SeededGroup[], activeGroupId: string) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    workspaces: [{ id: "workspace-1", name: "Workspace 1", rootPath: "C:/repo", folderPaths: ["C:/repo"], groups, activeGroupId }],
    activeId: "workspace-1",
  }));
}

function savedWorkspace() {
  return JSON.parse(localStorage.getItem(STORAGE_KEY)!).workspaces[0];
}

function groupEl(name: string): HTMLElement {
  return screen.getByRole("region", { name: `Terminal group ${name}` });
}

function nameButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Rename terminal group ${name}` });
}

function switchButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Switch to group ${name}` });
}

function groupInput(name: string): HTMLInputElement {
  return screen.getByRole("textbox", { name: `New name for terminal group ${name}` }) as HTMLInputElement;
}

async function renderGroups(groups: SeededGroup[], activeGroupId: string) {
  seedWorkspace(groups, activeGroupId);
  const user = userEvent.setup();
  render(<App />);
  const active = groups.find((item) => item.id === activeGroupId) ?? groups[0];
  await screen.findByRole("button", { name: `Switch to group ${active.name}` });
  return user;
}

function terminalGroup(id: string, name: string): TerminalGroup {
  return { id, name, terminalIds: [], activeTerminalId: null, layout: null };
}

function sidebarProps(groups: TerminalGroup[], activeTerminalGroupId: string, onRenameTerminalGroup = vi.fn()) {
  const workspace = { id: "workspace-1", name: "Workspace 1", rootPath: "C:/repo", folderPaths: ["C:/repo"], groups: [], activeGroupId: activeTerminalGroupId };
  return {
    workspaces: [workspace] as never[],
    activeWorkspaceId: "workspace-1",
    folders: ["C:/repo"],
    activePath: "C:/repo",
    onActivateWorkspace: vi.fn(),
    onCreateWorkspace: vi.fn(),
    onOpenFolder: vi.fn(),
    onOpenWorkspace: vi.fn(),
    onRenameWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onAddFolder: vi.fn(),
    onActivateFolder: vi.fn(),
    onRemoveFolder: vi.fn(),
    onOpenTerminalHere: vi.fn(),
    terminalGroups: groups,
    activeTerminalGroupId,
    activeTerminalId: "",
    terminals: [],
    onCreateTerminalGroup: vi.fn(),
    onCloseTerminalGroup: vi.fn(),
    onDeleteTerminalGroup: vi.fn(),
    onRenameTerminalGroup,
    onSelectTerminalGroup: vi.fn(),
    onSelectTerminal: vi.fn(),
    onAddTerminal: vi.fn(),
    onAddTerminalToGroup: vi.fn(),
    onRenameTerminal: vi.fn(),
    onRenameTerminalName: vi.fn(),
    onMoveTerminal: vi.fn(),
    onCloseTerminal: vi.fn(),
  };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("yerminal.app-settings.v1", JSON.stringify({ terminalUseDefaults: true }));
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => command === "attach_terminal_output" ? { events: [] } : undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("clicking a terminal group name in the sidebar renames it", () => {
  it("works with one group only: opens selected, saves on Enter and returns focus to the name", async () => {
    const user = await renderGroups([{ id: "group-only", name: "Solo" }], "group-only");

    await user.click(nameButton("Solo"));
    const input = groupInput("Solo");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Solo");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(4);
    expect(groupEl("Solo")).toHaveAttribute("data-active", "true");

    await user.clear(input);
    await user.type(input, "Solo work{Enter}");

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Solo work")).toHaveFocus();
    await waitFor(() => expect(savedWorkspace().groups).toEqual([{ id: "group-only", name: "Solo work" }]));
  });

  it("renames an inactive group in place without switching to it", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    await user.click(nameButton("Beta"));
    const input = groupInput("Beta");
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(4);
    expect(switchButton("Alpha")).toHaveAttribute("aria-pressed", "true");
    expect(groupEl("Beta")).not.toHaveAttribute("data-active");

    await user.clear(input);
    await user.type(input, "Beta ops{Enter}");

    expect(nameButton("Beta ops")).toHaveFocus();
    expect(switchButton("Alpha")).toHaveAttribute("aria-pressed", "true");
    expect(switchButton("Beta ops")).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => {
      expect(savedWorkspace().activeGroupId).toBe("group-alpha");
      expect(savedWorkspace().groups).toEqual([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta ops" }]);
    });
  });

  it("the name is its own button next to the switch button, with the requested labels", async () => {
    await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    const name = nameButton("Beta");
    const toggle = switchButton("Beta");
    expect(name).toHaveAttribute("title", "Click to rename");
    expect(name).toHaveTextContent("Beta");
    expect(name).not.toBe(toggle);
    expect(name.contains(toggle)).toBe(false);
    expect(toggle.contains(name)).toBe(false);
    expect(name.parentElement).toBe(toggle.parentElement);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("clicking the icon, count or empty row switches group and opens no field", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    const betaToggle = switchButton("Beta");
    const icon = betaToggle.querySelector(".ts-selector-icon")!;
    await user.click(icon);
    expect(switchButton("Beta")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();

    await user.click(switchButton("Alpha"));
    expect(switchButton("Alpha")).toHaveAttribute("aria-pressed", "true");

    const count = switchButton("Beta").querySelector(".ts-selector-count")!;
    await user.click(count);
    expect(switchButton("Beta")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();

    await user.click(switchButton("Alpha"));
    expect(switchButton("Alpha")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
  });

  it("a blank name keeps the previous name and returns focus to the name button", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }], "group-alpha");

    await user.click(nameButton("Alpha"));
    await user.clear(groupInput("Alpha"));
    await user.type(groupInput("Alpha"), "   {Enter}");

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Alpha")).toHaveFocus();
    await waitFor(() => expect(savedWorkspace().groups).toEqual([{ id: "group-alpha", name: "Alpha" }]));
  });

  it("an unchanged name makes no rename call", async () => {
    await renderGroups([{ id: "group-alpha", name: "Stable" }], "group-alpha");
    await screen.findByTestId("mock-terminal");
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    const user = userEvent.setup();
    await user.click(nameButton("Stable"));
    expect(groupInput("Stable")).toHaveValue("Stable");
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(setItem.mock.calls.filter(([key]) => key === STORAGE_KEY)).toHaveLength(0);
  });

  it("Escape cancels the rename and returns focus to the name button", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }], "group-alpha");

    await user.click(nameButton("Alpha"));
    await user.clear(groupInput("Alpha"));
    await user.type(groupInput("Alpha"), "Discard{Escape}");

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Alpha")).toHaveFocus();
    await waitFor(() => expect(savedWorkspace().groups).toEqual([{ id: "group-alpha", name: "Alpha" }]));
  });

  it("blur by clicking another group's row saves and switches in one click", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    await user.click(nameButton("Alpha"));
    await user.clear(groupInput("Alpha"));
    await user.type(groupInput("Alpha"), "Alpha two");

    await user.click(switchButton("Beta"));

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Alpha two")).toBeInTheDocument();
    expect(switchButton("Beta")).toHaveAttribute("aria-pressed", "true");
    expect(switchButton("Beta")).toHaveFocus();
    await waitFor(() => {
      expect(savedWorkspace().activeGroupId).toBe("group-beta");
      expect(savedWorkspace().groups).toEqual([{ id: "group-alpha", name: "Alpha two" }, { id: "group-beta", name: "Beta" }]);
    });
  });

  it("double click on the name opens the form once with the text selected", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    await user.dblClick(nameButton("Alpha"));

    const inputs = screen.getAllByRole("textbox", { name: /^New name for terminal group / });
    expect(inputs).toHaveLength(1);
    const input = inputs[0] as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Alpha");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
    expect(groupEl("Alpha")).toHaveAttribute("data-active", "true");
  });

  it("a very long name stays editable, is capped at 60 characters and saves", async () => {
    const longName = "Segment ".repeat(8).trim().slice(0, 60);
    const user = await renderGroups([{ id: "group-alpha", name: longName }], "group-alpha");

    await user.click(nameButton(longName));
    const input = groupInput(longName);
    expect(input).toHaveAttribute("maxlength", "60");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(longName.length);

    await user.clear(input);
    await user.type(input, "B".repeat(70));
    expect(input.value).toHaveLength(60);
    await user.keyboard("{Enter}");

    await waitFor(() => expect(savedWorkspace().groups).toEqual([{ id: "group-alpha", name: "B".repeat(60) }]));
    expect(nameButton("B".repeat(60))).toHaveFocus();
  });

  it("drag-selecting text inside the field and releasing outside leaves the field open and does not switch group", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    await user.click(nameButton("Alpha"));
    const input = groupInput("Alpha");
    input.setSelectionRange(0, 2);
    await user.pointer([
      { keys: "[MouseLeft>]", target: input, coords: { x: 300, y: 300 } },
      { target: switchButton("Beta"), coords: { x: 400, y: 400 } },
      { keys: "[/MouseLeft]", target: switchButton("Beta"), coords: { x: 400, y: 400 } },
    ]);

    expect(groupInput("Alpha")).toBe(input);
    expect(input).toHaveFocus();
    expect(groupEl("Alpha")).toHaveAttribute("data-active", "true");
    expect(switchButton("Beta")).toHaveAttribute("aria-pressed", "false");
    expect(input).toHaveValue("Alpha");
  });

  it("keys typed in the field never reach the document or a global shortcut", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    await user.click(nameButton("Alpha"));
    const input = groupInput("Alpha");
    await user.clear(input);

    const leaked: string[] = [];
    const onKeyDown = (event: KeyboardEvent) => { leaked.push(event.key); };
    document.addEventListener("keydown", onKeyDown);
    try {
      await user.keyboard("A B{ArrowLeft}{ArrowDown}");
    } finally {
      document.removeEventListener("keydown", onKeyDown);
    }

    expect(input.value).toBe("A B");
    expect(leaked).toEqual([]);
    expect(groupEl("Alpha")).toHaveAttribute("data-active", "true");
  });

  it("tab reaches switch button, then name, then the menu; Enter and Space on the name open the form", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }], "group-alpha");

    switchButton("Alpha").focus();
    await user.tab();
    expect(nameButton("Alpha")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(groupInput("Alpha")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(nameButton("Alpha")).toHaveFocus();

    await user.keyboard(" ");
    expect(groupInput("Alpha")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(nameButton("Alpha")).toHaveFocus();

    await user.tab();
    expect(within(groupEl("Alpha")).getByRole("button", { name: "Alpha group actions" })).toHaveFocus();
  });

  it("the group menu still has Rename group and opening it selects the name", async () => {
    const user = await renderGroups([{ id: "group-alpha", name: "Alpha" }], "group-alpha");

    await user.click(within(groupEl("Alpha")).getByRole("button", { name: "Alpha group actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Rename group" }));

    const input = groupInput("Alpha");
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
  });

  it("cleans up cleanly when the group is closed while its name is being renamed", async () => {
    const alpha = terminalGroup("group-alpha", "Alpha");
    const beta = terminalGroup("group-beta", "Beta");
    const onRenameTerminalGroup = vi.fn();
    const props = sidebarProps([alpha, beta], "group-alpha", onRenameTerminalGroup);
    const user = userEvent.setup();
    const { rerender } = render(<TerminalsSidebar {...props} />);

    await user.click(nameButton("Beta"));
    await user.type(groupInput("Beta"), " edits");
    expect(groupInput("Beta")).toBeInTheDocument();

    rerender(<TerminalsSidebar {...props} terminalGroups={[alpha]} activeTerminalGroupId="group-alpha" />);

    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Alpha")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rename terminal group Beta" })).not.toBeInTheDocument();
    expect(onRenameTerminalGroup).not.toHaveBeenCalled();
  });

  it("saves once on an outside pointerdown that takes no focus while the click still does its job", async () => {
    const onRenameTerminalGroup = vi.fn();
    const alpha = terminalGroup("group-alpha", "Alpha");
    const beta = terminalGroup("group-beta", "Beta");
    render(<TerminalsSidebar {...sidebarProps([alpha, beta], "group-alpha", onRenameTerminalGroup)} />);
    const user = userEvent.setup();

    await user.click(nameButton("Alpha"));
    await user.clear(groupInput("Alpha"));
    await user.type(groupInput("Alpha"), "Alpha outside");
    const outside = document.createElement("button");
    const outsideClick = vi.fn();
    outside.addEventListener("click", outsideClick);
    document.body.appendChild(outside);
    try {
      let callsAfterPointerDown = 0;
      act(() => {
        outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        callsAfterPointerDown = onRenameTerminalGroup.mock.calls.length;
      });
      expect(callsAfterPointerDown).toBe(1);
      expect(onRenameTerminalGroup).toHaveBeenCalledTimes(1);
      expect(onRenameTerminalGroup).toHaveBeenCalledWith("workspace-1", "group-alpha", "Alpha outside");
      expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
      fireEvent.click(outside);
      expect(outsideClick).toHaveBeenCalledTimes(1);
      expect(onRenameTerminalGroup).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
    }
  });

  it("closing a group from its menu while the field is open leaves the remaining group usable", async () => {
    await renderGroups([{ id: "group-alpha", name: "Alpha" }, { id: "group-beta", name: "Beta" }], "group-alpha");

    const user = userEvent.setup();
    await user.click(nameButton("Beta"));
    await user.clear(groupInput("Beta"));
    await user.type(groupInput("Beta"), "Gone");

    fireEvent.click(within(groupEl("Beta")).getByRole("button", { name: "Beta group actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close group" }));

    await waitFor(() => expect(screen.queryByRole("region", { name: "Terminal group Beta" })).not.toBeInTheDocument());
    expect(screen.queryByRole("textbox", { name: /^New name for terminal group / })).not.toBeInTheDocument();
    expect(nameButton("Alpha")).toBeInTheDocument();
  });
});
