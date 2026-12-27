import { describe, expect, it } from "vitest";
import {
  convertLegacyRect, defaultSpaceDoc, LEGACY_FLOATING_STORAGE_PREFIX, legacyFloatingStorageKey,
  readSpaceDoc, sanitizeSpaceDoc, sanitizeSpaceQuat, sanitizeWindowSize, spaceStorageKey, spaceStorageKeyV1,
  splitSavedWindows, writeSpaceDoc,
} from "../../../src/features/terminal/space/spaceStorage";
import { openingOrientation } from "../../../src/features/terminal/space/spaceTrackball";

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
    expect(defaultSpaceDoc()).toMatchObject({
      version: 2, layout: "constellations", motion: "lively", orbit: openingOrientation(),
      tileOffsets: { constellations: {}, lanes: {}, orbit: {} },
    });
  });

  it("sanitizes invalid quaternions, sizes, motion and offsets with safe fallbacks", () => {
    expect(sanitizeSpaceQuat({ x: "x", y: 0, z: 0, w: 1 })).toEqual(openingOrientation());
    expect(sanitizeSpaceQuat({ x: 0, y: 0, z: 0, w: 0 })).toEqual(openingOrientation());
    expect(sanitizeSpaceQuat({ x: 0, y: 0, z: 0, w: 2 })).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(sanitizeSpaceQuat({ x: 1, y: 2, z: 3, w: 4 })).toMatchObject({ x: 1 / Math.sqrt(30), y: 2 / Math.sqrt(30) });
    expect(sanitizeWindowSize({ width: "bad", height: -5 })).toEqual({ width: 240, height: 160 });
    expect(sanitizeWindowSize({ width: 300, height: 200 })).toEqual({ width: 300, height: 200 });
    expect(sanitizeWindowSize(null)).toBeNull();
    const doc = sanitizeSpaceDoc({
      version: 2,
      layout: "orbits",
      mode: 3,
      camera: { x: "x", y: 2, z: 99 },
      windows: { b: { x: 1, y: 2, width: 10, height: 20 }, bad: { x: "n", y: 1, width: 2, height: 3 } },
      manualByLayout: { constellations: { a: { x: 1, y: 2, width: 3, height: 4 } }, lanes: "bad" },
      windowSizes: { a: { width: "x", height: -4 }, b: { width: 300, height: 200 }, bad: null },
      tileOffsets: {
        constellations: { a: { x: 12, y: -8 }, bad: { x: "n", y: 1 } },
        lanes: "bad",
        orbit: { a: { x: -5, y: 8 } },
      },
      orbit: { x: 0, y: 0, z: 0, w: 0 },
      motion: "wild",
    });
    expect(doc).toMatchObject({
      version: 2, layout: "constellations", mode: "tiled", camera: { x: 0, y: 0, z: 1 },
      motion: "lively", orbit: openingOrientation(),
      windowSizes: { a: { width: 240, height: 160 }, b: { width: 300, height: 200 } },
      tileOffsets: { constellations: { a: { x: 12, y: -8 } }, lanes: {}, orbit: { a: { x: -5, y: 8 } } },
    });
    expect(doc?.windows.b).toMatchObject({ width: 240, height: 160 });
    expect(doc?.windows.bad).toBeUndefined();
  });

  it("migrates a v1 doc from the old key: sizes kept, positions dropped, old key untouched", () => {
    const v1Key = spaceStorageKeyV1("w1");
    const v1 = JSON.stringify({
      version: 1, layout: "lanes", mode: "floating", camera: { x: -40, y: 12, z: 0.8 }, cameraSet: true,
      windows: { a: { x: 10, y: 20, width: 400, height: 300, manual: true }, bad: { x: 1, y: 2, width: "no", height: 10 } },
      manualByLayout: { constellations: { a: { x: 0, y: 0, width: 500, height: 350, manual: true } }, lanes: { a: { x: 1, y: 2, width: 600, height: 360, manual: true } } },
      awaiting: { late: { x: 30, y: 40, width: 300, height: 200 } },
      tileOffsets: { constellations: { a: { x: 9, y: 9 } }, lanes: { a: { x: 8, y: 8 } }, orbit: { a: { x: 7, y: 7 } } },
      filter: "g2", animation: false,
    });
    const storage = memoryStorage({ [v1Key]: v1 });
    const doc = readSpaceDoc("w1", groups, "g1", storage);
    expect(doc).toMatchObject({
      version: 2, layout: "lanes", mode: "floating", camera: { x: -40, y: 12, z: 0.8 }, cameraSet: true,
      filter: "g2", motion: "off", animation: false, orbit: openingOrientation(),
      windows: {}, manualByLayout: { constellations: {}, lanes: {}, orbit: {} },
      tileOffsets: { constellations: {}, lanes: {}, orbit: {} },
      windowSizes: { a: { width: 400, height: 300 }, late: { width: 300, height: 200 } },
    });
    expect(doc.awaiting.late).toEqual({ x: 0, y: 0, width: 300, height: 200 });
    expect(storage.raw.get(v1Key)).toBe(v1);
    expect(storage.raw.has(spaceStorageKey("w1"))).toBe(false);
  });

  it("migrates legacy percentage layouts without deleting or rewriting the old keys", () => {
    const oldOne = JSON.stringify({ workspaceId: "w1:g1", mode: "floating", positions: { a: { x: 61, y: 7, width: 30, height: 30 }, gone: { x: 33, y: 33, width: 30, height: 30 } } });
    const oldTwo = JSON.stringify({ workspaceId: "w1:g2", mode: "tiled", positions: { b: { x: 5, y: 63, width: 30, height: 30 } } });
    const storage = memoryStorage({ [legacyKey]: oldOne, [legacyKeyTwo]: oldTwo });
    const doc = readSpaceDoc("w1", groups, "g1", storage);
    expect(doc.mode).toBe("floating");
    expect(doc.layout).toBe("constellations");
    expect(doc.cameraSet).toBe(false);
    expect(doc.windows).toEqual({});
    expect(doc.tileOffsets).toEqual({ constellations: {}, lanes: {}, orbit: {} });
    expect(doc.windowSizes.a).toEqual({ width: 0.30 * 1440, height: 0.30 * 900 });
    expect(doc.windowSizes.b).toEqual({ width: 0.30 * 1440, height: 0.30 * 900 });
    expect(storage.raw.get(legacyKey)).toBe(oldOne);
    expect(storage.raw.get(legacyKeyTwo)).toBe(oldTwo);
    expect(storage.raw.has(spaceStorageKey("w1"))).toBe(false);
  });

  it("inherits floating only from the active group's old layout and ignores another workspace", () => {
    const activeFloating = memoryStorage({ [legacyKey]: JSON.stringify({ workspaceId: "w1:g1", mode: "floating", positions: { a: { x: 1, y: 2, width: 30, height: 30 } } }) });
    expect(readSpaceDoc("w1", groups, "g1", activeFloating).mode).toBe("floating");
    expect(readSpaceDoc("w1", groups, "g2", activeFloating).mode).toBe("tiled");
    const other = memoryStorage({ [legacyKey]: JSON.stringify({ workspaceId: "other:g1", mode: "floating", positions: { a: { x: 1, y: 2, width: 30, height: 30 } } }) });
    expect(readSpaceDoc("w1", groups, "g1", other).windowSizes).toEqual({});
  });

  it("writes the v2 key only, round-trips new fields and leaves old keys alone", () => {
    const v1Key = spaceStorageKeyV1("w1");
    const storage = memoryStorage({ [v1Key]: "old", [legacyKey]: "legacy" });
    const doc = {
      ...defaultSpaceDoc(),
      mode: "floating" as const,
      layout: "orbit" as const,
      camera: { x: -40, y: 12, z: 0.8 },
      cameraSet: true,
      windows: { a: { x: 10, y: 20, width: 400, height: 300, manual: true } },
      awaiting: { late: { x: 1, y: 2, width: 300, height: 200 } },
      filter: "g2",
      animation: false,
      windowSizes: { a: { width: 640, height: 480 }, late: { width: 500, height: 360 } },
      tileOffsets: {
        constellations: { a: { x: 12, y: -8 } },
        lanes: { late: { x: 4, y: 5 } },
        orbit: { a: { x: -10, y: 20 } },
      },
      orbit: { x: 0, y: 0, z: 0, w: 2 },
      motion: "calm" as const,
    };
    expect(writeSpaceDoc("w1", doc, storage)).toBe(true);
    expect(storage.raw.has(spaceStorageKey("w1"))).toBe(true);
    expect(storage.raw.get(v1Key)).toBe("old");
    expect(storage.raw.get(legacyKey)).toBe("legacy");
    const read = readSpaceDoc("w1", groups, "g1", storage);
    expect(read).toMatchObject({
      version: 2, mode: "floating", layout: "orbit", camera: { x: -40, y: 12, z: 0.8 }, cameraSet: true,
      filter: "g2", animation: false, motion: "calm", orbit: { x: 0, y: 0, z: 0, w: 1 },
      windowSizes: { a: { width: 640, height: 480 }, late: { width: 500, height: 360 } },
      tileOffsets: doc.tileOffsets,
    });
    expect(read.windows.a).toEqual({ x: 10, y: 20, width: 400, height: 300, manual: true });
    expect(read.awaiting.late).toEqual({ x: 1, y: 2, width: 300, height: 200 });
  });

  it("derives missing sizes from current-controller windows and keeps per-layout manual maps", () => {
    const storage = memoryStorage();
    const doc = {
      ...defaultSpaceDoc(),
      windows: { a: { x: 10, y: 20, width: 960, height: 600, manual: true as const } },
      manualByLayout: {
        constellations: { a: { x: 10, y: 20, width: 960, height: 600, manual: true as const } },
        lanes: { a: { x: 900, y: 700, width: 820, height: 540, manual: true as const } },
        orbit: {},
      },
    };
    expect(writeSpaceDoc("w1", doc, storage)).toBe(true);
    const read = readSpaceDoc("w1", groups, "g1", storage);
    expect(read.manualByLayout).toEqual(doc.manualByLayout);
    expect(read.windowSizes.a).toEqual({ width: 960, height: 600 });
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
    expect(LEGACY_FLOATING_STORAGE_PREFIX).toBe("yerminal:floating-terminal-layout:v1:");
  });
});
