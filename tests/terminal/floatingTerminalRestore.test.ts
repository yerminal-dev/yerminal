import { act, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFloatingTerminalLayout, type FloatingTerminalRect } from "../../src/features/terminal/floatingTerminalLayout";

// A restart adds the saved terminals one by one, at least 40 ms apart, while the layout is already mounted.
const rect = (x: number, y: number): FloatingTerminalRect => ({ x, y, width: 30, height: 30 });
const SAVED = { a: rect(61, 7), b: rect(5, 63), c: rect(33, 41) };
const key = (workspaceId: string) => `yerminal:floating-terminal-layout:v1:${workspaceId}`;
const save = (workspaceId: string, positions: Record<string, FloatingTerminalRect>) => localStorage.setItem(key(workspaceId), JSON.stringify({ workspaceId, mode: "floating", positions }));
const stored = (workspaceId: string) => JSON.parse(localStorage.getItem(key(workspaceId))!).positions as Record<string, FloatingTerminalRect>;

type Props = { ids: string[]; restoring: boolean; workspaceId?: string };
function start(initialProps: Props) {
  const hook = renderHook(({ ids, restoring, workspaceId = "w" }: Props) => useFloatingTerminalLayout(workspaceId, ids, undefined, restoring), { initialProps });
  const step = (props: Props, ms = 45) => {
    hook.rerender(props);
    act(() => { vi.advanceTimersByTime(ms); });
  };
  return { ...hook, step };
}

function pointer(clientX: number, clientY: number) {
  const pane = document.createElement("div");
  pane.getBoundingClientRect = () => ({ left: 610, top: 70, width: 300, height: 300, x: 610, y: 70, right: 910, bottom: 370, toJSON: () => ({}) });
  const currentTarget = { closest: () => pane, setPointerCapture: vi.fn(), hasPointerCapture: () => false, releasePointerCapture: vi.fn() };
  return { button: 0, pointerId: 1, clientX, clientY, preventDefault: vi.fn(), stopPropagation: vi.fn(), currentTarget } as unknown as ReactPointerEvent<HTMLElement>;
}

function createSurface(size = 1000) {
  const surface = document.createElement("div");
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: size, height: size, x: 0, y: 0, right: size, bottom: size, toJSON: () => ({}) });
  for (const name of ["clientWidth", "clientHeight", "offsetWidth", "offsetHeight"]) Object.defineProperty(surface, name, { configurable: true, value: size });
  return surface;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("floating positions while saved terminals start one by one", () => {
  it.each([{ name: "no terminal", ids: [] as string[] }, { name: "one terminal", ids: ["a"] }])("gives late terminals their saved position when the start has $name", ({ ids }) => {
    save("w", SAVED);
    const { result, step } = start({ ids, restoring: true });
    // Long enough for the debounced save to run with an incomplete list.
    act(() => { vi.advanceTimersByTime(300); });
    expect(stored("w")).toEqual(SAVED);
    step({ ids: ["a"], restoring: true });
    step({ ids: ["a", "b"], restoring: true }, 300);
    step({ ids: ["a", "b", "c"], restoring: true });
    step({ ids: ["a", "b", "c"], restoring: false }, 300);
    expect(result.current.mode).toBe("floating");
    expect(result.current.positions).toEqual(SAVED);
    expect(stored("w")).toEqual(SAVED);
  });

  it("uses the saved position when the last terminal arrives together with the end of the restore", () => {
    save("w", SAVED);
    const { result, step } = start({ ids: ["a", "b"], restoring: true });
    step({ ids: ["a", "b", "c"], restoring: false }, 300);
    expect(result.current.positions).toEqual(SAVED);
  });

  it("keeps the positions of two workspaces apart when the user switches during the restore", () => {
    const other = { a: rect(12, 12), z: rect(50, 60) };
    save("w", SAVED);
    save("v", other);
    const { result, step } = start({ ids: ["a"], restoring: true });
    step({ workspaceId: "v", ids: [], restoring: true }, 300);
    expect(result.current.positions).toEqual({});
    step({ workspaceId: "v", ids: ["a", "z"], restoring: true }, 300);
    expect(result.current.positions).toEqual(other);
    step({ workspaceId: "w", ids: ["a", "b", "c"], restoring: false }, 300);
    expect(result.current.positions).toEqual(SAVED);
    expect(stored("v")).toEqual(other);
    expect(stored("w")).toEqual(SAVED);
  });

  it("keeps a move the user makes during the restore, and still restores the rest", () => {
    save("w", SAVED);
    const { result, step } = start({ ids: ["a"], restoring: true });
    result.current.surfaceRef.current = createSurface();
    act(() => result.current.startDrag("a", pointer(620, 80)));
    act(() => result.current.moveDrag("a", pointer(210, 480)));
    act(() => result.current.endDrag("a", pointer(210, 480)));
    const moved = { ...SAVED.a, x: 20, y: 47 };
    expect(result.current.positions.a).toEqual(moved);
    step({ ids: ["a", "b", "c"], restoring: true });
    step({ ids: ["a", "b", "c"], restoring: false }, 300);
    expect(result.current.positions).toEqual({ ...SAVED, a: moved });
    expect(stored("w")).toEqual({ ...SAVED, a: moved });
  });

  it("forgets a terminal that is closed or fails to start during the restore, and keeps the ones still to come", () => {
    save("w", SAVED);
    const { result, step } = start({ ids: ["a"], restoring: true });
    step({ ids: [], restoring: true }, 300);
    expect(stored("w")).toEqual({ b: SAVED.b, c: SAVED.c });
    step({ ids: ["b", "c"], restoring: false }, 300);
    expect(result.current.positions).toEqual({ b: SAVED.b, c: SAVED.c });
  });

  it("clears positions of terminals that never came back once the restore has finished", () => {
    save("w", SAVED);
    const { step } = start({ ids: ["a"], restoring: true });
    step({ ids: ["a", "b"], restoring: true }, 300);
    expect(stored("w")).toEqual(SAVED);
    step({ ids: ["a", "b"], restoring: false }, 300);
    expect(stored("w")).toEqual({ a: SAVED.a, b: SAVED.b });
  });

  it("does not open a new terminal on a position that a terminal still to come has saved", () => {
    // The first default slot of a two-terminal layout.
    save("w", { a: rect(61, 7), b: rect(3, 3) });
    const { result, step } = start({ ids: ["a"], restoring: true });
    step({ ids: ["new", "a"], restoring: true });
    step({ ids: ["new", "a", "b"], restoring: false }, 300);
    const { a, b, new: added } = result.current.positions;
    expect(a).toEqual(rect(61, 7));
    expect(b).toEqual(rect(3, 3));
    expect(Math.abs(added.x - b.x) >= 3 || Math.abs(added.y - b.y) >= 3).toBe(true);
  });

  it("moves a late terminal back inside a canvas that is smaller than when it was saved", () => {
    save("w", SAVED);
    const { result, step } = start({ ids: ["a"], restoring: true });
    result.current.surfaceRef.current = createSurface(400);
    step({ ids: ["a", "b"], restoring: false }, 300);
    // The minimum height is 160px, 40% of 400px, so y cannot pass 60%.
    expect(result.current.positions.b).toEqual({ ...SAVED.b, y: 60 });
  });
});
