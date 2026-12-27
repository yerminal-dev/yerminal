import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SpaceFrameMinimap } from "../../../src/features/terminal/space/SpaceFrameMinimap";
import { SpaceScene } from "../../../src/features/terminal/space/SpaceScene";
import { buildSceneModel } from "../../../src/features/terminal/space/spaceSceneModel";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "../../../src/features/terminal/space/spaceFrame";
import type { SpacePose } from "../../../src/features/terminal/space/spaceModel";

function pose(x: number, y: number, width: number, height: number, progress = 0): SpacePose {
  return { x, y, width, height, scale: 1, fade: 0, order: 0, progress };
}

function snapshot(overrides: Partial<SpaceFrameSnapshot> = {}): SpaceFrameSnapshot {
  const { poses = {}, camera = { x: 0, y: 0, z: 1 }, viewport = { width: 1000, height: 800 } } = overrides;
  return {
    layout: "constellations",
    camera: { x: 0, y: 0, z: 1 },
    viewport: { width: 1000, height: 800 },
    poses: {},
    live: new Set(),
    rings: [],
    labels: [],
    facing: 1,
    moving: false,
    drifting: false,
    zooming: false,
    arrival: 1,
    hovered: null,
    motion: "off",
    time: 0,
    overview: () => ({
      rects: poses,
      view: { x: camera.x, y: camera.y, width: viewport.width / camera.z, height: viewport.height / camera.z },
      toWorld: (point) => point,
    }),
    ...overrides,
  };
}

function fakeFrame(initial: SpaceFrameSnapshot) {
  let current = initial;
  const listeners = new Set<(next: SpaceFrameSnapshot) => void>();
  const source: SpaceFrameSource & { emit: (next: SpaceFrameSnapshot) => void; size: () => number } = {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit: (next) => {
      current = next;
      for (const listener of [...listeners]) listener(next);
    },
    size: () => listeners.size,
  };
  return source;
}

describe("SpaceScene", () => {
  it("offers a click target over every painted group name and stops with the component", () => {
    const text = { font: "", measureText: (value: string) => ({ width: value.length * 6 }) };
    const context = new Proxy(text as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => {}) });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as null);
    const card = (id: string, parentId?: string) => ({
      id, name: id, tool: "bash", path: "", kind: "agent" as const, state: "running" as const, parentId, groupId: "g1", groupName: "API",
      tileSize: { width: 100, height: 50 }, selected: false, hidden: false, editing: false,
    });
    const frame = fakeFrame(snapshot({ poses: { a: pose(20, 60, 100, 50), b: pose(300, 40, 100, 50) } }));
    const onSelect = vi.fn();
    const { container, unmount } = render(<SpaceScene
      frame={frame}
      model={buildSceneModel([card("a"), card("b", "a")], [{ id: "g1", name: "API", count: 2 }])}
      requestFrame={() => {}}
      onSelectGroup={onSelect}
    />);
    const label = container.querySelector<HTMLButtonElement>('[data-group="g1"]')!;
    // Above the top-left corner of the group, in screen pixels.
    expect(label.style.transform).toBe("translate(21px, 16px)");
    label.click();
    expect(onSelect).toHaveBeenCalledWith("g1");
    act(() => { frame.emit(snapshot({ camera: { x: 5000, y: 0, z: 1 }, poses: { a: pose(20, 60, 100, 50) } })); });
    expect(label.style.display).toBe("none");
    unmount();
    expect(frame.size()).toBe(0);
    vi.restoreAllMocks();
  });
});

describe("SpaceFrameMinimap", () => {
  it("updates group frames, markers and view imperatively from snapshots", () => {
    const frame = fakeFrame(snapshot({
      poses: { a: pose(0, 0, 100, 50), b: pose(500, 0, 100, 50) },
    }));
    const { container, unmount } = render(<SpaceFrameMinimap
      frame={frame}
      groups={[{ id: "g1", terminalIds: ["a"] }, { id: "g2", terminalIds: ["b"] }]}
      groupNames={{ g1: "API", g2: "WEB" }}
      selectedId="a"
      filter="all"
      terminalStates={{ a: "running", b: "waiting" }}
      onCenter={() => {}}
    />);
    const g1 = container.querySelector('.space-minimap-group[data-group="g1"] rect') as SVGRectElement;
    const widthBefore = Number(g1.getAttribute("width"));
    expect(widthBefore).toBeGreaterThan(0);
    expect(container.querySelectorAll(".space-minimap-terminal")).toHaveLength(2);
    const terminalB = container.querySelector('.space-minimap-terminal[data-state="waiting"]') as SVGRectElement;
    expect(terminalB).not.toBeNull();
    const view = container.querySelector(".space-minimap-view") as SVGRectElement;
    const viewXBefore = view.getAttribute("x");

    act(() => {
      frame.emit(snapshot({
        camera: { x: 100, y: 50, z: 2 },
        poses: { a: pose(0, 0, 400, 100), b: pose(500, 0, 100, 50) },
      }));
    });
    expect(Number(g1.getAttribute("width"))).toBeCloseTo(widthBefore * 4, 0);
    expect(view.getAttribute("x")).not.toBe(viewXBefore);

    act(() => {
      frame.emit(snapshot({ poses: { a: pose(0, 0, 100, 50) } }));
    });
    expect(terminalB.style.display).toBe("none");
    unmount();
    expect(frame.size()).toBe(0);
  });
});
