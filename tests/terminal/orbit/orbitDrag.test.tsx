import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import type { OrbitCardData, OrbitDrag, OrbitEngine, OrbitPrefs } from "../../../src/features/terminal/orbit/orbitTypes";

const PREFS: OrbitPrefs = { running: false, speed: 1 };

function makeCards(): OrbitCardData[] {
  return [
    { id: "c0", name: "alpha", status: "idle", task: "t0", context: "", lineCount: 1, choices: [], satellite: false, minimized: false, childCount: 0, groupId: "g0" },
    { id: "c1", name: "beta", status: "idle", task: "t1", context: "", lineCount: 1, choices: [], satellite: false, minimized: false, childCount: 0, groupId: "g1" },
  ];
}

function makeTrackedEngine() {
  const real = createOrbitEngine();
  real.setStage({ width: 960, height: 790 });
  const dragCalls: OrbitDrag[] = [];
  const engine: OrbitEngine = {
    setNodes: (nodes) => real.setNodes(nodes),
    setStage: (size) => real.setStage(size),
    setDrag: (drag) => { dragCalls.push(drag); real.setDrag(drag); },
    step: (dt, opts) => real.step(dt, opts),
    settling: () => real.settling(),
  };
  return { engine, dragCalls, dropCount: () => dragCalls.filter((d) => d === null).length };
}

function pointerEvt(type: string, init: PointerEventInit): Event {
  if (typeof PointerEvent !== "undefined") return new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: init.button ?? 0, buttons: init.buttons ?? 0, clientX: init.clientX ?? 0, clientY: init.clientY ?? 0 });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", { value: init.pointerType ?? "mouse" });
  return ev;
}

function renderStage(cards = makeCards()) {
  const tracked = makeTrackedEngine();
  const onOpen = vi.fn();
  const onChoice = vi.fn();
  const onCardMenu = vi.fn();
  const onMinimize = vi.fn();
  const view = render(
    <div>
      <aside data-testid="sidebar">sidebar</aside>
      <OrbitStage
        cards={cards}
        engine={tracked.engine}
        prefs={PREFS}
        openId={null}
        onOpen={onOpen}
        onChoice={onChoice}
        onCardMenu={onCardMenu}
        onMinimize={onMinimize}
      />
    </div>,
  );
  const stage = view.container.querySelector(".orbit-stage") as HTMLElement;
  Object.defineProperty(stage, "clientWidth", { value: 960, configurable: true });
  Object.defineProperty(stage, "clientHeight", { value: 790, configurable: true });
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 960, bottom: 790, width: 960, height: 790, x: 0, y: 0, toJSON: () => ({}) });
  const card = (id: string) => view.container.querySelector(`[data-orbit-card-id="${id}"]`) as HTMLElement;
  const sidebar = view.getByTestId("sidebar");
  return { view, tracked, onOpen, onChoice, onCardMenu, onMinimize, card, sidebar };
}

function dispatchPointer(target: EventTarget, type: string, init: PointerEventInit): void {
  fireEvent(target, pointerEvt(type, init));
}

function startDrag(el: HTMLElement, pointerId = 1) {
  dispatchPointer(el, "pointerdown", { pointerId, button: 0, buttons: 1, clientX: 200, clientY: 200 });
  dispatchPointer(el, "pointermove", { pointerId, button: 0, buttons: 1, clientX: 260, clientY: 240 });
}

