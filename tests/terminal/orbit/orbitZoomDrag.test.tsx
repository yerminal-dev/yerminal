import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import type { OrbitDrag } from "../../../src/features/terminal/orbit/orbitTypes";
import { ctrlWheel, dispatchPointer, makeCard, makeEngine, renderZoomStage } from "./orbitZoomHarness";

afterEach(() => cleanup());

// Content 900x700, one 224x140 card: the card centre may travel x in [112, 788], y in [70, 630].
const MIN_X = 112, MAX_X = 788, MIN_Y = 70, MAX_Y = 630;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function grab(zoom: number, start: { x: number; y: number } = { x: 400, y: 300 }) {
  const drags: OrbitDrag[] = [];
  const eng = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 } }, onSetDrag: (d) => drags.push(d) });
  const r = renderZoomStage({ engine: eng.engine, initialZoom: zoom, cards: [makeCard({ id: "c0" })] });
  const card = r.view.container.querySelector<HTMLElement>('[data-orbit-card-id="c0"]')!;
  dispatchPointer(card, "pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: start.x, clientY: start.y });
  const point = () => {
    const last = drags.filter((d): d is Exclude<OrbitDrag, null> => d !== null).at(-1);
    return last ? last.point : undefined;
  };
  return {
    r,
    point,
    move(x: number, y: number) { dispatchPointer(window, "pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y }); return point(); },
    release(x: number, y: number) { dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: x, clientY: y }); },
  };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("orbit drag keeps the grab offset at zoom 1 (B1)", () => {
  it("overshooting each edge and coming back puts the card where the pointer is", () => {
    const cases: Array<{ over: [number, number]; back: [number, number]; expect: [number, number] }> = [
      { over: [1400, 300], back: [700, 300], expect: [600, 300] },   // right
      { over: [-600, 300], back: [300, 300], expect: [200, 300] },   // left
      { over: [400, -600], back: [400, 400], expect: [300, 400] },   // top
      { over: [400, 2000], back: [400, 500], expect: [300, 500] },   // bottom
    ];
    for (const c of cases) {
      const g = grab(1);
      g.move(c.over[0], c.over[1]);
      const back = g.move(c.back[0], c.back[1])!;
      expect(back.x).toBeCloseTo(c.expect[0], 9);
      expect(back.y).toBeCloseTo(c.expect[1], 9);
      g.release(c.back[0], c.back[1]);
      cleanup();
    }
  });

  it("50 random pointer sequences give exactly the 269235f positions at zoom 1", () => {
    const rnd = mulberry32(231);
    for (let run = 0; run < 50; run += 1) {
      const g = grab(1);
      let x = 400, y = 300;
      const moves = 2 + Math.floor(rnd() * 8);
      for (let index = 0; index < moves; index += 1) {
        const nx = index === 0 ? 400 + (rnd() < 0.5 ? -1 : 1) * (20 + rnd() * 80) : -700 + rnd() * 2600;
        const ny = index === 0 ? 300 + (rnd() < 0.5 ? -1 : 1) * (20 + rnd() * 40) : -700 + rnd() * 2400;
        const p = g.move(nx, ny)!;
        // 269235f: the card is clamp(start + (pointer - pointerStart)); the start is (300,300).
        expect(p.x, `run ${run} move ${index} x`).toBeCloseTo(clamp(300 + (nx - 400), MIN_X, MAX_X), 9);
        expect(p.y, `run ${run} move ${index} y`).toBeCloseTo(clamp(300 + (ny - 300), MIN_Y, MAX_Y), 9);
        x = nx; y = ny;
      }
      expect(x).toBeDefined(); expect(y).toBeDefined();
      g.release(x, y);
      cleanup();
    }
  });

  for (const zoom of [0.5, 2.5]) {
    it(`at zoom ${zoom} the card comes back from an overshoot with the pointer`, () => {
      const g = grab(zoom);
      g.move(2400, 300);
      const back = g.move(600, 300)!;
      const expected = clamp(300 + (600 - 400) / zoom, MIN_X, MAX_X);
      expect(back.x).toBeCloseTo(expected, 9);
      expect(back.y).toBeCloseTo(300, 9);
      g.release(600, 300);
    });
  }

  it("a zoom change mid-drag does not jump the card", () => {
    const g = grab(1);
    expect(g.move(410, 350)).toEqual({ x: 310, y: 350 });
    const r = g.r;
    ctrlWheel(r.stage, { clientX: 500, clientY: 300, deltaY: -100 });
    expect(g.move(410, 350)).toEqual({ x: 310, y: 350 });
    g.release(410, 350);
  });
});

