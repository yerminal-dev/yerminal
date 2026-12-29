import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitView } from "../../../src/features/terminal/orbit/OrbitView";
import type { OrbitCardData, OrbitDrag, OrbitEngine, OrbitFrame, OrbitPoint, OrbitPrefs, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";
import {
  contentEl, contentPointOnScreen, ctrlWheel, dispatchPointer, makeCard, makeEngine, makeRafController,
  parseContentTransform, renderZoomStage, scrollEl, setStageSize, wheelEvent,
} from "./orbitZoomHarness";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function cardPoint(el: HTMLElement): OrbitPoint {
  const match = el.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
  if (!match) return { x: NaN, y: NaN };
  return { x: Number(match[1]), y: Number(match[2]) };
}

function fourGroups(): OrbitCardData[] {
  const cards: OrbitCardData[] = [];
  for (let group = 1; group <= 4; group += 1) {
    for (let index = 1; index <= 3; index += 1) cards.push(makeCard({ id: `g${group}-${index}`, groupId: `g${group}` }));
  }
  return cards;
}

function renderOrbitView(width = 900, height = 700, cards: OrbitCardData[] = fourGroups(), openId: string | null = null) {
  const hubs = {
    g1: { x: 220, y: 180 }, g2: { x: 680, y: 180 }, g3: { x: 680, y: 520 }, g4: { x: 220, y: 520 },
  };
  const points: Record<string, OrbitPoint> = {};
  cards.forEach((card, index) => {
    const hub = card.groupId ? hubs[card.groupId as keyof typeof hubs] : undefined;
    points[card.id] = { x: (hub?.x ?? 450) + (index % 3) * 24, y: (hub?.y ?? 350) + ((index % 2) - 0.5) * 40 };
  });
  const engine = makeEngine({ content: { width, height }, points, hubs }).engine;
  let latestZoom = 1;
  function Host() {
    const [prefs, setPrefs] = useState<OrbitPrefs>({ minimizedIds: [], running: false, speed: 1 });
    return <OrbitView
      cards={cards}
      groupNames={{ g1: "One", g2: "Two", g3: "Three", g4: "Four" }}
      engine={engine}
      prefs={prefs}
      openId={openId}
      onOpen={vi.fn()}
      onCloseDialog={vi.fn()}
      onPrefsChange={(next) => { latestZoom = next.zoom ?? 1; setPrefs(next); }}
      onToggleIdle={vi.fn()}
      onChoice={vi.fn()}
      onCardMenu={vi.fn()}
      terminalSlot={<textarea aria-label="terminal input" />}
    />;
  }
  const view = render(<Host />);
  const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
  setStageSize(stage, { width, height });
  return { view, stage, getZoom: () => latestZoom };
}

describe("orbit zoom edge cases", () => {
  it("zooms while a card is being dragged without jumping or losing the drag", () => {
    const drags: OrbitDrag[] = [];
    const engine = makeEngine({ content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } }, onSetDrag: (drag) => drags.push(drag) });
    const r = renderZoomStage({ engine: engine.engine });
    const card = r.view.container.querySelector<HTMLElement>('[data-orbit-card-id="c0"]')!;
    dispatchPointer(card, "pointerdown", { pointerId: 3, button: 0, buttons: 1, clientX: 360, clientY: 320 });
    dispatchPointer(window, "pointermove", { pointerId: 3, button: 0, buttons: 1, clientX: 410, clientY: 350 });
    expect(card.classList.contains("is-dragging")).toBe(true);
    expect(drags.at(-1)).toEqual({ id: "c0", point: { x: 350, y: 330 } });
    ctrlWheel(r.stage, { clientX: 500, clientY: 300, deltaY: -100 });
    expect(r.getZoom()).toBeCloseTo(1.1, 3);
    expect(card.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointermove", { pointerId: 3, button: 0, buttons: 1, clientX: 465, clientY: 383 });
    const afterZoom = drags.at(-1)!;
    expect(afterZoom.id).toBe("c0");
    expect(afterZoom.point.x).toBeCloseTo(350 + 55 / 1.1, 2);
    expect(afterZoom.point.y).toBeCloseTo(330 + 33 / 1.1, 2);
    dispatchPointer(window, "pointerup", { pointerId: 3, button: 0, buttons: 0, clientX: 465, clientY: 383 });
    expect(card.classList.contains("is-dragging")).toBe(false);
    expect(drags.filter((drag) => drag === null)).toHaveLength(1);
  });

  it("zooms while the group rename field is open, keeping it readable and anchored", () => {
    const cards = [makeCard({ id: "c0", groupId: "g1" }), makeCard({ id: "c1", groupId: "g1" }), makeCard({ id: "c2", groupId: "g2" })];
    const engine = makeEngine({
      content: { width: 900, height: 700 }, points: { c0: { x: 340, y: 300 }, c1: { x: 380, y: 360 }, c2: { x: 650, y: 360 } },
      hubs: { g1: { x: 300, y: 300 }, g2: { x: 650, y: 350 } },
    });
    const r = renderZoomStage({
      cards, engine: engine.engine, groupNames: { g1: "Group One", g2: "Group Two" }, onRenameGroup: vi.fn(),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Group One" }));
    const overlay = r.view.container.querySelector<HTMLElement>(".orbit-hub-rename-overlay")!;
    const input = screen.getByRole("textbox") as HTMLInputElement;
    const beforeLeft = parseFloat(overlay.style.left);
    const beforeWidth = parseFloat(overlay.style.width);
    fireEvent.change(input, { target: { value: "Draft" } });
    expect(document.activeElement).toBe(input);
    expect(ctrlWheel(r.stage, { clientX: 500, clientY: 300, deltaY: -100 })).toBe(true);
    expect(r.getZoom()).toBeCloseTo(1.1, 3);
    expect(overlay.style.transform).not.toContain("scale(");
    expect(parseFloat(overlay.style.width)).toBe(beforeWidth);
    expect(parseFloat(overlay.style.width)).toBeGreaterThanOrEqual(160);
    expect(parseFloat(overlay.style.left)).not.toBeCloseTo(beforeLeft, 1);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Draft");
    expect(ctrlWheel(input, { clientX: 310, clientY: 300, deltaY: -100 })).toBe(true);
    expect(r.getZoom()).toBeCloseTo(1.1, 3);
  });

  it("keeps zooming and animating while the layout settles after a new group arrives", () => {
    const raf = makeRafController();
    try {
      const engine = makeEngine({
        content: { width: 900, height: 700 }, settlingFrames: 200,
        points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 300 } },
        hubs: { g1: { x: 300, y: 300 }, g2: { x: 600, y: 300 }, g3: { x: 450, y: 520 } },
      });
      const initial = [makeCard({ id: "c0", groupId: "g1" }), makeCard({ id: "c1", groupId: "g2" })];
      const r = renderZoomStage({
        cards: initial, engine: engine.engine, groupNames: { g1: "One", g2: "Two", g3: "Three" },
      });
      expect(raf.pending).toBeGreaterThan(0);
      const stepsBefore = engine.steps;
      r.rerender({ cards: [...initial, makeCard({ id: "c2", groupId: "g3" })], groupNames: { g1: "One", g2: "Two", g3: "Three" } });
      expect(ctrlWheel(r.stage, { clientX: 420, clientY: 320, deltaY: -100 })).toBe(true);
      expect(r.getZoom()).toBeCloseTo(1.1, 3);
      expect(raf.pending).toBeGreaterThan(0);
      raf.runFrame();
      expect(engine.steps).toBeGreaterThan(stepsBefore);
      expect(r.getZoom()).toBeCloseTo(1.1, 3);
      const point = contentPointOnScreen(r.stage, { x: 420, y: 320 });
      expect(Math.hypot(point.x - 420, point.y - 320)).toBeLessThanOrEqual(1);
    } finally {
      raf.restore();
    }
  });

  it("zooms and resets cleanly at a 900 px window width", () => {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 900, configurable: true });
    try {
      const r = renderOrbitView(900, 700);
      const pointer = { x: 800, y: 610 };
      const base = { x: 800, y: 610 };
      expect(ctrlWheel(r.stage, { clientX: pointer.x, clientY: pointer.y, deltaY: -100 })).toBe(true);
      expect(r.getZoom()).toBeCloseTo(1.1, 3);
      const after = contentPointOnScreen(r.stage, base);
      expect(Math.hypot(after.x - pointer.x, after.y - pointer.y)).toBeLessThanOrEqual(1);
      const percent = screen.getByRole("button", { name: /Reset zoom to 100%/ });
      expect(percent).toHaveTextContent("110%");
      expect(screen.getByRole("button", { name: "Zoom in" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Zoom out" })).toBeVisible();
      fireEvent.click(percent);
      expect(r.getZoom()).toBe(1);
      expect(percent).toHaveTextContent("100%");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: original, configurable: true });
    }
  });

  it("zooms out below the automatic size to 0.5 without touching the engine scale", () => {
    const engine = makeEngine({
      content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 } }, scale: 0.8,
    });
    const r = renderZoomStage({ engine: engine.engine, initialZoom: 1 });
    for (let index = 0; index < 12; index += 1) ctrlWheel(r.stage, { clientX: 640, clientY: 480, deltaY: 100 });
    expect(r.getZoom()).toBe(0.5);
    const transform = parseContentTransform(contentEl(r.stage));
    expect(transform.zoom).toBe(0.5);
    const card = r.view.container.querySelector<HTMLElement>('[data-orbit-card-id="c0"]')!;
    expect(card.style.transform).toContain("scale(0.8)");
    const point = contentPointOnScreen(r.stage, { x: 640, y: 480 });
    expect(point.x).toBeCloseTo(640, 0);
    expect(point.y).toBeCloseTo(480, 0);
    const corner = contentPointOnScreen(r.stage, { x: 0, y: 0 });
    expect(corner.x).toBeGreaterThanOrEqual(0);
    expect(corner.y).toBeGreaterThanOrEqual(0);
    expect(corner.x + 900 * 0.5).toBeLessThanOrEqual(900);
    expect(corner.y + 700 * 0.5).toBeLessThanOrEqual(700);
  });

  it("clicks and drags the right card at 0.5, 1 and 2.5 with camera-converted movement", () => {
    for (const zoom of [0.5, 1, 2.5]) {
      const open = vi.fn();
      const drags: OrbitDrag[] = [];
      const points = { c0: { x: 200, y: 200 }, c1: { x: 450, y: 350 }, c2: { x: 700, y: 500 } };
      const engine = makeEngine({ content: { width: 900, height: 700 }, points, onSetDrag: (drag) => drags.push(drag) });
      const cards = [makeCard({ id: "c0" }), makeCard({ id: "c1" }), makeCard({ id: "c2" })];
      const r = renderZoomStage({ cards, engine: engine.engine, initialZoom: zoom, onOpen: open });
      for (const id of ["c0", "c1", "c2"]) {
        const el = r.view.container.querySelector<HTMLElement>(`[data-orbit-card-id="${id}"]`)!;
        fireEvent.click(el);
        expect(open).toHaveBeenLastCalledWith(id);
      }
      for (const id of ["c0", "c1", "c2"]) {
        const el = r.view.container.querySelector<HTMLElement>(`[data-orbit-card-id="${id}"]`)!;
        dispatchPointer(el, "pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: 300 });
        dispatchPointer(window, "pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 440, clientY: 325 });
        const dragged = drags.filter((drag): drag is Exclude<OrbitDrag, null> => drag !== null).at(-1)!;
        expect(dragged.id).toBe(id);
        expect(dragged.point.x).toBeCloseTo(points[id as keyof typeof points].x + 40 / zoom, 2);
        expect(dragged.point.y).toBeCloseTo(points[id as keyof typeof points].y + 25 / zoom, 2);
        dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 440, clientY: 325 });
      }
      r.view.unmount();
    }
  });

  it("returns a dropped card correctly at 2.5 without drifting from the auto layout", () => {
    const raf = makeRafController();
    try {
      const content: OrbitSize = { width: 900, height: 700 };
      const home: OrbitPoint = { x: 300, y: 250 };
      let pos = { ...home };
      let drag: OrbitDrag = null;
      let remaining = 0;
      const drags: OrbitDrag[] = [];
      const engine: OrbitEngine = {
        setNodes() {},
        setStage() {},
        setDrag(next) {
          drags.push(next);
          drag = next;
          if (next) { pos = { ...next.point }; remaining = 0; }
          else { remaining = 12; }
        },
        step(_dt) {
          if (!drag && remaining > 0) {
            pos = { x: pos.x + (home.x - pos.x) / remaining, y: pos.y + (home.y - pos.y) / remaining };
            remaining -= 1;
          }
          const frame: OrbitFrame = {
            points: { c0: { ...pos } }, hubs: {}, scale: 1, core: { x: 450, y: 350 }, rings: [], compact: false, content,
          };
          return frame;
        },
        settling() { return remaining > 0; },
      };
      const r = renderZoomStage({ engine, initialZoom: 2.5, cards: [makeCard({ id: "c0" })] });
      const card = r.view.container.querySelector<HTMLElement>('[data-orbit-card-id="c0"]')!;
      dispatchPointer(card, "pointerdown", { pointerId: 9, button: 0, buttons: 1, clientX: 700, clientY: 600 });
      dispatchPointer(window, "pointermove", { pointerId: 9, button: 0, buttons: 1, clientX: 800, clientY: 550 });
      const dragging = drags.filter((item): item is Exclude<OrbitDrag, null> => item !== null).at(-1)!;
      expect(dragging.point.x).toBeCloseTo(home.x + 100 / 2.5, 3);
      expect(dragging.point.y).toBeCloseTo(home.y - 50 / 2.5, 3);
      dispatchPointer(window, "pointerup", { pointerId: 9, button: 0, buttons: 0, clientX: 800, clientY: 550 });
      expect(drags.filter((item) => item === null)).toHaveLength(1);
      expect(raf.pending).toBeGreaterThan(0);
      for (let index = 0; index < 20 && remaining > 0; index += 1) raf.runFrame();
      expect(remaining).toBe(0);
      expect(cardPoint(card).x).toBeCloseTo(home.x, 1);
      expect(cardPoint(card).y).toBeCloseTo(home.y, 1);
      expect(parseContentTransform(contentEl(r.stage)).zoom).toBe(2.5);
      expect(cardPoint(card).x * 2.5 - scrollEl(r.stage).scrollLeft).toBeCloseTo(750, 1);
    } finally {
      raf.restore();
    }
  });

  it("keeps the factor across resize, new groups and new cards", () => {
    const cards: OrbitCardData[] = [makeCard({ id: "c0", groupId: "g1" }), makeCard({ id: "c1", groupId: "g2" })];
    const groups = { g1: "One", g2: "Two", g3: "Three" };
    const engine = makeEngine({
      content: { width: 900, height: 700 }, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 350 } },
      hubs: { g1: { x: 300, y: 300 }, g2: { x: 600, y: 300 }, g3: { x: 450, y: 500 } },
    });
    const r = renderZoomStage({ cards, engine: engine.engine, groupNames: groups, initialZoom: 1.5 });
    expect(parseContentTransform(contentEl(r.stage)).zoom).toBe(1.5);
    const nextEngine = makeEngine({
      content: { width: 760, height: 640 },
      points: { c0: { x: 250, y: 250 }, c1: { x: 500, y: 300 }, c2: { x: 400, y: 450 } },
      hubs: { g1: { x: 250, y: 250 }, g2: { x: 500, y: 250 }, g3: { x: 380, y: 450 } },
    });
    r.rerender({
      cards: [...cards, makeCard({ id: "c2", groupId: "g3" })],
      engine: nextEngine.engine,
      stageSize: { width: 760, height: 640 },
    });
    expect(parseContentTransform(contentEl(r.stage)).zoom).toBe(1.5);
    expect(scrollEl(r.stage).scrollLeft).toBeLessThanOrEqual(760 * 1.5 - 760);
    expect(scrollEl(r.stage).scrollTop).toBeLessThanOrEqual(640 * 1.5 - 640);
    const corner = contentPointOnScreen(r.stage, { x: 760, y: 640 });
    expect(corner.x).toBeGreaterThan(0);
    expect(corner.y).toBeGreaterThan(0);
  });

  it("ignores Ctrl+wheel over the open terminal dialog and blocks page zoom there", () => {
    const r = renderOrbitView(900, 700, [makeCard({ id: "c0" }), makeCard({ id: "c1" })], "c0");
    const dialog = document.querySelector<HTMLElement>(".orbit-dialog")!;
    const input = dialog.querySelector<HTMLElement>(".orbit-dialog-terminal")!;
    expect(dialog).not.toBeNull();
    expect(ctrlWheel(dialog, { clientX: 450, clientY: 350, deltaY: -100 })).toBe(true);
    expect(ctrlWheel(input, { clientX: 450, clientY: 350, deltaY: -100 })).toBe(true);
    expect(r.getZoom()).toBe(1);
    expect(parseContentTransform(contentEl(r.stage)).zoom).toBe(1);
  });
});
