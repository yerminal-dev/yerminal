import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { defaultSpaceDoc, legacyFloatingStorageKey, readSpaceDoc, splitSavedWindows, writeSpaceDoc, spaceStorageKey } from "../../src/features/terminal/space/spaceStorage";
import type { SpaceRect } from "../../src/features/terminal/space/spaceTypes";
import { useTerminalSpace, type UseTerminalSpaceArgs } from "../../src/features/terminal/space/useTerminalSpace";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    raw: data,
  };
}

const saved = { a: { x: 100, y: 200, width: 300, height: 200 }, b: { x: 400, y: 500, width: 300, height: 200 }, c: { x: 700, y: 800, width: 300, height: 200 } };

describe("saved space windows while terminals restore one by one", () => {
  it("keeps saved manual windows for late terminals and drops missing ones after restore", () => {
    const withManual = {
      a: { ...saved.a, manual: true },
      late: { ...saved.b, manual: true },
      gone: { ...saved.c, manual: true },
    };
    expect(splitSavedWindows(withManual, ["a"], true)).toEqual({
      windows: { a: withManual.a },
      awaiting: { late: saved.b, gone: saved.c },
    });
    expect(splitSavedWindows(withManual, ["a"], false)).toEqual({ windows: { a: withManual.a }, awaiting: {} });
  });

  it("promotes an awaiting legacy position to a manual window only when its terminal arrives", () => {
    const storage = memoryStorage({
      [legacyFloatingStorageKey("w", "g1")]: JSON.stringify({ workspaceId: "w:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 }, late: { x: 5, y: 63, width: 30, height: 30 }, gone: { x: 33, y: 33, width: 30, height: 30 } } }),
    });
    const doc = readSpaceDoc("w", [{ id: "g1" }], "g1", storage);
    expect(doc.mode).toBe("floating");
    const splice = splitSavedWindows(doc.windows, [], true);
    expect(Object.keys(splice.awaiting).sort()).toEqual(["a", "gone", "late"]);
  });

  it("keeps workspaces separate and never deletes the old keys when writing", () => {
    const storage = memoryStorage({
      [legacyFloatingStorageKey("w", "g1")]: JSON.stringify({ workspaceId: "w:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 } } }),
      [legacyFloatingStorageKey("v", "g2")]: JSON.stringify({ workspaceId: "v:g2", mode: "floating", positions: { z: { x: 12, y: 12, width: 30, height: 30 } } }),
    });
    const w = readSpaceDoc("w", [{ id: "g1" }], "g1", storage);
    const v = readSpaceDoc("v", [{ id: "g2" }], "g2", storage);
    expect(Object.keys(w.windows)).toEqual(["a"]);
    expect(Object.keys(v.windows)).toEqual(["z"]);
    writeSpaceDoc("w", { ...defaultSpaceDoc(), windows: w.windows }, storage);
    expect(storage.raw.has(spaceStorageKey("w"))).toBe(true);
    expect(storage.raw.has(legacyFloatingStorageKey("w", "g1"))).toBe(true);
    expect(storage.raw.has(legacyFloatingStorageKey("v", "g2"))).toBe(true);
  });

  it("keeps explicit manual windows through a layout switch while camera and layout stay per workspace", () => {
    const storage = memoryStorage();
    const manual = { x: 100, y: 200, width: 300, height: 200, manual: true };
    const doc = { ...defaultSpaceDoc(), camera: { x: -30, y: 15, z: 0.75 }, cameraSet: true, layout: "lanes" as const, windows: { a: manual } };
    writeSpaceDoc("w", doc, storage);
    const read = readSpaceDoc("w", [{ id: "g1" }], "g1", storage);
    expect(read.layout).toBe("lanes");
    expect(read.camera).toEqual({ x: -30, y: 15, z: 0.75 });
    expect(read.windows.a).toEqual(manual);
  });
});


const hookSession = (id: string) => ({ id, name: id, shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false });
const box = (x: number, y: number): SpaceRect => ({ x, y, width: 320, height: 220 });
const rect = (x: number, y: number) => ({ ...box(x, y), manual: true as const });
const savedDoc = (windows: Record<string, ReturnType<typeof rect>>) => ({ ...defaultSpaceDoc(), mode: "floating" as const, cameraSet: true, camera: { x: 0, y: 0, z: 1 }, animation: false, windows });
const propsFor = (workspaceId: string, ids: string[], restoring: boolean, groupId = "g1"): UseTerminalSpaceArgs => ({
  workspaceId,
  groups: [{ id: groupId, terminalIds: ids }],
  terminals: ids.map(hookSession),
  activeGroupId: groupId,
  activeTerminalId: ids[0] ?? null,
  restoring,
});
const storedDocs = (workspaceId: string) => JSON.parse(localStorage.getItem(spaceStorageKey(workspaceId)) ?? "{}") as { windows?: Record<string, unknown>; awaiting?: Record<string, unknown> };
const wait = (ms = 160) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const pointer = (clientX: number, clientY: number, pointerId = 1) => {
  const currentTarget = { setPointerCapture: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {} };
  return { button: 0, pointerId, clientX, clientY, preventDefault: () => {}, stopPropagation: () => {}, currentTarget } as unknown as Parameters<ReturnType<typeof useTerminalSpace>["startDrag"]>[1];
};

describe("useTerminalSpace hook: late restore lifecycle", () => {
  it("saves awaiting positions during restoring and promotes then drops them correctly", async () => {
    localStorage.clear();
    writeSpaceDoc("w-restore", savedDoc({ a: rect(10, 20), late: rect(400, 300), gone: rect(900, 500) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-restore", ["a"], true) });
    await wait();
    expect(Object.keys(storedDocs("w-restore").windows ?? {})).toEqual(["a"]);
    expect(Object.keys(storedDocs("w-restore").awaiting ?? {}).sort()).toEqual(["gone", "late"]);

    hook.rerender(propsFor("w-restore", ["a", "late"], true));
    await wait();
    expect(Object.keys(storedDocs("w-restore").windows ?? {}).sort()).toEqual(["a", "late"]);
    expect(storedDocs("w-restore").windows?.late).toMatchObject({ x: 400, y: 300 });
    expect(Object.keys(storedDocs("w-restore").awaiting ?? {})).toEqual(["gone"]);

    hook.rerender(propsFor("w-restore", ["a", "late"], false));
    await wait();
    expect(Object.keys(storedDocs("w-restore").windows ?? {}).sort()).toEqual(["a", "late"]);
    expect(storedDocs("w-restore").awaiting).toEqual({});
    expect(hook.result.current.rects.late).toMatchObject({ x: 400, y: 300 });
    expect(hook.result.current.rects.a).toMatchObject({ x: 10, y: 20 });
  });

  it("flushes the old workspace before debounce when switching workspace mid-restore", async () => {
    localStorage.clear();
    writeSpaceDoc("w-old", savedDoc({ late: rect(300, 200) }));
    writeSpaceDoc("w-new", savedDoc({ z: rect(700, 600) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-old", [], true) });
    expect(Object.keys(storedDocs("w-old").windows ?? {})).toEqual(["late"]);
    hook.rerender(propsFor("w-new", ["z"], true, "g2"));
    await wait();
    expect(Object.keys(storedDocs("w-old").awaiting ?? {})).toEqual(["late"]);
    expect(storedDocs("w-old").windows).toEqual({});
    expect(hook.result.current.rects.z).toMatchObject({ x: 700, y: 600 });
    expect(hook.result.current.mode).toBe("floating");
  });

  it("keeps a drag made during restore and still attaches saved positions to late terminals", async () => {
    localStorage.clear();
    writeSpaceDoc("w-drag", savedDoc({ a: rect(100, 100), late: rect(1200, 700) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-drag", ["a"], true) });
    const initial = hook.result.current.rects.a;
    act(() => hook.result.current.startDrag("a", pointer(200, 200)));
    act(() => hook.result.current.moveDrag("a", pointer(320, 260)));
    act(() => hook.result.current.endDrag("a", pointer(320, 260)));
    const moved = hook.result.current.rects.a;
    expect(moved.x).toBeGreaterThan(initial.x);
    expect(moved.y).toBeGreaterThan(initial.y);
    hook.rerender(propsFor("w-drag", ["a", "late"], true));
    await wait();
    const stored = JSON.parse(localStorage.getItem(spaceStorageKey("w-drag")) ?? "{}") as { windows?: Record<string, { x: number; y: number }> };
    expect(stored.windows?.a.x).toBeCloseTo(moved.x, 3);
    expect(stored.windows?.a.y).toBeCloseTo(moved.y, 3);
    expect(stored.windows?.late).toMatchObject({ x: 1200, y: 700 });
  });

  it("forgets a terminal that fails during restore, keeps the awaiting ones, then drops missing entries", async () => {
    localStorage.clear();
    writeSpaceDoc("w-fail", savedDoc({ a: rect(10, 10), b: rect(500, 10), c: rect(900, 10) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-fail", ["a"], true) });
    hook.rerender(propsFor("w-fail", [], true));
    await wait();
    expect(storedDocs("w-fail").windows).toEqual({});
    expect(Object.keys(storedDocs("w-fail").awaiting ?? {}).sort()).toEqual(["b", "c"]);
    hook.rerender(propsFor("w-fail", [], false));
    await wait();
    expect(storedDocs("w-fail").windows).toEqual({});
    expect(storedDocs("w-fail").awaiting).toEqual({});
  });

  it("fits all windows when the saved camera points away from every terminal", async () => {
    localStorage.clear();
    writeSpaceDoc("w-offworld", { ...savedDoc({ a: rect(0, 0), b: rect(1100, 0) }), cameraSet: true, camera: { x: 50000, y: 50000, z: 1 } });
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-offworld", ["a", "b"], false) });
    await wait();
    const camera = hook.result.current.camera;
    expect(camera.x).toBeLessThan(2000);
    expect(camera.y).toBeGreaterThan(-1000);
    expect(camera.y).toBeLessThan(2000);
    expect(camera.z).toBeLessThan(1);
  });

  it("does not place a new terminal on the saved slot of an awaiting terminal", async () => {
    localStorage.clear();
    writeSpaceDoc("w-slot", savedDoc({ a: rect(10, 10), b: rect(1000, 700) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-slot", ["a"], true) });
    hook.rerender(propsFor("w-slot", ["new", "a"], true));
    hook.rerender(propsFor("w-slot", ["new", "a", "b"], false));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const added = hook.result.current.rects.new;
    const b = hook.result.current.rects.b;
    const overlaps = added.x < b.x + b.width && b.x < added.x + added.width && added.y < b.y + b.height && b.y < added.y + added.height;
    expect(overlaps).toBe(false);
    expect(b).toMatchObject({ x: 1000, y: 700 });
  });
});
