import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../src/features/terminal/TerminalPane", () => ({ default: () => null }));

import { TerminalWorkspaceLayout } from "../../src/features/terminal/TerminalWorkspaceLayout";
import type { LayoutNode, TerminalSession } from "../../src/features/terminal/terminalTypes";

afterEach(cleanup);

it("sizes tiled panes from the measured width, so a narrow ratio stops at the minimum", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  const terminals = ["one", "two"].map((id): TerminalSession => ({ id, name: id, shell: "bash", shellLabel: "bash", workingDirectory: null, exited: false }));
  const layout: LayoutNode = { type: "split", id: "s", direction: "horizontal", ratio: 0.15, children: [{ type: "terminal", sessionId: "one" }, { type: "terminal", sessionId: "two" }] };
  const noop = () => {};
  const { container } = render(<TerminalWorkspaceLayout layout={layout} focusedTerminalId={null} terminals={terminals} visibleTerminalIds={["one", "two"]} workspaceId="w" onDockToTiledLayout={noop} onModeState={noop} activeTerminalId="one" onFocus={noop} onExit={noop} onClose={noop} onMove={noop} onResize={noop} groups={[]} activeGroupId="g" editingTerminalId={null} terminalNameDraft="" nameInputRef={createRef<HTMLInputElement>()} onBeginRename={noop} onChangeRenameDraft={noop} onSaveRename={noop} onCancelRename={noop} onMoveToGroup={noop} onSplit={noop} onToggleFocus={noop} />);
  const width = (id: string) => Number.parseFloat(container.querySelector<HTMLElement>(`[data-terminal-id="${id}"]`)!.style.width);
  expect(width("one")).toBeCloseTo(28);
  expect(width("two")).toBeCloseTo(72);
});
