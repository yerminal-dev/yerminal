import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/features/terminal/TerminalPane", () => ({ default: () => null }));
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));

import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";

const terminals: TerminalSession[] = [
  { id: "a", name: "a", shell: "bash", shellLabel: "bash", workingDirectory: null, exited: false },
  { id: "b", name: "b", shell: "bash", shellLabel: "bash", workingDirectory: null, exited: false },
];

function layoutProps(overrides: Partial<Parameters<typeof TerminalWorkspaceLayout>[0]> = {}): Parameters<typeof TerminalWorkspaceLayout>[0] {
  const noop = () => {};
  return {
    layout: null,
    focusedTerminalId: null,
    terminals,
    visibleTerminalIds: ["a", "b"],
    workspaceId: "w-rename",
    onDockToTiledLayout: noop,
    onModeState: noop,
    activeTerminalId: "a",
    onFocus: noop,
    onExit: noop,
    onClose: noop,
    onMove: noop,
    onResize: noop,
    groups: [{ id: "g1", name: "Group 1", layout: null, activeTerminalId: "a", terminalIds: ["a", "b"] }],
    activeGroupId: "g1",
    editingTerminalId: null,
    terminalNameDraft: "",
    nameInputRef: createRef<HTMLInputElement>(),
    onBeginRename: noop,
    onChangeRenameDraft: noop,
    onSaveRename: noop,
    onCancelRename: noop,
    onMoveToGroup: noop,
    onSplit: noop,
    onToggleFocus: noop,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  writeSpaceDoc("w-rename", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("space card header rename", () => {
  it("edits inline, saves on Enter, cancels on Escape and keeps typing away from the terminal and drag", async () => {
    const onChangeRenameDraft = vi.fn();
    const onSaveRename = vi.fn();
    const onCancelRename = vi.fn();
    const onFocus = vi.fn();
    const onToggleFocus = vi.fn();
    const nameInputRef = createRef<HTMLInputElement>();
    const view = render(<TerminalWorkspaceLayout {...layoutProps({
      editingTerminalId: "a",
      terminalNameDraft: "Draft name",
      nameInputRef,
      onChangeRenameDraft,
      onSaveRename,
      onCancelRename,
      onFocus,
      onToggleFocus,
    })} />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "New name for a" })).toBeInTheDocument());
    const input = screen.getByRole("textbox", { name: "New name for a" }) as HTMLInputElement;
    expect(input).toHaveValue("Draft name");
    expect(input.closest(".space-card")).toBeTruthy();
    expect(input.closest(".space-card-terminal")).toBeNull();

    fireEvent.change(input, { target: { value: "Renamed" } });
    expect(onChangeRenameDraft).toHaveBeenCalledWith("Renamed");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSaveRename).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancelRename).toHaveBeenCalledTimes(1);

    const leaked: string[] = [];
    const onKeyDown = (event: KeyboardEvent) => { leaked.push(event.key); };
    document.addEventListener("keydown", onKeyDown);
    try {
      fireEvent.pointerDown(input, { button: 0, pointerId: 7, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(input, { pointerId: 7, clientX: 160, clientY: 130 });
      fireEvent.pointerUp(input, { pointerId: 7, clientX: 160, clientY: 130 });
      fireEvent.keyDown(input, { key: "a" });
    } finally {
      document.removeEventListener("keydown", onKeyDown);
    }
    expect(leaked).toEqual([]);
    expect(document.querySelector(".terminal-layout-surface")?.getAttribute("data-pane-dragging")).toBeNull();
    expect(onFocus).not.toHaveBeenCalled();
    expect(onToggleFocus).not.toHaveBeenCalled();
    expect(onSaveRename).toHaveBeenCalledTimes(1);

    const onBeginRename = vi.fn();
    view.rerender(<TerminalWorkspaceLayout {...layoutProps({ onBeginRename })} />);
    const name = view.container.querySelector<HTMLElement>('.space-card[data-card-id="a"] .space-card-name')!;
    fireEvent.doubleClick(name);
    expect(onBeginRename).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  it("flies in instead of renaming when the name is double-clicked below 100%", async () => {
    // The frame loop only runs while the viewport has a size.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(768);
    writeSpaceDoc("w-rename", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true, camera: { x: 0, y: 0, z: 0.3 } });
    const onBeginRename = vi.fn();
    const { container } = render(<TerminalWorkspaceLayout {...layoutProps({ onBeginRename })} />);
    const card = () => container.querySelector<HTMLElement>('.space-card[data-card-id="a"]')!;
    await waitFor(() => expect(card().dataset.fullZoom).toBe("false"));
    fireEvent.doubleClick(card().querySelector(".space-card-name")!);
    await waitFor(() => expect(card().dataset.fullZoom).toBe("true"));
    expect(onBeginRename).not.toHaveBeenCalled();
  });
});
