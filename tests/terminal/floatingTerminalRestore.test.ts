import { describe, expect, it } from "vitest";
import { defaultSpaceDoc, legacyFloatingStorageKey, readSpaceDoc, splitSavedWindows, writeSpaceDoc, spaceStorageKey } from "../../src/features/terminal/space/spaceStorage";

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
