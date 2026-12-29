import { describe, expect, it } from "vitest";
import type { SpaceTileInput } from "../../../src/features/terminal/space/spaceModel";
import { buildSpacePoseForId, buildSpacePoses, fitGroupCamera, makeSpaceTileLayout, spaceTileInput, worldDeltaToTileOffset } from "../../../src/features/terminal/space/spacePoses";
import { computeOrbitPlan } from "../../../src/features/terminal/space/spaceOrbit";
import { openingOrientation } from "../../../src/features/terminal/space/spaceTrackball";

const terminals = [
  { id: "a", name: "a", shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false },
  { id: "a1", name: "a1", shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false, parentId: "a" },
  { id: "b", name: "b", shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false },
];
const groups = [{ id: "api", terminalIds: ["a", "a1"] }, { id: "web", terminalIds: ["b"] }];
const input: SpaceTileInput = spaceTileInput(groups, terminals);

describe("space poses", () => {
  it("builds tile poses that grow from tile to window size and follow tile offsets", () => {
    const tiles = makeSpaceTileLayout(input, "constellations");
    const card = buildSpacePoses({ layout: "constellations", tiles, orbitPlan: null, z: 0.2 });
    const tile = tiles.tiles.a;
    expect(card.poses.a).toMatchObject({ x: tile.rect.x, y: tile.rect.y, width: tile.rect.width, height: tile.rect.height, progress: 0 });
    const zoomed = buildSpacePoses({
      layout: "constellations",
      tiles,
      orbitPlan: null,
      z: 1,
      windowSizes: { a: { width: 640, height: 400 } },
      tileOffsets: { a: { x: 30, y: -20 } },
    });
    expect(zoomed.poses.a.width).toBeCloseTo(640, 6);
    expect(zoomed.poses.a.height).toBeCloseTo(400, 6);
    expect(zoomed.poses.a.progress).toBe(1);
    const plain = buildSpacePoses({ layout: "constellations", tiles, orbitPlan: null, z: 1 });
    const plainCentre = { x: plain.poses.a.x + plain.poses.a.width / 2, y: plain.poses.a.y + plain.poses.a.height / 2 };
    const movedCentre = { x: zoomed.poses.a.x + zoomed.poses.a.width / 2, y: zoomed.poses.a.y + zoomed.poses.a.height / 2 };
    expect(movedCentre.x - plainCentre.x).toBeCloseTo(30 * 1.42, 5);
    expect(movedCentre.y - plainCentre.y).toBeCloseTo(-20 * 3.05, 5);
    expect(zoomed.groupOf).toEqual({ a: "api", a1: "api", b: "web" });
  });

  it("maps world drag deltas back into tile-space offsets", () => {
    expect(worldDeltaToTileOffset("constellations", 0.2, 12, -8)).toEqual({ x: 12, y: -8 });
    const atFull = worldDeltaToTileOffset("constellations", 1, 142, 305);
    expect(atFull.x).toBeCloseTo(100, 6);
    expect(atFull.y).toBeCloseTo(100, 6);
    expect(worldDeltaToTileOffset("orbit", 1, 15, -25)).toEqual({ x: 15, y: -25 });
  });

  it("builds orbit poses with progress, window sizes, offsets and labels", () => {
    const orbitPlan = computeOrbitPlan(input);
    const small = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan,
      z: 0.2,
      orbit: openingOrientation(),
      phase: { shared: 0, group: 0 },
    });
    expect(small.poses.a.progress).toBe(0);
    expect(small.labels.length).toBeGreaterThan(0);
    const full = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan,
      z: 1,
      orbit: openingOrientation(),
      phase: { shared: 0, group: 0 },
      windowSizes: { a: { width: 1000, height: 560 } },
      tileOffsets: { a: { x: 40, y: -15 } },
    });
    expect(full.poses.a.progress).toBe(1);
    expect(full.poses.a.width).toBeCloseTo(1000, 4);
    expect(full.poses.a.height).toBeCloseTo(560, 4);
    expect(full.labels.find((label) => label.groupId === "api")?.groupId).toBe("api");
    const noOffset = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan,
      z: 1,
      orbit: openingOrientation(),
      phase: { shared: 0, group: 0 },
      windowSizes: { a: { width: 1000, height: 560 } },
    });
    expect(full.poses.a.x + full.poses.a.width / 2 - (noOffset.poses.a.x + noOffset.poses.a.width / 2)).toBeCloseTo(40, 4);
    expect(full.poses.a.y + full.poses.a.height / 2 - (noOffset.poses.a.y + noOffset.poses.a.height / 2)).toBeCloseTo(-15, 4);
  });

  it("resolves a single pose at another zoom and keeps group ids stable", () => {
    const tiles = makeSpaceTileLayout(input, "lanes");
    const result = buildSpacePoses({
      layout: "lanes",
      tiles,
      orbitPlan: null,
      z: 1,
      windowSizes: { a: { width: 800, height: 500 } },
    });
    expect(buildSpacePoseForId({ layout: "lanes", tiles, orbitPlan: null, z: 1, windowSizes: { a: { width: 800, height: 500 } } }, "a", 1)).toEqual(result.poses.a);
    expect(buildSpacePoseForId({ layout: "lanes", tiles, orbitPlan: null, z: 1 }, "missing", 1)).toBeNull();
    expect(result.groupOf.a).toBe("api");
    expect(result.groupOf.b).toBe("web");
  });
});

describe("group fit", () => {
  const viewport = { width: 1440, height: 900 };
  const terminals = Array.from({ length: 9 }, (_, index) => ({ id: `t${index}`, ...(index > 2 ? { parentId: `t${index % 3}` } : {}) }));
  const groups = [0, 1, 2].map((group) => ({ id: `g${group}`, terminalIds: terminals.filter((_, index) => index % 3 === group).map((item) => item.id) }));
  const input = spaceTileInput(groups, terminals);

  it.each(["constellations", "lanes", "orbit"] as const)("shows every card of the group in %s from any zoom", (layout) => {
    const tiles = layout === "orbit" ? null : makeSpaceTileLayout(input, layout);
    const orbitPlan = layout === "orbit" ? computeOrbitPlan(input) : null;
    for (const z of [0.2, 0.5, 1]) {
      for (const group of groups) {
        const source = { layout, tiles, orbitPlan, z, orbit: openingOrientation() };
        const camera = fitGroupCamera(source, group.id, viewport)!;
        const { poses } = buildSpacePoses({ ...source, z: camera.z });
        for (const id of group.terminalIds) {
          const pose = poses[id];
          expect((pose.x - camera.x) * camera.z).toBeGreaterThanOrEqual(0);
          expect((pose.y - camera.y) * camera.z).toBeGreaterThanOrEqual(74);
          expect((pose.x + pose.width - camera.x) * camera.z).toBeLessThanOrEqual(viewport.width);
          expect((pose.y + pose.height - camera.y) * camera.z).toBeLessThanOrEqual(viewport.height);
        }
      }
    }
  });
});
