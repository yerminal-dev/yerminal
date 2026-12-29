import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitView } from "../../../src/features/terminal/orbit/OrbitView";
import { defaultOrbitPrefs, orbitPrefsStorageKey, readOrbitPrefs, writeOrbitPrefs } from "../../../src/features/terminal/orbit/orbitPrefs";
import type { OrbitPrefs } from "../../../src/features/terminal/orbit/orbitTypes";
import {
  contentEl, contentPointOnScreen, ctrlWheel, dispatchPointer, makeCard, makeEngine, makeRafController,
  parseContentTransform, renderZoomStage, scrollEl, setStageSize, wheelEvent,
} from "./orbitZoomHarness";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderView(initialPrefs: Partial<OrbitPrefs> = {}) {
  const cards = [makeCard({ id: "c0" }), makeCard({ id: "c1" })];
  const points = { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } };
  const engine = makeEngine({ content: { width: 900, height: 700 }, points }).engine;
  let prefs: OrbitPrefs = { ...defaultOrbitPrefs(), running: false, ...initialPrefs };
  function Host() {
    const [current, setCurrent] = useState(prefs);
    return <OrbitView
      cards={cards}
      engine={engine}
      prefs={current}
      openId={null}
      onOpen={vi.fn()}
      onCloseDialog={vi.fn()}
      onPrefsChange={(next) => { prefs = next; setCurrent(next); }}
      onToggleIdle={vi.fn()}
      onChoice={vi.fn()}
      onCardMenu={vi.fn()}
      terminalSlot={null}
    />;
  }
  const view = render(<Host />);
  const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
  setStageSize(stage, { width: 900, height: 700 });
  return { view, stage, getPrefs: () => prefs };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    length: data.size,
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
  } as Storage;
}

