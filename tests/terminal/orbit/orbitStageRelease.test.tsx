import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import type { OrbitCardData, OrbitDrag, OrbitEngine, OrbitNode, OrbitPoint, OrbitSpeed } from "../../../src/features/terminal/orbit/orbitTypes";

function makeCard(overrides: Partial<OrbitCardData> & { id: string }): OrbitCardData {
  return {
    name: overrides.id,
    role: "Shell",
    status: "running",
    time: "1m",
    task: "working",
    lineCount: 10,
    choices: [],
    satellite: false,
    childCount: 0,
    minimized: false,
    ...overrides,
  };
}

function makeGroupedCards(): OrbitCardData[] {
  const cards: OrbitCardData[] = [];
  for (let g = 1; g <= 4; g += 1) {
    for (let i = 1; i <= 3; i += 1) {
      cards.push(makeCard({ id: `g${g}-${i}`, groupId: `g${g}` }));
    }
  }
  return cards;
}

type FrameController = {
  now: number;
  pending: number;
  runFrame(ms?: number): void;
  runUntilSettled(engine: OrbitEngine, maxFrames?: number): number;
  restore(): void;
};

function installRafController(): FrameController {
  let nextId = 1;
  let now = 1000;
  const callbacks = new Map<number, FrameRequestCallback>();
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origNow = performance.now.bind(performance);
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    get now() { return now; },
    get pending() { return callbacks.size; },
    runFrame(ms = 16.67) {
      now += ms;
      const batch = [...callbacks.entries()];
      callbacks.clear();
      act(() => {
        for (const [, cb] of batch) cb(now);
      });
    },
    runUntilSettled(engine: OrbitEngine, maxFrames = 240) {
      let frames = 0;
      while (callbacks.size > 0 && frames < maxFrames && engine.settling()) {
        this.runFrame(16.67);
        frames += 1;
      }
      return frames;
    },
    restore() {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      vi.restoreAllMocks();
      if (origNow) void origNow;
    },
  };
}

function mockMatchMedia(reduced: boolean) {
  const orig = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;
  return () => { window.matchMedia = orig; };
}

