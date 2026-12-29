import { useState, type ReactNode } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import type {
  OrbitCardData,
  OrbitDrag,
  OrbitEngine,
  OrbitFrame,
  OrbitNode,
  OrbitPoint,
  OrbitPrefs,
  OrbitSize,
} from "../../../src/features/terminal/orbit/orbitTypes";

export function makeCard(overrides: Partial<OrbitCardData> & { id: string }): OrbitCardData {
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

export type EngineOptions = {
  content?: OrbitSize;
  points?: Record<string, OrbitPoint>;
  hubs?: Record<string, OrbitPoint>;
  scale?: number;
  settlingFrames?: number;
  onSetDrag?: (drag: OrbitDrag) => void;
  onStep?: () => void;
  onSetNodes?: (nodes: readonly OrbitNode[]) => void;
};

export function makeEngine(options: EngineOptions = {}) {
  const content = options.content ?? { width: 900, height: 700 };
  const points = options.points ?? {};
  const hubs = options.hubs ?? {};
  let settling = options.settlingFrames ?? 0;
  let nodes: readonly OrbitNode[] = [];
  let drag: OrbitDrag = null;
  let steps = 0;
  const engine: OrbitEngine = {
    setNodes(next) {
      nodes = next;
      options.onSetNodes?.(next);
    },
    setStage() {},
    setDrag(next) {
      drag = next;
      options.onSetDrag?.(next);
    },
    step(_dt, _opts) {
      steps += 1;
      options.onStep?.();
      if (settling > 0) settling -= 1;
      const frame: OrbitFrame = {
        points,
        hubs,
        scale: options.scale ?? 1,
        core: { x: content.width / 2, y: content.height / 2 },
        rings: [],
        compact: false,
        content,
      };
      return frame;
    },
    settling() {
      return settling > 0;
    },
  };
  return {
    engine,
    get steps() { return steps; },
    get nodes() { return nodes; },
    get drag() { return drag; },
  };
}

export function setStageSize(stage: HTMLElement, size: OrbitSize) {
  Object.defineProperty(stage, "clientWidth", { value: size.width, configurable: true });
  Object.defineProperty(stage, "clientHeight", { value: size.height, configurable: true });
  stage.getBoundingClientRect = () => ({
    left: 0, top: 0, right: size.width, bottom: size.height, width: size.width, height: size.height, x: 0, y: 0, toJSON: () => ({}),
  }) as DOMRect;
}

export type StageOptions = {
  initialZoom?: number;
  cards?: readonly OrbitCardData[];
  engine?: OrbitEngine;
  prefs?: Partial<OrbitPrefs>;
  openId?: string | null;
  groupNames?: Readonly<Record<string, string>>;
  ungroupedGroupId?: string;
  stageSize?: OrbitSize;
  controls?: ReactNode;
  onOpen?: ReturnType<typeof vi.fn>;
  onChoice?: ReturnType<typeof vi.fn>;
  onCardMenu?: ReturnType<typeof vi.fn>;
  onMinimize?: ReturnType<typeof vi.fn>;
  onRenameGroup?: ReturnType<typeof vi.fn>;
  onZoomChange?: (zoom: number) => void;
};

export function renderZoomStage(options: StageOptions = {}) {
  const stageSize = options.stageSize ?? { width: 900, height: 700 };
  const cards = options.cards ?? [makeCard({ id: "c0" }), makeCard({ id: "c1" })];
  const engine = options.engine ?? makeEngine({ content: stageSize, points: { c0: { x: 300, y: 300 }, c1: { x: 600, y: 400 } } }).engine;
  const prefs: OrbitPrefs = { minimizedIds: [], running: false, speed: 1, ...options.prefs };
  const onOpen = options.onOpen ?? vi.fn();
  const onChoice = options.onChoice ?? vi.fn();
  const onCardMenu = options.onCardMenu ?? vi.fn();
  const onMinimize = options.onMinimize ?? vi.fn();
  const onZoomChange = options.onZoomChange ?? vi.fn();
  let currentZoom = options.initialZoom ?? prefs.zoom ?? 1;
  type HarnessProps = {
    cards: readonly OrbitCardData[];
    engine: OrbitEngine;
    stageSize: OrbitSize;
    openId: string | null;
    prefs: OrbitPrefs;
    controls: ReactNode;
  };
  function Harness(props: HarnessProps) {
    const [zoom, setZoom] = useState(currentZoom);
    const change = (next: number) => {
      currentZoom = next;
      onZoomChange(next);
      setZoom(next);
    };
    return <OrbitStage
      cards={props.cards}
      groupNames={options.groupNames}
      ungroupedGroupId={options.ungroupedGroupId}
      engine={props.engine}
      prefs={props.prefs}
      openId={props.openId}
      onOpen={onOpen}
      onChoice={onChoice}
      onCardMenu={onCardMenu}
      onMinimize={onMinimize}
      onRenameGroup={options.onRenameGroup}
      zoom={zoom}
      onZoomChange={change}
      controls={props.controls}
    />;
  }
  const initialProps: HarnessProps = {
    cards, engine, stageSize, openId: options.openId ?? null, prefs, controls: options.controls ?? null,
  };
  const view = render(<Harness {...initialProps} />);
  const stage = view.container.querySelector<HTMLElement>(".orbit-stage")!;
  setStageSize(stage, stageSize);
  return {
    view,
    stage,
    onOpen,
    onChoice,
    onCardMenu,
    onMinimize,
    onZoomChange,
    getZoom: () => currentZoom,
    rerender(next: Partial<HarnessProps> = {}) {
      const merged = { ...initialProps, ...next };
      if (next.stageSize) setStageSize(stage, next.stageSize);
      view.rerender(<Harness {...merged} />);
    },
  };
}

export function contentEl(stage: HTMLElement): HTMLElement {
  return stage.querySelector(".orbit-stage-content") as HTMLElement;
}

export function scrollEl(stage: HTMLElement): HTMLElement {
  return stage.querySelector(".orbit-stage-scroll") as HTMLElement;
}

export function parseContentTransform(el: HTMLElement): { panX: number; panY: number; zoom: number } {
  const match = el.style.transform.match(/translate\(([-\d.]+)px(?:,\s*([-\d.]+)px)?\)\s*scale\(([-\d.]+)\)/);
  if (!match) throw new Error(`unexpected transform: ${el.style.transform}`);
  return { panX: Number(match[1]), panY: Number(match[2] ?? 0), zoom: Number(match[3]) };
}

export function contentPointOnScreen(stage: HTMLElement, point: OrbitPoint): OrbitPoint {
  const transform = parseContentTransform(contentEl(stage));
  const scroll = scrollEl(stage);
  return {
    x: transform.panX + point.x * transform.zoom - scroll.scrollLeft,
    y: transform.panY + point.y * transform.zoom - scroll.scrollTop,
  };
}

export function pointerEvt(type: string, init: PointerEventInit): Event {
  if (typeof PointerEvent !== "undefined") return new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: init.button ?? 0, buttons: init.buttons ?? 0, clientX: init.clientX ?? 0, clientY: init.clientY ?? 0 });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", { value: init.pointerType ?? "mouse" });
  return ev;
}

export function dispatchPointer(target: EventTarget, type: string, init: PointerEventInit): void {
  fireEvent(target, pointerEvt(type, init));
}

export function ctrlWheel(target: EventTarget, init: { clientX?: number; clientY?: number; deltaY?: number } = {}): boolean {
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    deltaY: init.deltaY ?? -100,
  });
  fireEvent(target, event);
  return event.defaultPrevented;
}

export function wheelEvent(target: EventTarget, init: { clientX?: number; clientY?: number; deltaX?: number; deltaY?: number; shiftKey?: boolean } = {}): boolean {
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    deltaX: init.deltaX ?? 0,
    deltaY: init.deltaY ?? 0,
    shiftKey: init.shiftKey ?? false,
  });
  fireEvent(target, event);
  return event.defaultPrevented;
}

export function makeRafController() {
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
    get pending() { return callbacks.size; },
    runFrame(ms = 16.67) {
      now += ms;
      const batch = [...callbacks.entries()];
      callbacks.clear();
      act(() => {
        for (const [, cb] of batch) cb(now);
      });
    },
    restore() {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      vi.restoreAllMocks();
      if (origNow) void origNow;
    },
  };
}
