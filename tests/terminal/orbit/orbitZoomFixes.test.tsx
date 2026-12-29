import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { vi } from "vitest";
import { OrbitView } from "../../../src/features/terminal/orbit/OrbitView";
import type { OrbitPrefs } from "../../../src/features/terminal/orbit/orbitTypes";
import {
  contentEl, contentPointOnScreen, ctrlWheel, makeCard, makeEngine, parseContentTransform, scrollEl, setStageSize,
} from "./orbitZoomHarness";

afterEach(() => cleanup());

function renderOrbit(zoom: number) {
  const cards = [makeCard({ id: "c0" }), makeCard({ id: "c1" })];
  const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } } }).engine;
  function Host() {
    const [prefs, setPrefs] = useState<OrbitPrefs>({ minimizedIds: [], running: false, speed: 1, zoom });
    return <OrbitView cards={cards} engine={engine} prefs={prefs} openId={null} onOpen={vi.fn()} onCloseDialog={vi.fn()}
      onPrefsChange={(next) => setPrefs(next)} onToggleIdle={vi.fn()} onChoice={vi.fn()} onCardMenu={vi.fn()} terminalSlot={null} />;
  }
  const view = render(<Host />);
  const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
  setStageSize(stage, { width: 900, height: 700 });
  return { view, stage };
}

describe("orbit zoom buttons zoom about the visible stage centre (m1)", () => {
  it("+ and - keep the content point at the stage centre within 1 px", () => {
    const r = renderOrbit(1);
    const centre = { x: 450, y: 350 };
    const pointBefore = contentPointOnScreen(r.stage, centre);
    expect(pointBefore.x).toBeCloseTo(450, 5);
    for (const label of ["Zoom in", "Zoom in", "Zoom out", "Zoom out", "Zoom out"]) {
      const before = parseContentTransform(contentEl(r.stage));
      const contentX = (centre.x + scrollEl(r.stage).scrollLeft - before.panX) / before.zoom;
      const contentY = (centre.y + scrollEl(r.stage).scrollTop - before.panY) / before.zoom;
      fireEvent.click(r.view.getByRole("button", { name: label }));
      const after = contentPointOnScreen(r.stage, { x: contentX, y: contentY });
      expect(Math.abs(after.x - centre.x), label).toBeLessThanOrEqual(1);
      expect(Math.abs(after.y - centre.y), label).toBeLessThanOrEqual(1);
    }
  });

  it("keeps the centre fixed when the stage is scrolled", () => {
    const r = renderOrbit(1);
    fireEvent.click(r.view.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(r.view.getByRole("button", { name: "Zoom in" }));
    scrollEl(r.stage).scrollLeft = 120;
    scrollEl(r.stage).scrollTop = 80;
    const centre = { x: 450, y: 350 };
    const before = parseContentTransform(contentEl(r.stage));
    const cx = (centre.x + 120 - before.panX) / before.zoom;
    const cy = (centre.y + 80 - before.panY) / before.zoom;
    fireEvent.click(r.view.getByRole("button", { name: "Zoom in" }));
    const after = contentPointOnScreen(r.stage, { x: cx, y: cy });
    expect(Math.abs(after.x - centre.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y - centre.y)).toBeLessThanOrEqual(1);
  });
});

describe("a Ctrl+wheel trackpad event scales by its distance (m3)", () => {
  it("a small delta zooms by a fraction of one step", () => {
    const r = renderOrbit(1);
    ctrlWheel(r.stage, { clientX: 400, clientY: 300, deltaY: -10 });
    const z = parseContentTransform(contentEl(r.stage)).zoom;
    expect(z).toBeGreaterThan(1);
    expect(z).toBeLessThan(1.02);
    expect(z).toBeCloseTo(Math.pow(1.1, 0.1), 2);
  });
});
