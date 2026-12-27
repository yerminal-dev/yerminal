import { describe, expect, it } from "vitest";
import { spacePose } from "../../../src/features/terminal/space/spaceMorph";
import type { SpaceTileInput } from "../../../src/features/terminal/space/spaceModel";
import {
  computeSpaceTiles, SPACE_TILE_SIZES, tileSizeForKind, type SpaceTileLayoutMode,
} from "../../../src/features/terminal/space/spaceTiles";

type GroupSpec = { id: string; lead: boolean; kids: number; grandParents: number; shells: number };

const FIXTURES: Record<number, GroupSpec[]> = {
  6: [
    { id: "api", lead: true, kids: 2, grandParents: 0, shells: 0 },
    { id: "web", lead: true, kids: 1, grandParents: 0, shells: 0 },
    { id: "data", lead: false, kids: 0, grandParents: 0, shells: 1 },
  ],
  22: [
    { id: "api", lead: true, kids: 4, grandParents: 1, shells: 1 },
    { id: "web", lead: true, kids: 4, grandParents: 0, shells: 1 },
    { id: "infra", lead: true, kids: 2, grandParents: 0, shells: 1 },
    { id: "data", lead: true, kids: 2, grandParents: 0, shells: 1 },
  ],
  40: [
    { id: "api", lead: true, kids: 5, grandParents: 2, shells: 2 },
    { id: "web", lead: true, kids: 5, grandParents: 1, shells: 2 },
    { id: "infra", lead: true, kids: 4, grandParents: 1, shells: 1 },
    { id: "data", lead: true, kids: 5, grandParents: 1, shells: 2 },
  ],
};

function fixture(count: 6 | 22 | 40): SpaceTileInput {
  const groups: { id: string; terminalIds: string[] }[] = [];
  const terminals: SpaceTileInput["terminals"][number][] = [];
  for (const spec of FIXTURES[count]) {
    const ids: string[] = [];
    if (spec.lead) {
      const leadId = `${spec.id}-lead`;
      ids.push(leadId);
      terminals.push({ id: leadId, isAgent: true });
    }
    const kidIds: string[] = [];
    for (let index = 0; index < spec.kids; index += 1) {
      const kidId = `${spec.id}-k${index + 1}`;
      kidIds.push(kidId);
      ids.push(kidId);
      terminals.push({ id: kidId, parentId: `${spec.id}-lead`, isAgent: true });
    }
    for (let parentIndex = 0; parentIndex < spec.grandParents; parentIndex += 1) {
      const parentId = kidIds[parentIndex % Math.max(1, kidIds.length)];
      for (let grand = 0; grand < 2; grand += 1) {
        const grandId = `${spec.id}-g${parentIndex + 1}-${grand + 1}`;
        ids.push(grandId);
        terminals.push({ id: grandId, parentId, isAgent: true });
      }
    }
    for (let index = 0; index < spec.shells; index += 1) {
      const shellId = `${spec.id}-shell${index + 1}`;
      ids.push(shellId);
      terminals.push({ id: shellId, isAgent: false });
    }
    groups.push({ id: spec.id, terminalIds: ids });
  }
  return { groups, terminals };
}

function overlaps(first: { x: number; y: number; width: number; height: number }, second: { x: number; y: number; width: number; height: number }): boolean {
  return first.x < second.x + second.width - 1e-6
    && second.x < first.x + first.width - 1e-6
    && first.y < second.y + second.height - 1e-6
    && second.y < first.y + first.height - 1e-6;
}

const LAYOUTS: readonly SpaceTileLayoutMode[] = ["constellations", "lanes"];
const ZOOMS = [0.2, 0.36, 0.5, 0.74, 1] as const;