function dragAndRelease(cardEl: HTMLElement, from: OrbitPoint, to: OrbitPoint) {
  fireEvent.pointerDown(cardEl, { button: 0, pointerId: 1, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(cardEl, { pointerId: 1, clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(cardEl, { pointerId: 1, clientX: to.x, clientY: to.y });
}

function parseTranslate(el: HTMLElement): OrbitPoint {
  const match = el.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
  if (!match) return { x: NaN, y: NaN };
  return { x: Number(match[1]), y: Number(match[2]) };
}

function createTrackingEngine(initialSettling = false) {
  let nodes: readonly OrbitNode[] = [];
  let drag: OrbitDrag = null;
  let remaining = initialSettling ? 12 : 0;
  let pos: OrbitPoint = { x: 880, y: 400 };
  const home: OrbitPoint = { x: 880, y: 400 };
  const steps: { dt: number; moving: boolean; speed: OrbitSpeed }[] = [];
  const engine: OrbitEngine = {
    setNodes(next) { nodes = next; },
    setStage() {},
    setDrag(next) {
      if (drag && !next) {
        pos = { ...drag.point };
        remaining = 12;
      } else if (next) {
        pos = { ...next.point };
        remaining = 0;
      }
      drag = next;
    },
    step(dt, options) {
      steps.push({ dt, moving: options.moving, speed: options.speed });
      if (!drag && remaining > 0 && dt > 0) {
        const stepsToTake = Math.min(remaining, Math.max(1, Math.round(dt * 60)));
        pos = {
          x: pos.x + ((home.x - pos.x) * stepsToTake) / remaining,
          y: pos.y + ((home.y - pos.y) * stepsToTake) / remaining,
        };
        remaining = Math.max(0, remaining - stepsToTake);
      }
      const core: OrbitPoint = { x: 480, y: 395 };
      const groupIds = [...new Set(nodes.map((n) => n.groupId).filter((id): id is string => Boolean(id)))];
      const hubs: Record<string, OrbitPoint> = {};
      if (groupIds.length >= 2) {
        groupIds.forEach((id, index) => {
          const angle = (index / groupIds.length) * Math.PI * 2;
          hubs[id] = { x: core.x + Math.cos(angle) * 280, y: core.y + Math.sin(angle) * 210 };
        });
      }
      const points: Record<string, OrbitPoint> = {};
      nodes.forEach((node, index) => {
        if (index === 0) points[node.id] = { ...pos };
        else {
          const anchor = node.groupId && hubs[node.groupId] ? hubs[node.groupId]! : core;
          points[node.id] = { x: anchor.x + 60 + index * 8, y: anchor.y - 40 + index * 6 };
        }
      });
      return {
        points,
        hubs,
        scale: 0.8,
        core,
        rings: [{ rx: 280, ry: 210 }],
        compact: false,
        content: { width: 960, height: 790 },
      };
    },
    settling() { return remaining > 0; },
  };
  return { engine, steps, home, getPos: () => pos, getRemaining: () => remaining };
}

let raf: FrameController;
let restoreMedia: () => void;

beforeEach(() => {
  raf = installRafController();
  restoreMedia = mockMatchMedia(false);
});

afterEach(() => {
  cleanup();
  raf.restore();
  restoreMedia();
});

describe("OrbitStage drag release scheduling and edge cases", () => {
  it("keeps stepping while returning with the pointer resting on the card, then resumes hover pause", () => {
    const tracked = createTrackingEngine();
    const cards = makeGroupedCards();
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={tracked.engine}
        prefs={{ minimizedIds: [], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const stage = container.querySelector<HTMLElement>(".orbit-stage")!;
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    fireEvent.pointerEnter(card);
    expect(stage.dataset.paused).toBe("true");
    expect(raf.pending).toBe(0);

    // Drag and release while pointer remains resting on the card.
    dragAndRelease(card, { x: 880, y: 400 }, { x: 200, y: 395 });
    expect(tracked.engine.settling()).toBe(true);
    expect(raf.pending).toBeGreaterThan(0);

    // Starts moving within 100 ms while orbit stays paused.
    for (let i = 0; i < 6; i += 1) raf.runFrame(16.67);
    const after100ms = parseTranslate(card);
    expect(after100ms.x).toBeGreaterThan(200);
    expect(tracked.steps.at(-1)?.moving).toBe(false);
    expect(stage.dataset.paused).toBe("true");

    // Finishes returning and stops the frame loop (hover pause preserved for resting cards).
    raf.runUntilSettled(tracked.engine, 60);
    expect(tracked.engine.settling()).toBe(false);
    expect(parseTranslate(card).x).toBeCloseTo(tracked.home.x, 1);
    expect(raf.pending).toBe(0);
    expect(stage.dataset.paused).toBe("true");
  });

  it("keeps stepping while returning when orbit is paused or a card is focused", () => {
    const tracked = createTrackingEngine();
    const cards = makeGroupedCards();
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={tracked.engine}
        prefs={{ minimizedIds: [], running: false, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const stage = container.querySelector<HTMLElement>(".orbit-stage")!;
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    const otherBtn = container.querySelector<HTMLElement>('[data-orbit-card-id="g2-1"] button')!;
    fireEvent.focus(otherBtn);
    expect(stage.dataset.paused).toBe("true");

    dragAndRelease(card, { x: 880, y: 400 }, { x: 240, y: 380 });
    expect(raf.pending).toBeGreaterThan(0);
    raf.runUntilSettled(tracked.engine, 60);
    expect(tracked.engine.settling()).toBe(false);
    expect(tracked.steps.at(-1)?.moving).toBe(false);
    expect(parseTranslate(card).x).toBeCloseTo(tracked.home.x, 1);
    expect(raf.pending).toBe(0);
  });

  it("places a released card back at once under reduced motion", () => {
    restoreMedia();
    restoreMedia = mockMatchMedia(true);
    const tracked = createTrackingEngine();
    const cards = makeGroupedCards();
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={tracked.engine}
        prefs={{ minimizedIds: [], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    dragAndRelease(card, { x: 880, y: 400 }, { x: 200, y: 395 });
    expect(tracked.engine.settling()).toBe(false);
    expect(parseTranslate(card).x).toBeCloseTo(tracked.home.x, 1);
    expect(raf.pending).toBe(0);
  });

  it("handles a second drag during the return cleanly", () => {
    const tracked = createTrackingEngine();
    const cards = makeGroupedCards();
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={tracked.engine}
        prefs={{ minimizedIds: [], running: false, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    dragAndRelease(card, { x: 880, y: 400 }, { x: 220, y: 380 });
    for (let i = 0; i < 3; i += 1) raf.runFrame(16.67);
    expect(tracked.engine.settling()).toBe(true);
    const mid = parseTranslate(card);
    dragAndRelease(card, mid, { x: 350, y: 260 });
    expect(tracked.engine.settling()).toBe(true);
    expect(raf.pending).toBeGreaterThan(0);
    raf.runUntilSettled(tracked.engine, 60);
    expect(tracked.engine.settling()).toBe(false);
    expect(parseTranslate(card).x).toBeCloseTo(tracked.home.x, 1);
  });

  it("returns when released over a foreign hub ball and without groups", () => {
    // Foreign hub ball (real engine)
    const engine = createOrbitEngine();
    engine.setStage({ width: 960, height: 790 });
    const cards = makeGroupedCards();
    const { container, unmount } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={engine}
        prefs={{ minimizedIds: [], running: false, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    const hub3 = container.querySelector<HTMLElement>('[data-orbit-hub="g3"]')!;
    const start = parseTranslate(card);
    const hub3Pos = parseTranslate(hub3);
    dragAndRelease(card, start, hub3Pos);
    raf.runUntilSettled(engine, 180);
    expect(engine.settling()).toBe(false);
    const afterHub = parseTranslate(card);
    const hub1Pos = parseTranslate(container.querySelector<HTMLElement>('[data-orbit-hub="g1"]')!);
    expect(Math.hypot(afterHub.x - hub1Pos.x, afterHub.y - hub1Pos.y)).toBeLessThan(
      Math.hypot(afterHub.x - hub3Pos.x, afterHub.y - hub3Pos.y),
    );
    unmount();

    // Without groups (real engine)
    const singleEngine = createOrbitEngine();
    singleEngine.setStage({ width: 960, height: 790 });
    const plainCards = [makeCard({ id: "a" }), makeCard({ id: "b" }), makeCard({ id: "c" })];
    const single = render(
      <OrbitStage
        cards={plainCards}
        engine={singleEngine}
        prefs={{ minimizedIds: [], running: false, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const cardA = single.container.querySelector<HTMLElement>('[data-orbit-card-id="a"]')!;
    const cardB = single.container.querySelector<HTMLElement>('[data-orbit-card-id="b"]')!;
    dragAndRelease(cardA, parseTranslate(cardA), parseTranslate(cardB));
    raf.runUntilSettled(singleEngine, 180);
    expect(singleEngine.settling()).toBe(false);
  });

  it("starts returning within 100 ms when released over a foreign card", () => {
    const tracked = createTrackingEngine();
    const cards = makeGroupedCards();
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "T1", g2: "T2", g3: "T3", g4: "T4" }}
        engine={tracked.engine}
        prefs={{ minimizedIds: [], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const card = container.querySelector<HTMLElement>('[data-orbit-card-id="g1-1"]')!;
    const foreignCard = container.querySelector<HTMLElement>('[data-orbit-card-id="g3-2"]')!;
    const foreignPos = parseTranslate(foreignCard);
    fireEvent.pointerEnter(card);
    dragAndRelease(card, { x: 880, y: 400 }, foreignPos);
    expect(raf.pending).toBeGreaterThan(0);
    for (let i = 0; i < 6; i += 1) raf.runFrame(16.67);
    const moved = parseTranslate(card);
    expect(Math.hypot(moved.x - foreignPos.x, moved.y - foreignPos.y)).toBeGreaterThan(0);
    raf.runUntilSettled(tracked.engine, 60);
    expect(tracked.engine.settling()).toBe(false);
    expect(parseTranslate(card).x).toBeCloseTo(tracked.home.x, 1);
  });
});
