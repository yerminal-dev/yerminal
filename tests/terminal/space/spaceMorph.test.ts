import { describe, expect, it } from "vitest";
import {
  anchoredWorldPoint, DEFAULT_WINDOW_SIZE, easedProgress, findSpaceAnchor, fitSpaceCamera, morphEase, morphPhaseAlphas,
  morphProgress, MORPH_END_ZOOM, MORPH_SPREAD_X, MORPH_SPREAD_Y, MORPH_START_ZOOM, spaceCameraAt, spacePose, spreadPoint,
  tileBoundsCenter, unspreadPoint,
} from "../../../src/features/terminal/space/spaceMorph";
import type { SpaceTileInput } from "../../../src/features/terminal/space/spaceModel";
import { computeSpaceTiles, type SpaceTileLayoutMode } from "../../../src/features/terminal/space/spaceTiles";
import type { SpacePoint } from "../../../src/features/terminal/space/spaceTypes";

function sampleInput(): SpaceTileInput {
  const terminals: SpaceTileInput["terminals"][number][] = [
    { id: "api-lead", isAgent: true },
    { id: "api-tests", parentId: "api-lead", isAgent: true },
    { id: "api-lint", parentId: "api-lead", isAgent: true },
    { id: "api-build", parentId: "api-lead", isAgent: true },
    { id: "api-fmt", parentId: "api-lint", isAgent: true },
    { id: "api-shell", isAgent: false },
    { id: "web-lead", isAgent: true },
    { id: "web-ui", parentId: "web-lead", isAgent: true },
    { id: "web-e2e", parentId: "web-lead", isAgent: true },
    { id: "web-shell", isAgent: false },
    { id: "data-lead", isAgent: true },
    { id: "data-audit", parentId: "data-lead", isAgent: true },
    { id: "data-shell", isAgent: false },
  ];
  const groups = [
    { id: "api", terminalIds: ["api-lead", "api-tests", "api-lint", "api-build", "api-fmt", "api-shell"] },
    { id: "web", terminalIds: ["web-lead", "web-ui", "web-e2e", "web-shell"] },
    { id: "data", terminalIds: ["data-lead", "data-audit", "data-shell"] },
  ];
  return { groups, terminals };
}

function overlaps(
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
): boolean {
  return first.x < second.x + second.width - 1e-6
    && second.x < first.x + first.width - 1e-6
    && first.y < second.y + second.height - 1e-6
    && second.y < first.y + first.height - 1e-6;
}

const MODES: readonly SpaceTileLayoutMode[] = ["constellations", "lanes"];

