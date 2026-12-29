import { act, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edgeAtPoint, fitPadding, resizeRect } from "../../src/features/terminal/space/spaceInteraction";
import { useTerminalSpace, type UseTerminalSpaceArgs } from "../../src/features/terminal/space/useTerminalSpace";
import { spaceStorageKey, writeSpaceDoc, defaultSpaceDoc } from "../../src/features/terminal/space/spaceStorage";

const box = { left: 0, top: 0, width: 1000, height: 800 };

describe("space window interaction geometry", () => {
  it("detects a dock edge only inside the edge snap distance", () => {
    expect(edgeAtPoint(500, 10, box)).toBe("top");
    expect(edgeAtPoint(5, 400, box)).toBe("left");
    expect(edgeAtPoint(995, 400, box)).toBe("right");
    expect(edgeAtPoint(500, 795, box)).toBe("bottom");
    expect(edgeAtPoint(500, 400, box)).toBeNull();
    expect(edgeAtPoint(500, 10, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });

  it("resizes from each named edge in world pixels with a pixel minimum", () => {
    const start = { x: 100, y: 100, width: 400, height: 300 };
    expect(resizeRect(start, "right", 80, 0)).toEqual({ x: 100, y: 100, width: 480, height: 300 });
    expect(resizeRect(start, "bottom", 0, -40)).toEqual({ x: 100, y: 100, width: 400, height: 260 });
    expect(resizeRect(start, "left", 50, 0)).toEqual({ x: 150, y: 100, width: 350, height: 300 });
    expect(resizeRect(start, "top", 0, 60)).toEqual({ x: 100, y: 160, width: 400, height: 240 });
    expect(resizeRect(start, "right", -1000, 0).width).toBe(240);
    expect(resizeRect(start, "bottom", 0, -1000).height).toBe(160);
    expect(resizeRect(start, "top-left", 50, 30)).toEqual({ x: 150, y: 130, width: 350, height: 270 });
  });

  it("clamps fit padding for small and large viewports", () => {
    expect(fitPadding(100, 100)).toBe(36);
    expect(fitPadding(3840, 2160)).toBe(90);
    expect(fitPadding(1000, 800)).toBe(40);
  });
});


const session = (id: string) => ({ id, name: id, shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false });
const defaultArgs = (overrides: Partial<UseTerminalSpaceArgs> = {}): UseTerminalSpaceArgs => ({
  workspaceId: "w-hook",
  groups: [{ id: "g1", terminalIds: ["a", "b"] }],
  terminals: [session("a"), session("b")],
  activeGroupId: "g1",
  activeTerminalId: "a",
  restoring: false,
  ...overrides,
});

function pointerEvent(clientX: number, clientY: number, pointerId = 1) {
  const currentTarget = {
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => false,
    releasePointerCapture: vi.fn(),
  };
  return { button: 0, pointerId, clientX, clientY, preventDefault: vi.fn(), stopPropagation: vi.fn(), currentTarget } as unknown as ReactPointerEvent<HTMLElement>;
}

type Space = ReturnType<typeof useTerminalSpace>;
/** A press on the card's title bar: from there a drag moves the card, from its body it moves the view. */
function pressTitle(space: Space, id: string, clientY: number) {
  const { poses, camera } = space.frame.get();
  space.cameraRef.current = { ...camera, y: poses[id].y + 12 - clientY };
  return pointerEvent(300, clientY);
}

beforeEach(() => {
  localStorage.clear();
  writeSpaceDoc("w-hook", { ...defaultSpaceDoc(), mode: "floating", cameraSet: true, animation: false });
});
afterEach(() => { localStorage.clear(); });

describe("useTerminalSpace hook interactions", () => {
  it("does not dock when the header is clicked near an edge without moving, but docks on a real drag to the edge", () => {
    const onDock = vi.fn();
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: defaultArgs({ onDockToTiledLayout: onDock }) });
    act(() => hook.result.current.startDrag("a", pointerEvent(500, 10)));
    act(() => hook.result.current.endDrag("a", pointerEvent(500, 10)));
    expect(onDock).not.toHaveBeenCalled();
    expect(hook.result.current.mode).toBe("floating");

    act(() => hook.result.current.startDrag("a", pressTitle(hook.result.current, "a", 300)));
    act(() => hook.result.current.moveDrag("a", pointerEvent(500, 10)));
    act(() => hook.result.current.endDrag("a", pointerEvent(500, 10)));
    expect(onDock).toHaveBeenCalledWith("a", "top");
    expect(hook.result.current.mode).toBe("tiled");
  });

  it("nudges only the axis named by the handle, respects the minimum size and ignores tiled mode", () => {
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: defaultArgs() });
    const initial = hook.result.current.frame.get().poses.a;
    let handled = false;
    act(() => { handled = hook.result.current.nudgeResize("a", "right", "ArrowRight"); });
    expect(handled).toBe(true);
    expect(hook.result.current.frame.get().poses.a.width).toBe(initial.width + 24);
    expect(hook.result.current.frame.get().poses.a.height).toBe(initial.height);

    act(() => { hook.result.current.nudgeResize("a", "top", "ArrowDown"); });
    expect(hook.result.current.frame.get().poses.a.height).toBe(initial.height - 24);
    expect(hook.result.current.frame.get().poses.a.y).toBe(initial.y + 24);
    expect(hook.result.current.nudgeResize("a", "bottom", "ArrowLeft")).toBe(false);
    expect(hook.result.current.nudgeResize("a", "left", "ArrowUp")).toBe(false);

    act(() => hook.result.current.setMode("tiled"));
    expect(hook.result.current.nudgeResize("a", "right", "ArrowRight")).toBe(false);
  });

  it("keeps manual positions per layout and restores them when switching back", () => {
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: defaultArgs() });
    act(() => hook.result.current.startDrag("a", pressTitle(hook.result.current, "a", 300)));
    act(() => hook.result.current.moveDrag("a", pointerEvent(390, 345)));
    act(() => hook.result.current.endDrag("a", pointerEvent(390, 345)));
    act(() => hook.result.current.setMotion("off"));
    act(() => hook.result.current.zoom100());
    const moved = hook.result.current.frame.get().poses.a;
    expect(moved.x).not.toBe(hook.result.current.frame.get().poses.b.x);
    act(() => hook.result.current.setLayout("lanes"));
    expect(hook.result.current.layout).toBe("lanes");
    const lanesRect = hook.result.current.frame.get().poses.a;
    expect({ x: lanesRect.x, y: lanesRect.y }).not.toEqual({ x: moved.x, y: moved.y });
    act(() => hook.result.current.setLayout("constellations"));
    act(() => hook.result.current.zoom100());
    expect(hook.result.current.frame.get().poses.a).toMatchObject({ x: moved.x, y: moved.y, width: moved.width, height: moved.height });
  });

  it("syncs selection when activeTerminalId changes and clears it when the terminal closes", () => {
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: defaultArgs() });
    expect(hook.result.current.selectedId).toBe("a");
    hook.rerender(defaultArgs({ activeTerminalId: "b" }));
    expect(hook.result.current.selectedId).toBe("b");
    hook.rerender(defaultArgs({ activeTerminalId: "b", terminals: [session("b")], groups: [{ id: "g1", terminalIds: ["b"] }] }));
    expect(hook.result.current.selectedId).toBe("b");
    hook.rerender(defaultArgs({ activeTerminalId: null, terminals: [], groups: [{ id: "g1", terminalIds: [] }] }));
    expect(hook.result.current.selectedId).toBeNull();
    void spaceStorageKey;
  });
});
