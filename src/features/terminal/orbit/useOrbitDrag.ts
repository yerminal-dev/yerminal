import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { OrbitCardData, OrbitEngine, OrbitFrame, OrbitPoint, OrbitPrefs, OrbitSize } from "./orbitTypes";

type DragSession = {
  id: string;
  satellite: boolean;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  startPoint: OrbitPoint;
  point: OrbitPoint;
  /** Unclamped content position; the card shows its clamped value so overshoot can be undone. */
  raw: OrbitPoint;
  /** Raw position, client position and zoom at the last zoom change (absolute offset from here). */
  rawAnchor: OrbitPoint;
  clientAnchor: OrbitPoint;
  zoomAnchor: number;
  el: HTMLElement;
  moved: boolean;
  sawButtons: boolean;
  ended: boolean;
  cleanup: () => void;
};

type Params = {
  cards: readonly OrbitCardData[];
  engineRef: MutableRefObject<OrbitEngine>;
  stageRef: RefObject<HTMLDivElement | null>;
  frameRef: MutableRefObject<OrbitFrame | null>;
  sizesRef: MutableRefObject<Map<string, OrbitSize>>;
  prefsRef: MutableRefObject<OrbitPrefs>;
  reducedRef: MutableRefObject<boolean>;
  draggingRef: MutableRefObject<string | null>;
  wakeRef: MutableRefObject<() => void>;
  writeFrame: (frame: OrbitFrame) => void;
  onOpen: (id: string) => void;
  mainSize: OrbitSize;
  satSize: OrbitSize;
  zoomRef?: MutableRefObject<number>;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function useOrbitDrag({
  cards,
  engineRef,
  stageRef,
  frameRef,
  sizesRef,
  prefsRef,
  reducedRef,
  draggingRef,
  wakeRef,
  writeFrame,
  onOpen,
  mainSize,
  satSize,
  zoomRef,
}: Params) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const clearSuppressRef = useRef<() => void>(() => {});
  const lastEventRef = useRef<Event | null>(null);

  const armClickSuppression = useCallback((isRelease: boolean) => {
    clearSuppressRef.current();
    let timer: number | null = null;
    const clear = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      if (clearSuppressRef.current === clear) clearSuppressRef.current = () => {};
    };
    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      const stage = stageRef.current;
      if (!stage || !(event.target instanceof Node) || !stage.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      clear();
    };
    const onPointerDown = () => clear();
    clearSuppressRef.current = clear;
    window.addEventListener("click", onClick, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    if (isRelease) timer = window.setTimeout(clear, 0);
  }, [stageRef]);

  const endSession = useCallback((session: DragSession, isRelease: boolean) => {
    if (session.ended) return;
    session.ended = true;
    if (dragRef.current === session) dragRef.current = null;
    session.cleanup();
    try {
      if (typeof session.el.hasPointerCapture === "function" && session.el.hasPointerCapture(session.pointerId)) {
        session.el.releasePointerCapture(session.pointerId);
      }
    } catch { /* optional */ }
    if (session.moved || !isRelease) armClickSuppression(isRelease);
    if (!session.moved) return;
    engineRef.current.setDrag(null);
    draggingRef.current = null;
    setDraggingId(null);
    if (reducedRef.current) writeFrame(engineRef.current.step(60, { moving: false, speed: prefsRef.current.speed }));
    wakeRef.current();
  }, [armClickSuppression, engineRef, draggingRef, reducedRef, prefsRef, wakeRef, writeFrame]);

  const endSessionRef = useRef(endSession);
  endSessionRef.current = endSession;

  const applyMove = useCallback((event: PointerEvent) => {
    if (lastEventRef.current === event) return;
    lastEventRef.current = event;
    const session = dragRef.current;
    if (!session || session.ended || session.pointerId !== event.pointerId) return;
    const isTouch = (event.pointerType || session.pointerType) === "touch";
    const buttons = typeof event.buttons === "number" ? event.buttons : 0;
    if (!isTouch) {
      if (buttons > 0) session.sawButtons = true;
      else if (session.sawButtons || session.moved) {
        endSession(session, false);
        return;
      }
    }
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (!session.moved && Math.hypot(dx, dy) < 6) return;
    const zoom = zoomRef && zoomRef.current > 0.01 ? zoomRef.current : 1;
    if (!session.moved) {
      session.moved = true;
      draggingRef.current = session.id;
      setDraggingId(session.id);
    }
    if (zoom !== session.zoomAnchor) {
      // Zoom changed mid-drag: re-anchor at the last processed position so the card does not jump.
      session.rawAnchor = session.raw;
      session.clientAnchor = { x: session.lastX, y: session.lastY };
      session.zoomAnchor = zoom;
    }
    session.lastX = event.clientX;
    session.lastY = event.clientY;
    session.raw = {
      x: session.rawAnchor.x + (event.clientX - session.clientAnchor.x) / zoom,
      y: session.rawAnchor.y + (event.clientY - session.clientAnchor.y) / zoom,
    };
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const measured = sizesRef.current.get(session.id) ?? (session.satellite ? satSize : mainSize);
    const scale = frameRef.current?.scale ?? 1;
    const width = frameRef.current?.content.width || rect.width;
    const height = frameRef.current?.content.height || rect.height;
    const padX = Math.min(width / 2, (measured.width * scale) / 2);
    const padY = Math.min(height / 2, (measured.height * scale) / 2);
    const x = clamp(session.raw.x, padX, Math.max(padX, width - padX));
    const y = clamp(session.raw.y, padY, Math.max(padY, height - padY));
    session.point = { x, y };
    engineRef.current.setDrag({ id: session.id, point: session.point });
    wakeRef.current();
  }, [endSession, draggingRef, stageRef, sizesRef, frameRef, engineRef, wakeRef, mainSize, satSize, zoomRef]);

  const applyEnd = useCallback((event: PointerEvent, isRelease: boolean) => {
    if (lastEventRef.current === event) return;
    lastEventRef.current = event;
    const session = dragRef.current;
    if (!session || session.ended || session.pointerId !== event.pointerId) return;
    endSession(session, isRelease);
  }, [endSession]);

  useEffect(() => {
    const session = dragRef.current;
    if (!session) return;
    const card = cards.find((item) => item.id === session.id);
    if (card && !card.minimized) return;
    endSession(session, false);
  }, [cards, endSession]);

  useEffect(() => () => {
    if (dragRef.current) endSessionRef.current(dragRef.current, false);
    clearSuppressRef.current();
  }, []);

  const handleCardPointerDown = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button")) return;
    const active = dragRef.current;
    if (active && !active.ended) {
      if (active.pointerId !== event.pointerId && active.moved) return;
      endSession(active, false);
    }
    clearSuppressRef.current();
    const point = frameRef.current?.points[card.id];
    if (!point) return;
    const element = event.currentTarget;
    const session: DragSession = {
      id: card.id,
      satellite: card.satellite,
      pointerId: event.pointerId,
      pointerType: event.pointerType ?? "",
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startPoint: point,
      point: { ...point },
      raw: { ...point },
      rawAnchor: { ...point },
      clientAnchor: { x: event.clientX, y: event.clientY },
      zoomAnchor: NaN,
      el: element,
      moved: false,
      sawButtons: (event.buttons ?? 0) > 0,
      ended: false,
      cleanup: () => {},
    };
    const onWinMove = (e: PointerEvent) => applyMove(e);
    const onWinUp = (e: PointerEvent) => applyEnd(e, true);
    const onWinCancel = (e: PointerEvent) => applyEnd(e, false);
    const onWinBlur = () => endSession(session, false);
    const onVisChange = () => { if (document.hidden) endSession(session, false); };
    const onLostCapture = (e: Event) => {
      const pid = (e as PointerEvent).pointerId;
      if (pid === undefined || pid === session.pointerId) endSession(session, false);
    };
    session.cleanup = () => {
      window.removeEventListener("pointermove", onWinMove, true);
      window.removeEventListener("pointerup", onWinUp, true);
      window.removeEventListener("pointercancel", onWinCancel, true);
      window.removeEventListener("blur", onWinBlur);
      document.removeEventListener("visibilitychange", onVisChange);
      element.removeEventListener("lostpointercapture", onLostCapture);
    };
    dragRef.current = session;
    window.addEventListener("pointermove", onWinMove, true);
    window.addEventListener("pointerup", onWinUp, true);
    window.addEventListener("pointercancel", onWinCancel, true);
    window.addEventListener("blur", onWinBlur);
    document.addEventListener("visibilitychange", onVisChange);
    element.addEventListener("lostpointercapture", onLostCapture);
    try { element.setPointerCapture(event.pointerId); } catch { /* fallback to window listeners */ }
  }, [frameRef, endSession, applyMove, applyEnd]);

  const handleCardPointerMove = useCallback((_card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    applyMove(event.nativeEvent);
  }, [applyMove]);

  const handleCardPointerUp = useCallback((_card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    applyEnd(event.nativeEvent, true);
  }, [applyEnd]);

  const handleCardPointerCancel = useCallback((_card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    applyEnd(event.nativeEvent, false);
  }, [applyEnd]);

  const handleOpen = useCallback((id: string) => onOpen(id), [onOpen]);

  return {
    draggingId,
    handleCardPointerDown,
    handleCardPointerMove,
    handleCardPointerUp,
    handleCardPointerCancel,
    handleOpen,
  };
}
