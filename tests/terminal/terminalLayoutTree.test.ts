import { describe, expect, it } from "vitest";
import { buildTerminalLayout, getLayoutGeometry, getMinimumTerminalLayoutWidth, splitTerminal } from "../../src/features/terminal/terminalLayoutTree";
import { appendTerminalToLayout } from "../../src/features/terminal/terminalWorkspaceActions";
import type { LayoutNode } from "../../src/features/terminal/terminalTypes";

const leaf = (sessionId: string): LayoutNode => ({ type: "terminal", sessionId });
const split = (id: string, ratio: number, first: LayoutNode, second: LayoutNode, direction: "horizontal" | "vertical" = "horizontal"): LayoutNode => ({ type: "split", id, direction, ratio, children: [first, second] });

/** Pane widths in pixels on a surface that is as wide as the viewport or the layout minimum, whichever is larger. */
function paneWidths(layout: LayoutNode, viewport: number): number[] {
  const surface = Math.max(viewport, getMinimumTerminalLayoutWidth(layout));
  return [...getLayoutGeometry(layout, surface).panes.values()].map((rect) => rect.width / 100 * surface);
}

describe("tiled layout width", () => {
  const ids = ["1", "2", "3", "4", "5", "6"];

  it("grows by one minimum width per terminal opened after another", () => {
    let layout: LayoutNode = leaf("1");
    for (const id of ids.slice(1)) layout = appendTerminalToLayout(layout, id);
    expect(getMinimumTerminalLayoutWidth(layout)).toBe(6 * 280);
    for (const width of paneWidths(layout, 1000)) expect(width).toBeCloseTo(280);
    for (const width of paneWidths(layout, 2400)) expect(width).toBeCloseTo(400);
  });

  it("grows additively for repeated splits of the newest terminal", () => {
    let layout: LayoutNode = leaf("1");
    ids.slice(1).forEach((id, index) => { layout = splitTerminal(layout, ids[index], id, "horizontal"); });
    expect(getMinimumTerminalLayoutWidth(layout)).toBe(6 * 280);
    for (const width of paneWidths(layout, 1000)) expect(width).toBeCloseTo(280);
  });

  it("keeps the even chain even", () => {
    for (const width of paneWidths(buildTerminalLayout(ids), 2400)) expect(width).toBeCloseTo(400);
  });

  it("takes the widest row of a vertical split", () => {
    const layout = split("v", 0.5, split("h", 0.5, leaf("1"), leaf("2")), leaf("3"), "vertical");
    expect(getMinimumTerminalLayoutWidth(layout)).toBe(560);
  });

  it("applies a hand-set ratio exactly while every pane keeps the minimum", () => {
    expect(paneWidths(split("h", 0.7, leaf("1"), leaf("2")), 1000)).toEqual([700, 300]);
  });

  it("holds a pane at the minimum when the ratio would make it narrower, without changing the saved ratio", () => {
    const layout = split("h", 0.15, leaf("1"), leaf("2"));
    const widths = paneWidths(layout, 1000);
    expect(widths[0]).toBeCloseTo(280);
    expect(widths[1]).toBeCloseTo(720);
    expect(getLayoutGeometry(layout, 1000).dividers[0].ratio).toBeCloseTo(0.28);
    expect(layout).toMatchObject({ ratio: 0.15 });
    expect(paneWidths(layout, 2000)[0]).toBeCloseTo(300);
  });

  it("leaves the height ratio of vertical splits alone", () => {
    const { panes } = getLayoutGeometry(split("v", 0.2, leaf("1"), leaf("2"), "vertical"), 1000);
    expect(panes.get("1")?.height).toBe(20);
  });
});
