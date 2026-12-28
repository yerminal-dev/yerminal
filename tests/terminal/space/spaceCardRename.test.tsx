import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/features/terminal/TerminalPane", () => ({ default: () => null }));
vi.mock("../../../src/features/terminal/terminalLinks", () => ({ registerUrlLinks: () => ({ dispose: () => {} }) }));

import { TerminalWorkspaceLayout } from "../../../src/features/terminal/TerminalWorkspaceLayout";
import { defaultSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { resetTerminalPreviews } from "../../../src/features/terminal/space/spacePreviewStore";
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
  resetTerminalPreviews();
  writeSpaceDoc("w-rename", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
});
afterEach(() => {
  cleanup();
  resetTerminalPreviews();
  vi.restoreAllMocks();
});

describe("orbit dialog rename", () => {
  it("edits in the opened terminal dialog, saves on Enter, cancels on Escape and ignores card drag gestures", async () => {
    const onChangeRenameDraft = vi.fn();
    const onSaveRename = vi.fn();
    const onCancelRename = vi.fn();
    const onFocus = vi.fn();
    const onToggleFocus = vi.fn();
    const nameInputRef = createRef<HTMLInputElement>();
    render(<TerminalWorkspaceLayout {...layoutProps({
      editingTerminalId: "a",
      terminalNameDraft: "Draft name",
      nameInputRef,
      onChangeRenameDraft,
      onSaveRename,
      onCancelRename,
      onFocus,
      onToggleFocus,
    })} />);
    const input = await screen.findByRole("textbox", { name: "New name for a" }) as HTMLInputElement;
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue("Draft name");
    expect(input.closest(".orbit-dialog")).toBeTruthy();
    expect(input.closest(".orbit-dialog-terminal")).toBeNull();

    fireEvent.change(input, { target: { value: "Renamed" } });
    expect(onChangeRenameDraft).toHaveBeenCalledWith("Renamed");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSaveRename).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancelRename).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.pointerDown(input, { button: 0, pointerId: 7, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(input, { pointerId: 7, clientX: 160, clientY: 130 });
    fireEvent.pointerUp(input, { pointerId: 7, clientX: 160, clientY: 130 });
    expect(document.querySelector(".terminal-layout-surface")?.getAttribute("data-pane-dragging")).toBeNull();
    expect(onFocus).not.toHaveBeenCalled();
    expect(onToggleFocus).not.toHaveBeenCalled();
    expect(onSaveRename).toHaveBeenCalledTimes(1);
  });
});
