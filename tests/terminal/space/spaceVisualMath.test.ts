import { describe, expect, it } from "vitest";
import { colorWithAlpha, mixColors, parseCssColor } from "../../../src/features/terminal/space/spaceColors";
import {
  createMinimapProjection, minimapGutterWidth, minimapLabelWidth, minimapProjectPoint, minimapUnprojectPoint,
  placeMinimapGutterLabels, placeMinimapLabels, type MiniBox,
} from "../../../src/features/terminal/space/spaceMinimapMath";

describe("space colors", () => {
  it("parses short, long and rgb() theme values and applies alpha", () => {
    expect(parseCssColor("#abc")).toEqual([170, 187, 204]);
    expect(parseCssColor("#ffc665")).toEqual([255, 198, 101]);
    expect(parseCssColor("#ffc66580")).toEqual([255, 198, 101]);
    expect(parseCssColor("rgb(12, 34, 56)")).toEqual([12, 34, 56]);
    expect(parseCssColor("rgba(12,34,56,0.5)")).toEqual([12, 34, 56]);
    expect(parseCssColor("not-a-color")).toBeNull();
    expect(colorWithAlpha([255, 198, 101], 0.125)).toBe("rgba(255, 198, 101, 0.125)");
    expect(mixColors([0, 0, 0], [255, 255, 255], 0.5)).toEqual([127.5, 127.5, 127.5]);
  });
});

describe("minimap label placement", () => {
  it("keeps labels from overlapping markers and other labels", () => {
    const markers: MiniBox[] = Array.from({ length: 22 }, (_, index) => ({
      x: 6 + (index % 6) * 25, y: 6 + Math.floor(index / 6) * 22, width: 18, height: 12,
    }));
    const labels = [
      { id: "api", text: "api", box: { x: 4, y: 4, width: 95, height: 100 } },
      { id: "web", text: "web", box: { x: 104, y: 4, width: 60, height: 100 } },
      { id: "infra", text: "infra", box: { x: 4, y: 52, width: 95, height: 45 } },
      { id: "data", text: "data", box: { x: 104, y: 52, width: 60, height: 45 } },
    ];
    const placed = placeMinimapLabels(labels, markers, 168, 98);
    const boxes = labels.map((label) => {
      const spot = placed[label.id];
      const width = Math.max(12, label.text.length * 5.8 + 3);
      return { x: spot.x, y: spot.baseline - 10, width, height: 11 };
    });
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
      }
      for (const marker of markers) {
        const a = boxes[i];
        expect(a.x < marker.x + marker.width && marker.x < a.x + a.width && a.y < marker.y + marker.height && marker.y < a.y + a.height).toBe(false);
      }
    }
  });
  it("keeps lanes labels in a left gutter clear of every terminal bar", () => {
    const names = ["api", "web", "infra", "data"];
    const gutter = minimapGutterWidth(names);
    expect(gutter).toBeGreaterThanOrEqual(Math.max(...names.map((name) => minimapLabelWidth(name))) + 6);
    const mapLeft = 6 + gutter;
    const markers: MiniBox[] = names.flatMap((_, groupIndex) => Array.from({ length: 4 }, (__, index) => ({
      x: mapLeft + 2 + index * 25, y: 8 + groupIndex * 22, width: 18, height: 8,
    })));
    const labels = names.map((text, groupIndex) => ({
      id: text, text, box: { x: mapLeft, y: 6 + groupIndex * 22, width: 150, height: 20 },
    }));
    const placed = placeMinimapGutterLabels(labels, 98);
    const boxes = labels.map((label) => ({ text: label.text, x: placed[label.id].x, y: placed[label.id].baseline - 10, width: minimapLabelWidth(label.text), height: 11 }));
    for (let i = 0; i < boxes.length; i += 1) {
      expect(boxes[i].x).toBeGreaterThanOrEqual(0);
      expect(boxes[i].x + boxes[i].width).toBeLessThanOrEqual(mapLeft);
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
      }
      for (const marker of markers) {
        const a = boxes[i];
        expect(a.x < marker.x + marker.width && marker.x < a.x + a.width && a.y < marker.y + marker.height && marker.y < a.y + a.height).toBe(false);
      }
    }
  });
  it("maps a click on a terminal bar centre back to its world position in both layouts", () => {
    const worldBounds = { x: -120, y: 40, width: 5200, height: 3100 };
    const terminal = { x: 1400, y: 900, width: 960, height: 600 };
    const centre = { x: terminal.x + terminal.width / 2, y: terminal.y + terminal.height / 2 };
    const lanesGutter = minimapGutterWidth(["api", "web", "infra", "data"]);
    const constellationProjection = createMinimapProjection(worldBounds, 168, 98, 6, 0);
    const lanesProjection = createMinimapProjection(worldBounds, 168, 98, 6, lanesGutter);
    const constellationClick = minimapProjectPoint(constellationProjection, centre);
    const lanesClick = minimapProjectPoint(lanesProjection, centre);
    expect(minimapProjectPoint(lanesProjection, { x: lanesProjection.minX, y: centre.y }).x).toBeCloseTo(6 + lanesGutter, 8);
    for (const [projection, click] of [[constellationProjection, constellationClick], [lanesProjection, lanesClick]] as const) {
      const back = minimapUnprojectPoint(projection, click);
      expect(back.x).toBeCloseTo(centre.x, 6);
      expect(back.y).toBeCloseTo(centre.y, 6);
    }
  });
});
