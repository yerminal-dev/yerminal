import { describe, expect, it } from "vitest";
import {
  convertLegacyRect, defaultSpaceDoc, LEGACY_FLOATING_STORAGE_PREFIX, legacyFloatingStorageKey, readSpaceDoc, sanitizeSpaceDoc,
  spaceStorageKey, splitSavedWindows, writeSpaceDoc,
} from "../../../src/features/terminal/space/spaceStorage";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    raw: data,
  };
}

const groups = [{ id: "g1" }, { id: "g2" }];
const legacyKey = legacyFloatingStorageKey("w1", "g1");
const legacyKeyTwo = legacyFloatingStorageKey("w1", "g2");

describe("space storage", () => {
  it("returns safe defaults for missing or corrupt data", () => {
    expect(readSpaceDoc("w1", groups, "g1", memoryStorage())).toEqual(defaultSpaceDoc());
    expect(readSpaceDoc("w1", groups, "g1", memoryStorage({ [spaceStorageKey("w1")]: "{broken" }))).toEqual(defaultSpaceDoc());
    expect(readSpaceDoc("w1", groups, "g1", memoryStorage({ [legacyKey]: "not json", [legacyKeyTwo]: "[]" }))).toEqual(defaultSpaceDoc());
    expect(sanitizeSpaceDoc({ layout: "orbits", mode: 3, camera: { x: "x", y: 2, z: 99 }, windows: { a: { x: "n", y: 1, width: 2, height: 3 }, b: { x: 1, y: 2, width: 10, height: 20 } } })).toMatchObject({
      layout: "constellations", mode: "tiled", camera: { x: 0, y: 0, z: 1 }, windows: { b: { x: 1, y: 2, width: 240, height: 160 } },
    });
  });

  it("migrates old percentage layouts without deleting or rewriting the old keys", () => {
    const oldOne = JSON.stringify({ workspaceId: "w1:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 }, gone: { x: 33, y: 33, width: 30, height: 30 } } });
    const oldTwo = JSON.stringify({ workspaceId: "w1:g2", mode: "tiled", positions: { b: { x: 5, y: 63, width: 30, height: 30 } } });
    const storage = memoryStorage({ [legacyKey]: oldOne, [legacyKeyTwo]: oldTwo });
    const doc = readSpaceDoc("w1", groups, "g1", storage);
    expect(doc.mode).toBe("floating");
    expect(doc.layout).toBe("constellations");
    expect(doc.cameraSet).toBe(false);
    expect(doc.windows.a).toMatchObject({ x: 0.61 * 1440, y: 0.07 * 900, width: 0.30 * 1440, height: 0.30 * 900, manual: true });
    expect(doc.windows.b.x).toBeCloseTo(1600 + 0.05 * 1440);
    expect(doc.manualByLayout.constellations).toEqual(doc.windows);
    expect(doc.manualByLayout.lanes).toEqual({});
    expect(storage.raw.get(legacyKey)).toBe(oldOne);
    expect(storage.raw.get(legacyKeyTwo)).toBe(oldTwo);
    expect(storage.raw.has(spaceStorageKey("w1"))).toBe(false);
  });

  it("inherits floating only from the active group's old layout and ignores another workspace", () => {
    const activeFloating = memoryStorage({ [legacyKey]: JSON.stringify({ workspaceId: "w1:g1", mode: "floating", positions: { a: { x: 1, y: 2, width: 30, height: 30 } } }) });
    expect(readSpaceDoc("w1", groups, "g1", activeFloating).mode).toBe("floating");
    expect(readSpaceDoc("w1", groups, "g2", activeFloating).mode).toBe("tiled");
    const other = memoryStorage({ [legacyKey]: JSON.stringify({ workspaceId: "other:g1", mode: "floating", positions: { a: { x: 1, y: 2, width: 30, height: 30 } } }) });
    expect(readSpaceDoc("w1", groups, "g1", other).windows).toEqual({});
  });

  it("writes the new key only, round-trips camera, windows and missing awaiting entries", () => {
    const storage = memoryStorage();
    const doc = { ...defaultSpaceDoc(), mode: "floating" as const, layout: "lanes" as const, camera: { x: -40, y: 12, z: 0.8 }, cameraSet: true, windows: { a: { x: 10, y: 20, width: 400, height: 300, manual: true } }, awaiting: { late: { x: 1, y: 2, width: 300, height: 200 } }, filter: "g2", animation: false };
    expect(writeSpaceDoc("w1", doc, storage)).toBe(true);
    expect([...storage.raw.keys()]).toEqual([spaceStorageKey("w1")]);
    const read = readSpaceDoc("w1", groups, "g1", storage);
    expect(read).toMatchObject({ mode: "floating", layout: "lanes", camera: { x: -40, y: 12, z: 0.8 }, cameraSet: true, filter: "g2", animation: false });
    expect(read.windows.a).toEqual({ x: 10, y: 20, width: 400, height: 300, manual: true });
    expect(read.awaiting.late).toEqual({ x: 1, y: 2, width: 300, height: 200 });
    expect(storage.raw.has(`${LEGACY_FLOATING_STORAGE_PREFIX}w1:g1`)).toBe(false);
  });

  it("keeps separate manual positions per layout and validates malformed per-layout maps", () => {
    const storage = memoryStorage();
    const doc = {
      ...defaultSpaceDoc(),
      windows: { a: { x: 10, y: 20, width: 960, height: 600, manual: true as const } },
      manualByLayout: {
        constellations: { a: { x: 10, y: 20, width: 960, height: 600, manual: true as const } },
        lanes: { a: { x: 900, y: 700, width: 960, height: 600, manual: true as const } },
      },
    };
    expect(writeSpaceDoc("w1", doc, storage)).toBe(true);
    expect(readSpaceDoc("w1", groups, "g1", storage).manualByLayout).toEqual(doc.manualByLayout);
    const malformed = sanitizeSpaceDoc({ layout: "lanes", windows: {}, manualByLayout: { constellations: { a: { x: 1, y: 2, width: 3, height: 4 } }, lanes: "bad" } });
    expect(malformed?.manualByLayout.lanes).toEqual({});
    expect(malformed?.manualByLayout.constellations.a).toEqual({ x: 1, y: 2, width: 240, height: 160, manual: true });
  });

  it("keeps saved windows for late terminals during restore and drops them afterward", () => {
    const saved = { a: { x: 0, y: 0, width: 300, height: 200, manual: true }, late: { x: 10, y: 10, width: 300, height: 200, manual: true } };
    expect(splitSavedWindows(saved, ["a"], true)).toEqual({ windows: { a: saved.a }, awaiting: { late: { x: 10, y: 10, width: 300, height: 200 } } });
    expect(splitSavedWindows(saved, ["a"], false)).toEqual({ windows: { a: saved.a }, awaiting: {} });
  });

  it("converts rects and reports storage write failures without throwing", () => {
    expect(convertLegacyRect({ x: -10, y: 70, width: 5, height: 30 }, 0)).toEqual({ x: 0, y: 630, width: 240, height: 270 });
    const failing = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(writeSpaceDoc("w1", defaultSpaceDoc(), failing)).toBe(false);
  });
});