describe("space morph", () => {
  it("maps zoom to linear progress, eased progress and continuous phase alphas", () => {
    expect(morphProgress(MORPH_START_ZOOM - 0.1)).toBe(0);
    expect(morphProgress(MORPH_START_ZOOM)).toBe(0);
    expect(morphProgress(MORPH_END_ZOOM)).toBe(1);
    expect(morphProgress(MORPH_END_ZOOM + 0.5)).toBe(1);
    expect(morphProgress(0)).toBe(0);
    expect(morphProgress(Number.NaN)).toBe(0);
    expect(morphProgress(0.5)).toBeGreaterThan(0);
    expect(morphProgress(0.5)).toBeLessThan(1);
    expect(morphProgress(0.5)).toBeCloseTo(Math.log(0.5 / MORPH_START_ZOOM) / Math.log(MORPH_END_ZOOM / MORPH_START_ZOOM), 10);
    expect(easedProgress(0)).toBe(0);
    expect(easedProgress(0.5)).toBe(0.5);
    expect(easedProgress(1)).toBe(1);
    expect(morphEase(MORPH_START_ZOOM)).toBe(0);
    expect(morphEase(MORPH_END_ZOOM)).toBe(1);

    expect(morphPhaseAlphas(0)).toEqual({ header: 0, body: 0, terminalText: 0, summary: 1, path: 0, links: 1 });
    expect(morphPhaseAlphas(1)).toEqual({ header: 1, body: 1, terminalText: 1, summary: 0, path: 1, links: 0 });
    expect(morphPhaseAlphas(0.3).header).toBeCloseTo(0.5, 10);
    expect(morphPhaseAlphas(0.35).body).toBeCloseTo(0.5, 10);
    expect(morphPhaseAlphas(0.57).terminalText).toBeCloseTo(0.5, 10);
    expect(morphPhaseAlphas(0.295).summary).toBeCloseTo(0.5, 10);
    expect(morphPhaseAlphas(0.75).path).toBeCloseTo(0.5, 10);
    expect(morphPhaseAlphas(0.225).links).toBeCloseTo(0.5, 10);
    for (let step = 0; step <= 20; step += 1) {
      const alphas = morphPhaseAlphas(step / 20);
      for (const value of Object.values(alphas)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it("keeps the pose continuous across the morph thresholds", () => {
    const layout = computeSpaceTiles(sampleInput(), "constellations");
    for (const tile of Object.values(layout.tiles)) {
      for (const threshold of [MORPH_START_ZOOM, MORPH_END_ZOOM]) {
        const before = spacePose(tile, layout, threshold - 1e-5);
        const at = spacePose(tile, layout, threshold);
        const after = spacePose(tile, layout, threshold + 1e-5);
        expect(Math.abs(after.x - at.x)).toBeLessThan(0.05);
        expect(Math.abs(after.y - at.y)).toBeLessThan(0.15);
        expect(Math.abs(after.width - at.width)).toBeLessThan(0.05);
        expect(Math.abs(after.height - at.height)).toBeLessThan(0.15);
        expect(Math.abs(at.x - before.x)).toBeLessThan(0.05);
        expect(Math.abs(at.y - before.y)).toBeLessThan(0.15);
        expect(Math.abs(at.width - before.width)).toBeLessThan(0.05);
        expect(Math.abs(at.height - before.height)).toBeLessThan(0.15);
        expect(Math.abs(after.progress - at.progress)).toBeLessThan(1e-4);
      }
    }
  });

  it("grows every card monotonically from tile size to window size", () => {
    const layout = computeSpaceTiles(sampleInput(), "lanes");
    for (const tile of Object.values(layout.tiles)) {
      let previousWidth = -Infinity;
      let previousHeight = -Infinity;
      for (let step = 0; step <= 100; step += 1) {
        const z = 0.2 + (step / 100) * 0.95;
        const pose = spacePose(tile, layout, z);
        expect(pose.width).toBeGreaterThanOrEqual(previousWidth - 1e-10);
        expect(pose.height).toBeGreaterThanOrEqual(previousHeight - 1e-10);
        previousWidth = pose.width;
        previousHeight = pose.height;
      }
      const card = spacePose(tile, layout, 0.2);
      expect(card.x).toBeCloseTo(tile.rect.x, 8);
      expect(card.y).toBeCloseTo(tile.rect.y, 8);
      expect(card.width).toBeCloseTo(tile.rect.width, 8);
      expect(card.height).toBeCloseTo(tile.rect.height, 8);
      expect(card.scale).toBe(1);
      expect(card.fade).toBe(0);
      expect(card.progress).toBe(0);
      const terminal = spacePose(tile, layout, 1);
      expect(terminal.width).toBeCloseTo(DEFAULT_WINDOW_SIZE.width, 8);
      expect(terminal.height).toBeCloseTo(DEFAULT_WINDOW_SIZE.height, 8);
      expect(terminal.progress).toBe(1);
      expect(terminal.order).toBe(layout.order.indexOf(tile.id));
    }
  });

  it("spreads around the tile-bounds centre and the inverse undoes the spread", () => {
    for (const mode of MODES) {
      const layout = computeSpaceTiles(sampleInput(), mode);
      const centre = tileBoundsCenter(layout);
      const points: SpacePoint[] = [
        { x: centre.x + 123, y: centre.y - 456 },
        { x: layout.bounds.x + 10, y: layout.bounds.y + 20 },
        { x: layout.bounds.x + layout.bounds.width - 5, y: layout.bounds.y + layout.bounds.height - 7 },
      ];
      for (const amount of [0, 0.2, 0.5, 1]) {
        expect(spreadPoint(centre, layout, amount)).toEqual(centre);
        expect(unspreadPoint(centre, layout, amount)).toEqual(centre);
        for (const point of points) {
          const spread = spreadPoint(point, layout, amount);
          const back = unspreadPoint(spread, layout, amount);
          expect(back.x).toBeCloseTo(point.x, 8);
          expect(back.y).toBeCloseTo(point.y, 8);
        }
      }
      const point = points[0];
      const full = spreadPoint(point, layout, 1);
      expect(full.x - centre.x).toBeCloseTo((point.x - centre.x) * MORPH_SPREAD_X, 8);
      expect(full.y - centre.y).toBeCloseTo((point.y - centre.y) * MORPH_SPREAD_Y, 8);
      const tile = layout.tiles[layout.order[0]];
      const pose = spacePose(tile, layout, MORPH_END_ZOOM + 0.1);
      const spreadCenter = spreadPoint(
        { x: tile.rect.x + tile.rect.width / 2, y: tile.rect.y + tile.rect.height / 2 },
        layout,
        1,
      );
      expect(pose.x + pose.width / 2).toBeCloseTo(spreadCenter.x, 6);
      expect(pose.y + pose.height / 2).toBeCloseTo(spreadCenter.y, 6);
    }
  });

  it("keeps the anchored card spot under the pointer while zooming", () => {
    const layout = computeSpaceTiles(sampleInput(), "constellations");
    const pointer = { x: 320, y: 240 };
    const tile = layout.tiles[layout.order[0]];
    const startZ = 0.45;
    const startPose = spacePose(tile, layout, startZ);
    const world: SpacePoint = {
      x: startPose.x + startPose.width * 0.25,
      y: startPose.y + startPose.height * 0.3,
    };
    const anchor = findSpaceAnchor(layout, startZ, world);
    expect(anchor).not.toBeNull();
    expect(anchor?.tileId).toBe(tile.id);
    expect(anchor?.fx).toBeCloseTo(0.25, 8);
    expect(anchor?.fy).toBeCloseTo(0.3, 8);
    const nextZ = 0.88;
    const camera = spaceCameraAt(pointer, { x: 0, y: 0 }, nextZ, anchor, layout);
    const expected = anchoredWorldPoint(anchor!, layout, nextZ)!;
    expect(camera.z).toBe(nextZ);
    expect(camera.x + pointer.x / nextZ).toBeCloseTo(expected.x, 8);
    expect(camera.y + pointer.y / nextZ).toBeCloseTo(expected.y, 8);
    const nextPose = spacePose(tile, layout, nextZ);
    expect((camera.x + pointer.x / nextZ) - nextPose.x).toBeCloseTo(nextPose.width * 0.25, 8);
    expect((camera.y + pointer.y / nextZ) - nextPose.y).toBeCloseTo(nextPose.height * 0.3, 8);
    const offsetCamera = spaceCameraAt(pointer, { x: 99, y: 99 }, nextZ, null, layout);
    expect(offsetCamera).toEqual({ x: 99 - pointer.x / nextZ, y: 99 - pointer.y / nextZ, z: nextZ });
    expect(findSpaceAnchor({ ...layout, order: [], tiles: {} }, startZ, world)).toBeNull();
    expect(anchoredWorldPoint({ tileId: tile.id, fx: 0, fy: 0, ox: 0, oy: 0 }, layout, 0.5, undefined, {
      [tile.id]: { x: 30, y: -20 },
    })).not.toBeNull();
  });

  it("fits the tile view at or below 0.354 and keeps tiles clear of the minimap", () => {
    for (const count of [6, 22, 40]) {
      const terminals: SpaceTileInput["terminals"][number][] = [];
      const groups = [{ id: "g", terminalIds: [] as string[] }];
      for (let index = 0; index < count; index += 1) {
        const id = `t${index}`;
        groups[0].terminalIds.push(id);
        terminals.push({ id, parentId: index === 0 ? undefined : "t0", isAgent: index % 5 !== 4 });
      }
      for (const mode of MODES) {
        const layout = computeSpaceTiles({ groups, terminals }, mode);
        const viewport = { width: 1440, height: 900 };
        const plain = fitSpaceCamera(layout, viewport);
        expect(plain.z).toBeGreaterThan(0);
        expect(plain.z).toBeLessThanOrEqual(0.354);
        for (const tile of Object.values(layout.tiles)) {
          const screen = {
            x: (tile.rect.x - plain.x) * plain.z,
            y: (tile.rect.y - plain.y) * plain.z,
            width: tile.rect.width * plain.z,
            height: tile.rect.height * plain.z,
          };
          expect(screen.x).toBeGreaterThanOrEqual(-1e-6);
          expect(screen.y).toBeGreaterThanOrEqual(-1e-6);
          expect(screen.x + screen.width).toBeLessThanOrEqual(viewport.width + 1e-6);
          expect(screen.y + screen.height).toBeLessThanOrEqual(viewport.height + 1e-6);
        }
        const minimap = { x: viewport.width - 170, y: viewport.height - 110, width: 160, height: 98 };
        const avoiding = fitSpaceCamera(layout, viewport, minimap);
        expect(avoiding.z).toBeGreaterThan(0);
        expect(avoiding.z).toBeLessThanOrEqual(plain.z);
        expect(avoiding.z).toBeLessThanOrEqual(0.354);
        const minimapBox = { x: minimap.x - 6, y: minimap.y - 6, width: minimap.width + 12, height: minimap.height + 12 };
        for (const tile of Object.values(layout.tiles)) {
          const screen = {
            x: (tile.rect.x - avoiding.x) * avoiding.z,
            y: (tile.rect.y - avoiding.y) * avoiding.z,
            width: tile.rect.width * avoiding.z,
            height: tile.rect.height * avoiding.z,
          };
          expect(overlaps(screen, minimapBox)).toBe(false);
        }
      }
    }
  });

  it("is deterministic across repeated pose and fit calls", () => {
    const layout = computeSpaceTiles(sampleInput(), "constellations");
    const first = layout.order.map((id) => spacePose(layout.tiles[id], layout, 0.55));
    const second = layout.order.map((id) => spacePose(layout.tiles[id], layout, 0.55));
    expect(second).toEqual(first);
    const viewport = { width: 1200, height: 800 };
    const minimap = { x: 1000, y: 680, width: 168, height: 98 };
    expect(fitSpaceCamera(layout, viewport, minimap)).toEqual(fitSpaceCamera(layout, viewport, minimap));
  });
});
