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

  it("keeps legacy window sizes without promoting old positions to manual or awaiting windows", () => {
    const storage = memoryStorage({
      [legacyFloatingStorageKey("w", "g1")]: JSON.stringify({ workspaceId: "w:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 }, late: { x: 5, y: 63, width: 30, height: 30 }, gone: { x: 33, y: 33, width: 30, height: 30 } } }),
    });
    const doc = readSpaceDoc("w", [{ id: "g1" }], "g1", storage);
    expect(doc.mode).toBe("floating");
    expect(doc.windows).toEqual({});
    expect(doc.awaiting).toEqual({});
    expect(Object.keys(doc.windowSizes).sort()).toEqual(["a", "gone", "late"]);
    expect(doc.windowSizes.late).toEqual({ width: 432, height: 270 });
    const splice = splitSavedWindows(doc.windows, [], true);
    expect(splice.awaiting).toEqual({});
  });

  it("keeps workspaces separate and never deletes the old keys when writing", () => {
    const storage = memoryStorage({
      [legacyFloatingStorageKey("w", "g1")]: JSON.stringify({ workspaceId: "w:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 } } }),
      [legacyFloatingStorageKey("v", "g2")]: JSON.stringify({ workspaceId: "v:g2", mode: "floating", positions: { z: { x: 12, y: 12, width: 30, height: 30 } } }),
    });
    const w = readSpaceDoc("w", [{ id: "g1" }], "g1", storage);
    const v = readSpaceDoc("v", [{ id: "g2" }], "g2", storage);
    expect(Object.keys(w.windowSizes)).toEqual(["a"]);
    expect(Object.keys(v.windowSizes)).toEqual(["z"]);
    expect(w.windows).toEqual({});
    expect(v.windows).toEqual({});
    writeSpaceDoc("w", { ...defaultSpaceDoc(), windowSizes: w.windowSizes }, storage);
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
const storedDocs = (workspaceId: string) => JSON.parse(localStorage.getItem(spaceStorageKey(workspaceId)) ?? "{}") as {
  windows?: Record<string, unknown>;
  awaiting?: Record<string, unknown>;
  windowSizes?: Record<string, { width: number; height: number }>;
  tileOffsets?: { constellations?: Record<string, { x: number; y: number }> };
};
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
    expect(hook.result.current.frame.get().poses.late).toMatchObject({ width: 320, height: 220 });
    expect(hook.result.current.frame.get().poses.a).toMatchObject({ width: 320, height: 220 });
    expect(storedDocs("w-restore").windowSizes?.late).toEqual({ width: 320, height: 220 });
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
    expect(hook.result.current.frame.get().poses.z).toMatchObject({ width: 320, height: 220 });
    expect(hook.result.current.mode).toBe("floating");
  });

  it("keeps a drag made during restore and still attaches saved sizes to late terminals", async () => {
    localStorage.clear();
    writeSpaceDoc("w-drag", savedDoc({ a: rect(100, 100), late: rect(1200, 700) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-drag", ["a"], true) });
    const initial = hook.result.current.frame.get().poses.a;
    const title = initial.y + 12;
    act(() => hook.result.current.startDrag("a", pointer(200, title)));
    act(() => hook.result.current.moveDrag("a", pointer(320, title + 60)));
    act(() => hook.result.current.endDrag("a", pointer(320, title + 60)));
    const moved = hook.result.current.frame.get().poses.a;
    expect(moved.x).toBeGreaterThan(initial.x);
    expect(moved.y).toBeGreaterThan(initial.y);
    hook.rerender(propsFor("w-drag", ["a", "late"], true));
    await wait();
    const stored = storedDocs("w-drag");
    expect(stored.tileOffsets?.constellations?.a.x).toBeGreaterThan(0);
    expect(stored.tileOffsets?.constellations?.a.y).toBeGreaterThan(0);
    expect(stored.windowSizes?.a).toEqual({ width: 320, height: 220 });
    expect(stored.windowSizes?.late).toEqual({ width: 320, height: 220 });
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
    const added = hook.result.current.frame.get().poses.new;
    const b = hook.result.current.frame.get().poses.b;
    const overlaps = added.x < b.x + b.width && b.x < added.x + added.width && added.y < b.y + b.height && b.y < added.y + added.height;
    expect(overlaps).toBe(false);
    expect(b).toMatchObject({ width: 320, height: 220 });
    expect(storedDocs("w-slot").windowSizes?.b).toEqual({ width: 320, height: 220 });
  });
});

describe("useTerminalSpace hook: camera lifecycle and closed slots", () => {
  it("prunes a closed terminal from every layout map even when only an inactive layout holds it", async () => {
    localStorage.clear();
    const doc = {
      ...savedDoc({ a: rect(10, 10) }),
      layout: "lanes" as const,
      windows: { a: rect(10, 10) },
      manualByLayout: { constellations: { gone: rect(400, 400) }, lanes: { a: rect(10, 10), stale: rect(700, 700) } },
    };
    writeSpaceDoc("w-orphan", doc);
    renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-orphan", ["a"], false) });
    await wait();
    const stored = JSON.parse(localStorage.getItem(spaceStorageKey("w-orphan")) ?? "{}") as { manualByLayout?: { constellations?: Record<string, unknown>; lanes?: Record<string, unknown> } };
    expect(Object.keys(stored.manualByLayout?.constellations ?? {})).toEqual([]);
    expect(Object.keys(stored.manualByLayout?.lanes ?? {})).toEqual(["a"]);
  });

  it("flushes the live camera on workspace switch and unmount before a pending wheel commit", async () => {
    localStorage.clear();
    writeSpaceDoc("w-live-a", savedDoc({ a: rect(10, 10) }));
    writeSpaceDoc("w-live-b", savedDoc({ b: rect(20, 20) }));
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-live-a", ["a"], false) });
    act(() => hook.result.current.centerOn({ x: 400, y: 300 }, false));
    const live = { ...hook.result.current.cameraRef.current };
    expect(live.z).toBeCloseTo(1);
    expect(live.x).not.toBeCloseTo(0);
    hook.rerender(propsFor("w-live-b", ["b"], false, "g2"));
    const storedOld = JSON.parse(localStorage.getItem(spaceStorageKey("w-live-a")) ?? "{}") as { camera?: { x: number; y: number; z: number }; cameraSet?: boolean };
    expect(storedOld.camera).toEqual(live);
    expect(storedOld.cameraSet).toBe(true);

    act(() => hook.result.current.centerOn({ x: 500, y: 450 }, false));
    const liveB = { ...hook.result.current.cameraRef.current };
    hook.unmount();
    const storedB = JSON.parse(localStorage.getItem(spaceStorageKey("w-live-b")) ?? "{}") as { camera?: { x: number; y: number; z: number } };
    expect(storedB.camera).toEqual(liveB);
  });

  it("commits the live camera when a window drag interrupts an animated flight", async () => {
    localStorage.clear();
    writeSpaceDoc("w-interrupt", { ...savedDoc({ a: rect(10, 10), b: rect(1200, 10) }), animation: true, camera: { x: 0, y: 0, z: 1 }, cameraSet: true });
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: propsFor("w-interrupt", ["a", "b"], false) });
    const flightCamera = { x: -180, y: -96, z: 0.625 };
    const snappedCamera = { x: -179.2, y: -96, z: 0.625 };
    hook.result.current.cameraRef.current = flightCamera;
    const title = (hook.result.current.frame.get().poses.a.y - flightCamera.y) * flightCamera.z + 8;
    act(() => hook.result.current.startDrag("a", pointer(200, title)));
    act(() => hook.result.current.cancelDrag("a", pointer(200, title)));
    expect(hook.result.current.camera).toEqual(snappedCamera);
    await wait(200);
    const stored = JSON.parse(localStorage.getItem(spaceStorageKey("w-interrupt")) ?? "{}") as { camera?: { x: number; y: number; z: number } };
    expect(stored.camera).toEqual(snappedCamera);
  });
});
