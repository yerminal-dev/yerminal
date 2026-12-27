import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

function layoutProps(): Parameters<typeof TerminalWorkspaceLayout>[0] {
  const noop = () => {};
  return {
    layout: null,
    focusedTerminalId: null,
    terminals,
    visibleTerminalIds: ["a", "b"],
    workspaceId: "w-fit",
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
    nameInputRef: { current: null },
    onBeginRename: noop,
    onChangeRenameDraft: noop,
    onSaveRename: noop,
    onCancelRename: noop,
    onMoveToGroup: noop,
    onSplit: noop,
    onToggleFocus: noop,
  };
}

let toolbarHeight = 32;

beforeEach(() => {
  localStorage.clear();
  toolbarHeight = 32;
  writeSpaceDoc("w-fit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: true });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const height = this.classList?.contains("space-toolbar") ? toolbarHeight : 768;
    return { x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: height, width: 1024, height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function readScreenTop(container: HTMLElement): number {
  return Math.min(...[...container.querySelectorAll<HTMLElement>(".space-card")]
    .map((card) => Number(/translate\([-\d.]+px, ([-\d.]+)px\)/.exec(card.style.transform)?.[1] ?? Infinity)));
}

describe("space fit reserves the measured toolbar height", () => {
  it("opens fitted to the measured view, not to the larger window", async () => {
    writeSpaceDoc("w-fit", { ...defaultSpaceDoc(), mode: "floating", motion: "off", cameraSet: false });
    vi.stubGlobal("innerWidth", 4000);
    vi.stubGlobal("innerHeight", 3000);
    const { container } = render(<TerminalWorkspaceLayout {...layoutProps()} />);
    await waitFor(() => expect(container.querySelector<HTMLElement>(".space-card")!.dataset.fullZoom).toBe("false"));
    expect(readScreenTop(container)).toBeLessThan(768);
    vi.unstubAllGlobals();
  });

  it("keeps cards below a two-line toolbar after Fit all", async () => {
    const { container } = render(<TerminalWorkspaceLayout {...layoutProps()} />);
    await waitFor(() => expect(container.querySelectorAll(".space-card")).toHaveLength(2));
    await waitFor(() => expect(container.querySelector(".space-world")).toBeTruthy());
    toolbarHeight = 100;
    act(() => { window.dispatchEvent(new Event("resize")); });
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Fit all" })); });
    await waitFor(() => {
      expect(readScreenTop(container)).toBeGreaterThanOrEqual(8 + 100 + 24);
    });
  });
});
