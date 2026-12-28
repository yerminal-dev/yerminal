import { describe, expect, it } from "vitest";
import {
  ORBIT_PREFS_STORAGE_PREFIX,
  defaultOrbitPrefs,
  minimizeIdle,
  orbitPrefsStorageKey,
  readOrbitPrefs,
  writeOrbitPrefs,
} from "../../../src/features/terminal/orbit/orbitPrefs";
import type { OrbitCardData, OrbitStatus } from "../../../src/features/terminal/orbit/orbitTypes";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    length: data.size,
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    raw: data,
  } as Storage & { raw: Map<string, string> };
}

function card(id: string, status: OrbitStatus, minimized: boolean): OrbitCardData {
  return {
    id, name: id, role: "", status, time: "", task: "", lineCount: 0, choices: [],
    satellite: false, childCount: 0, minimized,
  };
}

describe("orbit preferences", () => {
  it("returns defaults for missing or corrupt storage", () => {
    const storage = memoryStorage();
    expect(readOrbitPrefs("w1", storage)).toEqual({ minimizedIds: [], running: true, speed: 1 });
    storage.setItem(orbitPrefsStorageKey("w1"), "{broken");
    expect(readOrbitPrefs("w1", storage)).toEqual(defaultOrbitPrefs());
    storage.setItem(orbitPrefsStorageKey("w1"), "[]");
    expect(readOrbitPrefs("w1", storage)).toEqual(defaultOrbitPrefs());
    storage.setItem(orbitPrefsStorageKey("w1"), JSON.stringify({
      minimizedIds: "x", running: "no", speed: 3,
    }));
    expect(readOrbitPrefs("w1", storage)).toEqual({ minimizedIds: [], running: true, speed: 1 });
  });

  it("sanitizes partial fields and keeps valid values", () => {
    const storage = memoryStorage({
      [orbitPrefsStorageKey("w1")]: JSON.stringify({
        minimizedIds: ["a", "a", "", 7, "b"],
        running: false,
        speed: 4,
      }),
    });
    expect(readOrbitPrefs("w1", storage)).toEqual({ minimizedIds: ["a", "b"], running: false, speed: 4 });
  });

  it("writes per workspace and survives storage failures", () => {
    const storage = memoryStorage();
    writeOrbitPrefs("w1", { minimizedIds: ["a", "b"], running: false, speed: 2 }, storage);
    writeOrbitPrefs("w2", { minimizedIds: [], running: true, speed: 4 }, storage);
    expect(storage.getItem(orbitPrefsStorageKey("w1"))).toBe(
      JSON.stringify({ minimizedIds: ["a", "b"], running: false, speed: 2 }),
    );
    expect(readOrbitPrefs("w1", storage)).toEqual({ minimizedIds: ["a", "b"], running: false, speed: 2 });
    expect(readOrbitPrefs("w2", storage)).toEqual({ minimizedIds: [], running: true, speed: 4 });
    expect(orbitPrefsStorageKey("w1")).toBe(`${ORBIT_PREFS_STORAGE_PREFIX}w1`);

    writeOrbitPrefs("w1", { minimizedIds: ["a", "a", ""], running: true, speed: 8 as unknown as 1 }, storage);
    expect(readOrbitPrefs("w1", storage)).toEqual({ minimizedIds: ["a"], running: true, speed: 1 });

    const broken = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("full"); },
    } as unknown as Storage;
    expect(readOrbitPrefs("w1", broken)).toEqual(defaultOrbitPrefs());
    expect(() => writeOrbitPrefs("w1", defaultOrbitPrefs(), broken)).not.toThrow();
  });
});

describe("minimize idle toggle", () => {
  it("minimises orbiting idle and done cards and keeps existing minimised cards", () => {
    const cards = [
      card("a", "idle", false),
      card("b", "done", false),
      card("c", "running", false),
      card("d", "waiting", true),
      card("e", "running", true),
    ];
    expect(minimizeIdle(cards)).toEqual(["a", "b", "d", "e"]);
  });

  it("restores passive cards when none is orbiting, leaving other minimised cards alone", () => {
    const cards = [
      card("a", "idle", true),
      card("b", "done", true),
      card("c", "running", false),
      card("d", "waiting", true),
      card("e", "running", true),
    ];
    expect(minimizeIdle(cards)).toEqual(["d", "e"]);
    expect(minimizeIdle([])).toEqual([]);
  });

  it("minimises passive cards again even when a passive card was already minimised", () => {
    const cards = [
      card("a", "idle", true),
      card("b", "done", false),
      card("c", "waiting", false),
    ];
    expect(minimizeIdle(cards)).toEqual(["a", "b"]);
  });
});
