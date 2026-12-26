import { describe, expect, it } from "vitest";
import { computeSpaceLayout, DEFAULT_WINDOW_HEIGHT, DEFAULT_WINDOW_WIDTH } from "../../../src/features/terminal/space/spaceLayouts";
import type { SpaceLayoutKind } from "../../../src/features/terminal/space/spaceTypes";

const groups = [
  { id: "api", terminalIds: ["api-root", "api-child", "api-shell"] },
  { id: "web", terminalIds: ["web-root", "web-child", "web-grandchild"] },
];
const terminals = [
  { id: "api-root" },
  { id: "api-child", parentId: "api-root" },
  { id: "api-shell" },
  { id: "web-root" },
  { id: "web-child", parentId: "web-root" },
  { id: "web-grandchild", parentId: "web-child" },
];

function overlaps(first: { x: number; width: number; y: number; height: number }, second: { x: number; width: number; y: number; height: number }) {
  return first.x < second.x + second.width && second.x < first.x + first.width && first.y < second.y + second.height && second.y < first.y + first.height;
}

describe.each<SpaceLayoutKind>(["constellations", "lanes"])("space layout: %s", (layout) => {
  it("is deterministic, sizes every terminal and keeps windows apart", () => {
    const first = computeSpaceLayout({ groups, terminals, layout });
    const second = computeSpaceLayout({ groups, terminals, layout });
    expect(first).toEqual(second);
    expect(Object.keys(first.rects).sort()).toEqual(terminals.map((terminal) => terminal.id).sort());
    for (const rect of Object.values(first.rects)) {
      expect(rect.width).toBe(DEFAULT_WINDOW_WIDTH);
      expect(rect.height).toBe(DEFAULT_WINDOW_HEIGHT);
    }
    const list = Object.values(first.rects);
    for (let index = 0; index < list.length; index += 1) {
      for (let other = index + 1; other < list.length; other += 1) {
        expect(overlaps(list[index], list[other])).toBe(false);
      }
    }
    for (const group of first.groups) expect(first.groupBounds[group.id]).toBeTruthy();
  });

  it("keeps user-moved windows at their manual rect and does not resize others", () => {
    const manual = { "api-child": { x: -900, y: 400, width: 300, height: 200 } };
    const result = computeSpaceLayout({ groups, terminals, layout, manual });
    expect(result.rects["api-child"]).toEqual(manual["api-child"]);
    expect(result.rects["api-root"]).toEqual(computeSpaceLayout({ groups, terminals, layout }).rects["api-root"]);
    expect(result.groupOf["web-child"]).toBe("web");
    expect(result.worldBounds.x).toBeLessThanOrEqual(-900);
  });

  it("assigns terminals not listed in a group to a fallback group instead of dropping them", () => {
    const result = computeSpaceLayout({ groups: [{ id: "one", terminalIds: ["a"] }], terminals: [{ id: "a" }, { id: "b" }], layout });
    expect(result.rects.a).toBeTruthy();
    expect(result.rects.b).toBeTruthy();
  });
});