describe("space tile layouts", () => {
  it("assigns the approved world sizes and kinds", () => {
    expect(tileSizeForKind("lead")).toEqual({ width: 960, height: 296 });
    expect(tileSizeForKind("shell")).toEqual({ width: 726, height: 194 });
    expect(tileSizeForKind("agent")).toEqual({ width: 748, height: 214 });
    expect(tileSizeForKind("grand")).toEqual({ width: 690, height: 178 });
    const layout = computeSpaceTiles(fixture(22), "constellations");
    const kinds = new Set(Object.values(layout.tiles).map((tile) => tile.kind));
    expect(kinds).toEqual(new Set(["lead", "agent", "grand", "shell"]));
    for (const tile of Object.values(layout.tiles)) {
      expect({ width: tile.rect.width, height: tile.rect.height }).toEqual(SPACE_TILE_SIZES[tile.kind]);
    }
  });

  for (const count of [6, 22, 40] as const) {
    for (const mode of LAYOUTS) {
      it(`places ${count} terminals with ${mode} deterministically and without overlap`, () => {
        const input = fixture(count);
        const layout = computeSpaceTiles(input, mode);
        expect(layout.order).toHaveLength(count);
        expect(Object.keys(layout.tiles)).toHaveLength(count);
        expect(layout.bounds.width).toBeGreaterThan(0);
        expect(layout.bounds.height).toBeGreaterThan(0);
        for (const group of input.groups) {
          expect(layout.groupBounds[group.id]).toBeDefined();
          expect(layout.groupBounds[group.id].width).toBeGreaterThan(0);
        }
        for (const id of layout.order) {
          const tile = layout.tiles[id];
          if (!tile.parentId) continue;
          const parentIndex = layout.order.indexOf(tile.parentId);
          if (parentIndex >= 0) expect(parentIndex).toBeLessThan(layout.order.indexOf(id));
        }
        const again = computeSpaceTiles(input, mode);
        expect(again).toEqual(layout);
        for (const z of ZOOMS) {
          const poses = layout.order.map((id) => spacePose(layout.tiles[id], layout, z));
          const againPoses = again.order.map((id) => spacePose(again.tiles[id], again, z));
          expect(againPoses).toEqual(poses);
          for (let first = 0; first < poses.length; first += 1) {
            for (let second = first + 1; second < poses.length; second += 1) {
              expect(overlaps(poses[first], poses[second])).toBe(false);
            }
          }
        }
      });
    }
  }

  it("handles orphan parents, parent cycles and empty groups in both layouts", () => {
    const orphanInput: SpaceTileInput = {
      groups: [{ id: "g", terminalIds: ["orphan-agent", "orphan-shell"] }],
      terminals: [
        { id: "orphan-agent", parentId: "missing-parent", isAgent: true },
        { id: "orphan-shell", parentId: "missing-too", isAgent: false },
      ],
    };
    const cycleInput: SpaceTileInput = {
      groups: [{ id: "cycle", terminalIds: ["a", "b", "c", "d"] }],
      terminals: [
        { id: "a", parentId: "b", isAgent: true },
        { id: "b", parentId: "a", isAgent: true },
        { id: "c", parentId: "c", isAgent: true },
        { id: "d", parentId: "c", isAgent: true },
      ],
    };
    const emptyInput: SpaceTileInput = {
      groups: [{ id: "empty", terminalIds: [] }, { id: "data", terminalIds: ["shell"] }],
      terminals: [{ id: "shell", isAgent: false }],
    };
    const totallyEmpty: SpaceTileInput = {
      groups: [{ id: "empty", terminalIds: [] }],
      terminals: [],
    };
    for (const mode of LAYOUTS) {
      for (const input of [orphanInput, cycleInput, emptyInput, totallyEmpty]) {
        let layout: ReturnType<typeof computeSpaceTiles> | null = null;
        expect(() => { layout = computeSpaceTiles(input, mode); }).not.toThrow();
        if (!layout) continue;
        for (const tile of Object.values(layout.tiles)) {
          expect([tile.rect.x, tile.rect.y, tile.rect.width, tile.rect.height].every(Number.isFinite)).toBe(true);
        }
        expect([layout.bounds.x, layout.bounds.y, layout.bounds.width, layout.bounds.height].every(Number.isFinite)).toBe(true);
      }
      const orphanLayout = computeSpaceTiles(orphanInput, mode);
      expect(orphanLayout.order).toHaveLength(2);
      const cycleLayout = computeSpaceTiles(cycleInput, mode);
      expect(cycleLayout.order).toHaveLength(4);
      const emptyLayout = computeSpaceTiles(emptyInput, mode);
      expect(emptyLayout.groupBounds.empty).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      expect(emptyLayout.order).toEqual(["shell"]);
      const noneLayout = computeSpaceTiles(totallyEmpty, mode);
      expect(noneLayout.tiles).toEqual({});
      expect(noneLayout.order).toEqual([]);
    }
  });
});
