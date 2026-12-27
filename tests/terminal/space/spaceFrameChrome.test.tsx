import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SpaceFrameMinimap } from "../../../src/features/terminal/space/SpaceFrameMinimap";
import { SpaceFrameOverlay } from "../../../src/features/terminal/space/SpaceFrameOverlay";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "../../../src/features/terminal/space/spaceFrame";
import type { SpacePose } from "../../../src/features/terminal/space/spaceModel";

function pose(x: number, y: number, width: number, height: number, progress = 0): SpacePose {
  return { x, y, width, height, scale: 1, fade: 0, order: 0, progress };
}

function snapshot(overrides: Partial<SpaceFrameSnapshot> = {}): SpaceFrameSnapshot {
  return {
    layout: "constellations",
    camera: { x: 0, y: 0, z: 1 },
    viewport: { width: 1000, height: 800 },
    poses: {},
    live: new Set(),
    rings: [],
    labels: [],
    moving: false,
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

describe("SpaceFrameOverlay", () => {
  it("draws links and labels imperatively, follows poses and drops group boxes", () => {
    const frame = fakeFrame(snapshot({ poses: { a: pose(0, 0, 100, 50), b: pose(300, 0, 100, 50) } }));
    const onSelect = vi.fn();
    const { container, unmount } = render(<SpaceFrameOverlay
      frame={frame}
      links={[{ id: "a->b", parentId: "a", childId: "b", state: "running" }]}
      groups={[{ id: "g1", terminalIds: ["a", "b"] }]}
      groupNames={{ g1: "API" }}
      onSelectGroup={onSelect}
    />);
    const path = container.querySelector(".space-link") as SVGPathElement;
    expect(path.getAttribute("d")).toContain("M 50.0 25.0");
    expect(Number.parseFloat(path.style.opacity)).toBeCloseTo(0.75, 6);
    expect(container.querySelector(".space-group-region")).toBeNull();
    const label = container.querySelector('[data-group="g1"]') as HTMLButtonElement;
    expect(label.style.display).toBe("");
    expect(Number.parseFloat(label.style.left)).toBe(0);
    expect(Number.parseFloat(label.style.top)).toBe(0);
    expect(label.dataset.anchor).toBe("left");
    expect(container.firstElementChild?.lastElementChild?.className).toBe("space-frame-labels");
    label.click();
    expect(onSelect).toHaveBeenCalledWith("g1");

    act(() => {
      frame.emit(snapshot({
        layout: "lanes",
        camera: { x: 10, y: 20, z: 2 },
        poses: { a: pose(20, 40, 100, 50), b: pose(200, 40, 100, 50) },
      }));
    });
    expect(path.getAttribute("d")).not.toBe("M 50.0 25.0");
    expect(Number.parseFloat(label.style.left)).toBe(20);
    expect(Number.parseFloat(label.style.top)).toBe(40);
    const separator = container.querySelector(".space-frame-lane-separator") as SVGLineElement;
    expect(separator).not.toBeNull();
    expect(separator.getAttribute("y1")).toBe("168.0");

    act(() => {
      frame.emit(snapshot({
        camera: { x: 10, y: 20, z: 2 },
        poses: { a: pose(20, 40, 100, 50, 1), b: pose(200, 40, 100, 50, 1) },
      }));
    });
    expect(path.style.display).toBe("none");
    expect(container.querySelector(".space-frame-lane-separator")).toBeNull();
    unmount();
    expect(frame.size()).toBe(0);
  });

  it("draws orbit rings and labels from the snapshot", () => {
    const frame = fakeFrame(snapshot({
      layout: "orbit",
      poses: { a: pose(10, 10, 80, 40) },
      rings: [{ id: "shared", kind: "shared", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] }],
      labels: [{ groupId: "g1", x: 50, y: 20, count: 2 }],
    }));
    const { container } = render(<SpaceFrameOverlay
      frame={frame}
      links={[]}
      groups={[{ id: "g1", terminalIds: ["a"] }]}
      groupNames={{ g1: "API" }}
    />);
    const ring = container.querySelector(".space-frame-ring") as SVGPathElement;
    expect(ring.getAttribute("d")).toBe("M 0.0 0.0 L 100.0 0.0 L 100.0 100.0");
    expect(ring.getAttribute("data-kind")).toBe("shared");
    const label = container.querySelector('[data-group="g1"]') as HTMLButtonElement;
    expect(Number.parseFloat(label.style.left)).toBe(50);
    expect(Number.parseFloat(label.style.top)).toBe(20);
    expect(label.dataset.anchor).toBe("center");
    expect(label.querySelector(".space-group-count")?.textContent).toBe("2");

    act(() => { frame.emit(snapshot({ layout: "orbit", poses: {}, rings: [], labels: [] })); });
    expect(container.querySelector(".space-frame-ring")).toBeNull();
    expect(label.style.display).toBe("none");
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
      waitingIds={["b"]}
      selectedId="a"
      filter="all"
      terminalState={(id) => id === "a" ? "running" : "waiting"}
      onCenter={() => {}}
    />);
    const g1 = container.querySelector('.space-minimap-group[data-group="g1"] rect') as SVGRectElement;
    const widthBefore = Number(g1.getAttribute("width"));
    expect(widthBefore).toBeGreaterThan(0);
    expect(container.querySelectorAll(".space-minimap-terminal")).toHaveLength(2);
    const terminalB = container.querySelector('.space-minimap-terminal[data-waiting="true"]') as SVGRectElement;
    expect(terminalB).not.toBeNull();
    const view = container.querySelector(".space-minimap-view") as SVGRectElement;
    const viewXBefore = view.getAttribute("x");

    act(() => {
      frame.emit(snapshot({
        camera: { x: 100, y: 50, z: 2 },
        poses: { a: pose(0, 0, 400, 100), b: pose(500, 0, 100, 50) },
      }));
    });
    expect(Number(g1.getAttribute("width"))).toBeCloseTo(widthBefore * 4, 1);
    expect(view.getAttribute("x")).not.toBe(viewXBefore);

    act(() => {
      frame.emit(snapshot({ poses: { a: pose(0, 0, 100, 50) } }));
    });
    expect(container.querySelectorAll(".space-minimap-terminal")).toHaveLength(1);
    unmount();
    expect(frame.size()).toBe(0);
  });
});
