import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { OrbitCardData, OrbitEngine, OrbitFrame, OrbitPoint, OrbitPrefs, OrbitSize } from "./orbitTypes";

type DragSession = {
  id: string;
  satellite: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  startPoint: OrbitPoint;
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
}: Params) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const lastEventRef = useRef<Event | null>(null);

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
    if (session.moved || !isRelease) suppressClickIdRef.current = session.id;
    if (!session.moved) return;
    engineRef.current.setDrag(null);
    draggingRef.current = null;
    setDraggingId(null);
    if (reducedRef.current) writeFrame(engineRef.current.step(60, { moving: false, speed: prefsRef.current.speed }));
    wakeRef.current();
  }, [engineRef, draggingRef, reducedRef, prefsRef, wakeRef, writeFrame]);

  const applyMove = useCallback((event: PointerEvent) => {
    if (lastEventRef.current === event) return;
    lastEventRef.current = event;
    const session = dragRef.current;
    if (!session || session.ended || session.pointerId !== event.pointerId) return;
    const buttons = typeof event.buttons === "number" ? event.buttons : 0;
    if (buttons > 0) session.sawButtons = true;
    else if (session.sawButtons || session.moved) {
      endSession(session, false);
      return;
    }
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (!session.moved && Math.hypot(dx, dy) < 6) return;
    if (!session.moved) {
      session.moved = true;
      draggingRef.current = session.id;
      setDraggingId(session.id);
    }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const measured = sizesRef.current.get(session.id) ?? (session.satellite ? satSize : mainSize);
    const scale = frameRef.current?.scale ?? 1;
    const width = frameRef.current?.content.width || rect.width;
    const height = frameRef.current?.content.height || rect.height;
    const padX = Math.min(width / 2, (measured.width * scale) / 2);
    const padY = Math.min(height / 2, (measured.height * scale) / 2);
    const x = clamp(session.startPoint.x + dx, padX, Math.max(padX, width - padX));
    const y = clamp(session.startPoint.y + dy, padY, Math.max(padY, height - padY));
    engineRef.current.setDrag({ id: session.id, point: { x, y } });
    wakeRef.current();
  }, [endSession, draggingRef, stageRef, sizesRef, frameRef, engineRef, wakeRef, mainSize, satSize]);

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
    if (dragRef.current) endSession(dragRef.current, false);
  }, [endSession]);

  const handleCardPointerDown = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    suppressClickIdRef.current = null;
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button")) return;
    const point = frameRef.current?.points[card.id];
    if (!point) return;
    if (dragRef.current) endSession(dragRef.current, false);
    const element = event.currentTarget;
    const session: DragSession = {
      id: card.id,
      satellite: card.satellite,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPoint: point,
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

  const handleOpen = useCallback((id: string) => {
    if (suppressClickIdRef.current !== null) {
      const suppressed = suppressClickIdRef.current;
      suppressClickIdRef.current = null;
      if (suppressed === id) return;
    }
    onOpen(id);
  }, [onOpen]);

  return {
    draggingId,
    handleCardPointerDown,
    handleCardPointerMove,
    handleCardPointerUp,
    handleCardPointerCancel,
    handleOpen,
  };
}