describe("orbit Ctrl+wheel zoom camera", () => {
  it("zooms around the pointer within 1px, steps by 1.1 and clamps to 0.5-2.5", () => {
    const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 220 }, c1: { x: 600, y: 400 } } });
    const r = renderZoomStage({ engine: engine.engine });
    const pointer = { x: 350, y: 280 };
    const baseUnderPointer = { x: 350, y: 280 };
    const before = contentPointOnScreen(r.stage, baseUnderPointer);
    expect(before.x).toBeCloseTo(pointer.x, 5);
    expect(before.y).toBeCloseTo(pointer.y, 5);
    const prevented = ctrlWheel(r.stage, { clientX: pointer.x, clientY: pointer.y, deltaY: -100 });
    expect(prevented).toBe(true);
    expect(r.getZoom()).toBeCloseTo(1.1, 3);
    let after = contentPointOnScreen(r.stage, baseUnderPointer);
    expect(Math.hypot(after.x - pointer.x, after.y - pointer.y)).toBeLessThanOrEqual(1);
    ctrlWheel(r.stage, { clientX: pointer.x, clientY: pointer.y, deltaY: -100 });
    expect(r.getZoom()).toBeCloseTo(1.21, 3);
    after = contentPointOnScreen(r.stage, baseUnderPointer);
    expect(Math.hypot(after.x - pointer.x, after.y - pointer.y)).toBeLessThanOrEqual(1);
    for (let index = 0; index < 20; index += 1) ctrlWheel(r.stage, { clientX: pointer.x, clientY: pointer.y, deltaY: -100 });
    expect(r.getZoom()).toBe(2.5);
    after = contentPointOnScreen(r.stage, baseUnderPointer);
    expect(Math.hypot(after.x - pointer.x, after.y - pointer.y)).toBeLessThanOrEqual(1);
    for (let index = 0; index < 30; index += 1) ctrlWheel(r.stage, { clientX: pointer.x, clientY: pointer.y, deltaY: 100 });
    expect(r.getZoom()).toBe(0.5);
    after = contentPointOnScreen(r.stage, baseUnderPointer);
    expect(Math.hypot(after.x - pointer.x, after.y - pointer.y)).toBeLessThanOrEqual(1);
  });

  it("shows the percent in OrbitControls, adds accessible -/+ buttons and resets to 100%", () => {
    const r = renderView();
    const percent = screen.getByRole("button", { name: /Reset zoom to 100%/ });
    const zoomIn = screen.getByRole("button", { name: "Zoom in" });
    const zoomOut = screen.getByRole("button", { name: "Zoom out" });
    expect(percent).toHaveTextContent("100%");
    for (const button of [zoomOut, percent, zoomIn]) {
      expect(button.tagName).toBe("BUTTON");
      expect(button.tabIndex).toBe(0);
    }
    zoomIn.focus();
    expect(document.activeElement).toBe(zoomIn);
    fireEvent.click(zoomIn);
    expect(r.getPrefs().zoom).toBeCloseTo(1.1, 3);
    expect(percent).toHaveTextContent("110%");
    fireEvent.click(zoomIn);
    expect(percent).toHaveTextContent("121%");
    fireEvent.click(zoomOut);
    expect(percent).toHaveTextContent("110%");
    fireEvent.click(percent);
    expect(r.getPrefs().zoom).toBe(1);
    expect(percent).toHaveTextContent("100%");
    const resetTransform = parseContentTransform(contentEl(r.stage));
    expect(resetTransform.zoom).toBe(1);
    expect(resetTransform.panX).toBeCloseTo(0, 3);
    expect(resetTransform.panY).toBeCloseTo(0, 3);
    expect(scrollEl(r.stage).scrollLeft).toBe(0);
    expect(scrollEl(r.stage).scrollTop).toBe(0);
  });

  it("stores the factor with orbit preferences and reads it back after a restart", () => {
    const storage = memoryStorage();
    writeOrbitPrefs("w1", { minimizedIds: ["a"], running: false, speed: 2, zoom: 1.5 }, storage);
    expect(JSON.parse(storage.getItem(orbitPrefsStorageKey("w1")) ?? "{}")).toEqual({
      minimizedIds: ["a"], running: false, speed: 2, zoom: 1.5,
    });
    const loaded = readOrbitPrefs("w1", storage);
    expect(loaded.zoom).toBe(1.5);
    writeOrbitPrefs("w1", loaded, storage);
    expect(readOrbitPrefs("w1", storage)).toEqual(loaded);
    writeOrbitPrefs("w2", { minimizedIds: [], running: true, speed: 1, zoom: 9 }, storage);
    expect(readOrbitPrefs("w2", storage).zoom).toBeUndefined();
    renderView(loaded);
    expect(screen.getByRole("button", { name: /Reset zoom to 100%/ })).toHaveTextContent("150%");
  });

  it("never zooms over the dock, the dialog or its backdrop, and still blocks page zoom there", () => {
    const cards = [makeCard({ id: "c0" }), makeCard({ id: "c1" })];
    const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } } }).engine;
    let zoom = 1;
    function Host() {
      const [prefs, setPrefs] = useState<OrbitPrefs>({ minimizedIds: [], running: false, speed: 1 });
      return <OrbitView
        cards={cards}
        engine={engine}
        prefs={prefs}
        openId="c0"
        onOpen={vi.fn()}
        onCloseDialog={vi.fn()}
        onPrefsChange={(next) => { zoom = next.zoom ?? 1; setPrefs(next); }}
        onToggleIdle={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        terminalSlot={<textarea aria-label="terminal input" />}
      />;
    }
    const view = render(<Host />);
    const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
    setStageSize(stage, { width: 900, height: 700 });
    const dock = view.container.querySelector<HTMLElement>(".orbit-dock")!;
    const dialog = document.querySelector<HTMLElement>(".orbit-dialog-backdrop")!;
    expect(dialog).not.toBeNull();
    expect(ctrlWheel(dock, { clientX: 100, clientY: 20, deltaY: -100 })).toBe(true);
    expect(ctrlWheel(dialog, { clientX: 300, clientY: 300, deltaY: -100 })).toBe(true);
    expect(zoom).toBe(1);
  });

  it("an open dialog blocks Ctrl+wheel only where it is drawn over the pointer", () => {
    const cards = [makeCard({ id: "c0" }), makeCard({ id: "c1" })];
    const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } } }).engine;
    let zoom = 1;
    function Host() {
      const [prefs, setPrefs] = useState<OrbitPrefs>({ minimizedIds: [], running: false, speed: 1 });
      return <OrbitView
        cards={cards}
        engine={engine}
        prefs={prefs}
        openId="c0"
        onOpen={vi.fn()}
        onCloseDialog={vi.fn()}
        onPrefsChange={(next) => { zoom = next.zoom ?? 1; setPrefs(next); }}
        onToggleIdle={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        terminalSlot={<textarea aria-label="terminal input" />}
      />;
    }
    const view = render(<Host />);
    const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
    setStageSize(stage, { width: 900, height: 700 });
    const backdrop = document.querySelector<HTMLElement>(".orbit-dialog-backdrop")!;
    // The backdrop covers the top-left 200x200 only: a wheel at (700,600) is outside it and zooms.
    backdrop.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    expect(ctrlWheel(stage, { clientX: 100, clientY: 100, deltaY: -100 })).toBe(true);
    expect(zoom).toBe(1);
    expect(ctrlWheel(stage, { clientX: 700, clientY: 600, deltaY: -100 })).toBe(true);
    expect(zoom).toBeCloseTo(1.1, 3);
  });

  it("pans with empty-stage drag, wheel and Shift+wheel, scrolled to the bounds and clamped on resize", () => {
    const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 } } });
    const r = renderZoomStage({ engine: engine.engine, initialZoom: 2.5 });
    const content = contentEl(r.stage);
    const scroll = scrollEl(r.stage);
    expect(scroll.scrollLeft).toBe(0);
    expect(wheelEvent(content, { deltaY: 100 })).toBe(true);
    expect(scroll.scrollTop).toBe(100);
    expect(wheelEvent(content, { deltaY: 120, shiftKey: true })).toBe(true);
    expect(scroll.scrollLeft).toBe(120);
    expect(scroll.scrollTop).toBe(100);
    dispatchPointer(content, "pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: 400 });
    expect(r.stage.dataset.panning).toBe("true");
    dispatchPointer(window, "pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 300, clientY: 350 });
    expect(scroll.scrollLeft).toBe(220);
    expect(scroll.scrollTop).toBe(150);
    dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 300, clientY: 350 });
    expect(r.stage.dataset.panning).toBeUndefined();
    dispatchPointer(content, "pointerdown", { pointerId: 2, button: 0, buttons: 1, clientX: 400, clientY: 400 });
    dispatchPointer(window, "pointermove", { pointerId: 2, button: 0, buttons: 1, clientX: -5000, clientY: -5000 });
    dispatchPointer(window, "pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: -5000, clientY: -5000 });
    expect(scroll.scrollLeft).toBe(1350);
    expect(scroll.scrollTop).toBe(1050);
    setStageSize(r.stage, { width: 2000, height: 1600 });
    fireEvent(window, new Event("resize"));
    expect(scroll.scrollLeft).toBeLessThanOrEqual(250);
    expect(scroll.scrollTop).toBeLessThanOrEqual(150);
    const origin = contentPointOnScreen(r.stage, { x: 0, y: 0 });
    const corner = contentPointOnScreen(r.stage, { x: 900, y: 700 });
    expect(corner.x).toBeGreaterThan(0);
    expect(corner.y).toBeGreaterThan(0);
    expect(origin.x).toBeLessThan(2000);
    expect(origin.y).toBeLessThan(1600);
  });

  it("respects reduced motion and adds no animation frames while paused", () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as typeof window.matchMedia;
    const raf = makeRafController();
    try {
      const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 } } });
      const r = renderZoomStage({ engine: engine.engine, prefs: { running: false } });
      expect(raf.pending).toBe(0);
      ctrlWheel(r.stage, { clientX: 400, clientY: 300, deltaY: -100 });
      expect(r.getZoom()).toBeCloseTo(1.1, 3);
      expect(raf.pending).toBe(0);
    } finally {
      raf.restore();
      window.matchMedia = origMatchMedia;
    }
  });
});