describe("orbit drag release safety", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ends drag when released outside the window", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: -40, clientY: -20 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ends drag when released over the sidebar", () => {
    const { card, sidebar, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(sidebar, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 30, clientY: 200 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ends drag when released over another card", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    const c1 = card("c1");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(c1, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 400, clientY: 300 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ends drag on window blur and never opens the terminal", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    fireEvent(window, new Event("blur"));
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    fireEvent.click(c0, { detail: 1 });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("completes drag and drop cleanly when setPointerCapture throws", () => {
    const { card, sidebar, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    c0.setPointerCapture = () => { throw new DOMException("capture failed", "NotFoundError"); };
    dispatchPointer(c0, "pointerdown", { pointerId: 3, button: 0, buttons: 1, clientX: 200, clientY: 200 });
    dispatchPointer(sidebar, "pointermove", { pointerId: 3, button: 0, buttons: 1, clientX: 280, clientY: 250 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(sidebar, "pointerup", { pointerId: 3, button: 0, buttons: 0, clientX: 280, clientY: 250 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("drops once on lostpointercapture followed by pointerup", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 5);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(c0, "lostpointercapture", { pointerId: 5 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    dispatchPointer(window, "pointerup", { pointerId: 5, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ends drag at once on pointermove without buttons pressed", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 7);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    const countBefore = tracked.dragCalls.length;
    dispatchPointer(c0, "pointermove", { pointerId: 7, button: 0, buttons: 0, clientX: 310, clientY: 290 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(tracked.dragCalls[tracked.dragCalls.length - 1]).toBeNull();
    expect(tracked.dragCalls.length).toBe(countBefore + 1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores another pointer's pointerup", () => {
    const { card, tracked } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    expect(tracked.dropCount()).toBe(0);
    dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
  });

  it("ends drag cleanly when the dragged card is closed", () => {
    const cards = makeCards();
    const { view, card, tracked, onOpen, onChoice, onCardMenu, onMinimize } = renderStage(cards);
    const c0 = card("c0");
    startDrag(c0, 9);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    view.rerender(
      <div>
        <aside data-testid="sidebar">sidebar</aside>
        <OrbitStage
          cards={[cards[1]!]}
          engine={tracked.engine}
          prefs={PREFS}
          openId={null}
          onOpen={onOpen}
          onChoice={onChoice}
          onCardMenu={onCardMenu}
          onMinimize={onMinimize}
        />
      </div>,
    );
    expect(tracked.dropCount()).toBe(1);
    dispatchPointer(window, "pointerup", { pointerId: 9, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(tracked.dropCount()).toBe(1);
  });

  it("opens the terminal on a plain click without movement", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    dispatchPointer(c0, "pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 200, clientY: 200 });
    dispatchPointer(c0, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 200, clientY: 200 });
    fireEvent.click(c0);
    expect(tracked.dragCalls.length).toBe(0);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("c0");
  });

  it("ends drag on document hidden and stage unmount, removing window listeners", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const { view, card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    const addedBefore = addSpy.mock.calls.filter(([t]) => t === "pointerup").length;
    startDrag(c0, 11);
    expect(addSpy.mock.calls.filter(([t]) => t === "pointerup").length).toBe(addedBefore + 1);
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(removeSpy.mock.calls.filter(([t]) => t === "pointerup").length).toBeGreaterThanOrEqual(1);
    expect(onOpen).not.toHaveBeenCalled();

    startDrag(c0, 12);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    view.unmount();
    expect(tracked.dropCount()).toBe(2);
  });

  it("opens on keyboard Enter right after drag released over sidebar", () => {
    const { card, sidebar, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    startDrag(c0, 1);
    dispatchPointer(sidebar, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 30, clientY: 200 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    const openBtn = c0.querySelector(".orbit-card-open") as HTMLButtonElement;
    openBtn.focus();
    fireEvent.keyDown(openBtn, { key: "Enter" });
    fireEvent.click(openBtn, { detail: 0 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("c0");
  });

  it("swallows late pointer click after blur-ended drag while allowing keyboard Enter", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    const openBtn = c0.querySelector(".orbit-card-open") as HTMLButtonElement;

    // Blur ends drag -> keyboard Enter opens immediately, late pointer click after release is still swallowed.
    startDrag(c0, 1);
    fireEvent(window, new Event("blur"));
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    openBtn.focus();
    fireEvent.keyDown(openBtn, { key: "Enter" });
    fireEvent.click(openBtn, { detail: 0 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    dispatchPointer(c0, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    fireEvent.click(c0, { detail: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);

    // Blur ends drag -> late pointer click after release does not open, then Enter opens.
    startDrag(c0, 2);
    fireEvent(window, new Event("blur"));
    dispatchPointer(c0, "pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    fireEvent.click(c0, { detail: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(openBtn, { key: "Enter" });
    fireEvent.click(openBtn, { detail: 0 });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("keeps an active drag going across stage re-renders with new cards, prefs, and onOpen props", () => {
    const cards = makeCards();
    const { view, card, tracked, onChoice, onCardMenu, onMinimize } = renderStage(cards);
    const c0 = card("c0");
    startDrag(c0, 4);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    expect(tracked.dropCount()).toBe(0);

    const nextCards = cards.map((c) => ({ ...c, task: `${c.task}-updated` }));
    const nextPrefs: OrbitPrefs = { running: true, speed: 2 };
    const nextOnOpen = vi.fn();
    view.rerender(
      <div>
        <aside data-testid="sidebar">sidebar</aside>
        <OrbitStage
          cards={nextCards}
          engine={tracked.engine}
          prefs={nextPrefs}
          openId={null}
          onOpen={nextOnOpen}
          onChoice={onChoice}
          onCardMenu={onCardMenu}
          onMinimize={onMinimize}
        />
      </div>,
    );
    expect(c0.classList.contains("is-dragging")).toBe(true);
    expect(tracked.dropCount()).toBe(0);
    dispatchPointer(window, "pointermove", { pointerId: 4, button: 0, buttons: 1, clientX: 320, clientY: 280 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointerup", { pointerId: 4, button: 0, buttons: 0, clientX: 320, clientY: 280 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(nextOnOpen).not.toHaveBeenCalled();
  });

  it("keeps a touch drag going when pointermove reports buttons 0 and ends on pointerup", () => {
    const { card, tracked, onOpen } = renderStage();
    const c0 = card("c0");
    dispatchPointer(c0, "pointerdown", { pointerId: 21, pointerType: "touch", button: 0, buttons: 1, clientX: 200, clientY: 200 });
    dispatchPointer(c0, "pointermove", { pointerId: 21, pointerType: "touch", button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointermove", { pointerId: 21, pointerType: "touch", button: 0, buttons: 0, clientX: 300, clientY: 280 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    expect(tracked.dropCount()).toBe(0);
    dispatchPointer(window, "pointerup", { pointerId: 21, pointerType: "touch", button: 0, buttons: 0, clientX: 300, clientY: 280 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores a second pointerdown while a drag is active and restarts on same-pointer pointerdown", () => {
    const { card, tracked } = renderStage();
    const c0 = card("c0");
    const c1 = card("c1");
    startDrag(c0, 1);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    // Second pointer presses on c1 while c0 is actively dragging -> ignored, one drop only.
    dispatchPointer(c1, "pointerdown", { pointerId: 2, button: 0, buttons: 1, clientX: 400, clientY: 300 });
    dispatchPointer(c1, "pointermove", { pointerId: 2, button: 0, buttons: 1, clientX: 460, clientY: 340 });
    dispatchPointer(c1, "pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: 460, clientY: 340 });
    expect(c0.classList.contains("is-dragging")).toBe(true);
    expect(c1.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(0);
    dispatchPointer(window, "pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);

    // Same pointer presses again after missed release -> ends old drag (drop 2) and starts new one.
    startDrag(c0, 5);
    expect(c0.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(c1, "pointerdown", { pointerId: 5, button: 0, buttons: 1, clientX: 400, clientY: 300 });
    expect(c0.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(2);
    dispatchPointer(c1, "pointermove", { pointerId: 5, button: 0, buttons: 1, clientX: 460, clientY: 340 });
    expect(c1.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(window, "pointerup", { pointerId: 5, button: 0, buttons: 0, clientX: 460, clientY: 340 });
    expect(c1.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(3);
  });

  it("suppresses post-drag click safely when card id contains quotes or brackets", () => {
    const weirdId = 'card-"quoted"[0]';
    const cards: OrbitCardData[] = [
      { id: weirdId, name: "alpha", status: "idle", task: "t0", context: "", lineCount: 1, choices: [], satellite: false, minimized: false, childCount: 0, groupId: "g0" },
      { id: "c1", name: "beta", status: "idle", task: "t1", context: "", lineCount: 1, choices: [], satellite: false, minimized: false, childCount: 0, groupId: "g1" },
    ];
    const { view, tracked, onOpen } = renderStage(cards);
    const el = Array.from(view.container.querySelectorAll<HTMLElement>("[data-orbit-card-id]")).find((n) => n.dataset.orbitCardId === weirdId)!;
    startDrag(el, 8);
    expect(el.classList.contains("is-dragging")).toBe(true);
    dispatchPointer(el, "pointerup", { pointerId: 8, button: 0, buttons: 0, clientX: 260, clientY: 240 });
    expect(el.classList.contains("is-dragging")).toBe(false);
    expect(tracked.dropCount()).toBe(1);
    expect(() => fireEvent.click(el, { detail: 1 })).not.toThrow();
    expect(onOpen).not.toHaveBeenCalled();
  });
});
