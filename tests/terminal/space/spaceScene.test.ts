import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { buildSceneModel, sceneBodies, type SceneCardInput } from "../../../src/features/terminal/space/spaceSceneModel";
import { laneRoute, pointAlong } from "../../../src/features/terminal/space/spaceSceneLinks";
import { readScenePalette, sceneCardColors } from "../../../src/features/terminal/space/spaceScenePalette";
import { beginScreenReads, readScreenRows, registerTerminalScreen, screenReadsPostponed, subscribeTerminalScreens, terminalScreen } from "../../../src/features/terminal/space/terminalScreens";
import type { SpaceFrameSnapshot } from "../../../src/features/terminal/space/spaceFrame";

const card = (id: string, extra: Partial<SceneCardInput> = {}): SceneCardInput => ({
  id, name: id, tool: "", path: "", kind: "agent", state: "running", groupId: "g", groupName: "g",
  tileSize: { width: 100, height: 50 }, selected: false, hidden: false, editing: false, ...extra,
});
const pose = (x: number, y: number, order = 0, progress = 0) => ({ x, y, width: 100, height: 50, scale: 1, fade: 0, order, progress });

afterEach(() => { vi.restoreAllMocks(); });

describe("scene model", () => {
  const model = buildSceneModel([
    card("lead", { kind: "lead", state: "parent" }),
    card("child", { parentId: "lead" }),
    card("grandchild", { parentId: "child", state: "waiting" }),
    card("alone"),
    card("loopA", { parentId: "loopB" }),
    card("loopB", { parentId: "loopA" }),
  ], []);
  const byId = Object.fromEntries(model.cards.map((item) => [item.id, item]));

  it("marks every ancestor of a waiting terminal and groups families, also with broken parents", () => {
    expect(model.cards.filter((item) => item.waits).map((item) => item.id)).toEqual(["lead", "child"]);
    expect(byId.grandchild.rootId).toBe("lead");
    expect(model.familySize.lead).toBe(3);
    expect(model.familySize.alone).toBe(1);
  });

  const frame = (layout: "constellations" | "orbit", poses: SpaceFrameSnapshot["poses"]) => ({
    layout, poses, camera: { x: 0, y: 0, z: 1 }, viewport: { width: 800, height: 600 },
  }) as SpaceFrameSnapshot;

  it("paints Orbit cards by depth and waiting cards last elsewhere", () => {
    const poses = { lead: pose(0, 0, 3), child: pose(0, 0, 1), grandchild: pose(0, 0, 0), alone: pose(5000, 0, 2) };
    const ids = (layout: "constellations" | "orbit") => sceneBodies(frame(layout, poses), model).map((body) => body.card.id);
    expect(ids("orbit")).toEqual(["grandchild", "child", "alone", "lead"]);
    expect(ids("constellations")).toEqual(["child", "alone", "lead", "grandchild"]);
    expect(sceneBodies(frame("orbit", poses), model).find((body) => body.card.id === "alone")!.onScreen).toBe(false);
  });

  it("routes lanes along a rail beside the lead and forks below other parents", () => {
    const poses = { lead: pose(0, 0), child: pose(200, 60), grandchild: pose(200, 200) };
    const bodies = Object.fromEntries(sceneBodies(frame("constellations", poses), model).map((body) => [body.card.id, body]));
    expect(laneRoute(bodies.lead, [bodies.child], 0.2)).toMatchObject({ kind: "rail", lastX: 250 });
    expect(laneRoute(bodies.child, [bodies.grandchild], 0.2)).toEqual({ kind: "fork", midY: 155 });
  });

  it("moves a bead along a link at even speed", () => {
    expect(pointAlong([[0, 0], [10, 0], [10, 30]], 0.5)).toEqual([10, 10]);
    expect(pointAlong([[0, 0]], 0.5)).toBeNull();
  });

  it("fades a card towards the page colour instead of making it transparent", () => {
    const palette = readScenePalette(null);
    expect(sceneCardColors(palette, "agent", "running", false, 1).fill).toEqual(palette.base);
    expect(sceneCardColors(palette, "agent", "running", false, 0).fill).not.toEqual(palette.base);
  });
});

type Cell = { chars: string; width?: number; fg?: number; bold?: boolean; inverse?: boolean };
function fakeTerminal(rows: Cell[][]) {
  const listeners: Array<() => void> = [];
  const element = document.createElement("div");
  element.innerHTML = '<div class="xterm-screen"></div>';
  const cell = ({ chars, width = 1, fg = -1, bold = false, inverse = false }: Cell) => ({
    getChars: () => chars, getWidth: () => width, isInverse: () => Number(inverse), isBold: () => Number(bold), isDim: () => 0,
    isFgDefault: () => fg < 0, isFgRGB: () => false, getFgColor: () => fg, getFgColorMode: () => 0,
    isBgDefault: () => true, isBgRGB: () => false, getBgColor: () => -1, getBgColorMode: () => 0,
  });
  const cols = Math.max(...rows.map((row) => row.length));
  const terminal = {
    cols, rows: rows.length, element, options: { fontSize: 13, fontFamily: "mono", theme: { foreground: "#ffffff", background: "#000000", red: "#ff0000" } },
    buffer: { active: { viewportY: 0, getLine: (y: number) => ({ length: rows[y].length, getCell: (x: number) => cell(rows[y][x]) }) } },
    onWriteParsed: (listener: () => void) => { listeners.push(listener); return { dispose: () => {} }; },
    onScroll: () => ({ dispose: () => {} }), onResize: () => ({ dispose: () => {} }),
  };
  return { terminal: terminal as unknown as Terminal, write: () => listeners.forEach((listener) => listener()) };
}

describe("terminal screens", () => {
  it("reads coloured runs and restarts on the grid after a wide glyph", () => {
    const { terminal } = fakeTerminal([[
      { chars: "a" }, { chars: "" }, { chars: "b" }, { chars: "c", fg: 1, bold: true }, { chars: "漢", width: 2 }, { chars: "", width: 0 }, { chars: "d", inverse: true }, { chars: "" },
    ]]);
    const runs = readScreenRows(terminal)[0].map(({ col, text, color, bold, back }) => ({ col, text, color, bold, back }));
    expect(runs).toEqual([
      { col: 0, text: "a b", color: [255, 255, 255], bold: false, back: undefined },
      { col: 3, text: "c", color: [255, 0, 0], bold: true, back: undefined },
      { col: 4, text: "漢", color: [255, 255, 255], bold: false, back: undefined },
      { col: 6, text: "d", color: [0, 0, 0], bold: false, back: [255, 255, 255] },
    ]);
  });

  it("reads a screen again only after new output and reports that output once", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(16);
    const { terminal, write } = fakeTerminal([[{ chars: "x" }]]);
    const stop = registerTerminalScreen("s", terminal);
    const changed = vi.fn();
    const unsubscribe = subscribeTerminalScreens(changed);
    const first = terminalScreen("s");
    expect(first).toMatchObject({ cellWidth: 80, cellHeight: 16, fontSize: 13 });
    expect(terminalScreen("s")).toBe(first);
    write();
    write();
    expect(changed).toHaveBeenCalledTimes(1);
    beginScreenReads(performance.now() - 1000);
    expect(terminalScreen("s")).toBe(first);
    expect(screenReadsPostponed()).toBe(true);
    beginScreenReads();
    expect(terminalScreen("s")).not.toBe(first);
    unsubscribe();
    stop();
    expect(terminalScreen("s")).toBeNull();
  });
});
