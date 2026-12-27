import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { FLING_START_SPEED, isAtFullZoom, panCameraByScreen, screenToWorld } from "./spaceCamera";
import { DRAG_THRESHOLD_PX, edgeAtPoint, KEYBOARD_RESIZE_STEP, resizeRect, safeReleasePointerCapture, safeSetPointerCapture, type SpaceResizeDirection, type SpaceViewportBox } from "./spaceInteraction";
import { MORPH_START_ZOOM } from "./spaceMorph";
import { PointerVelocity } from "./spacePointer";
import { worldDeltaToTileOffset } from "./spacePoses";
import type { SpaceLayoutKind, SpacePoint, SpaceRect, TerminalDockEdge, TerminalLayoutMode } from "./spaceTypes";
import type { SpaceCameraControls } from "./useSpaceCamera";

type DragState = {
  sessionId: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startWorldX: number;
  startWorldY: number;
  moved: boolean;
};
type ResizeState = {
  sessionId: string;
  pointerId: number;
  direction: SpaceResizeDirection;
  startClientX: number;
  startClientY: number;
  startRect: SpaceRect;
};
type PanState = {
  pointerId: number;
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
  turning: boolean;
  moved: boolean;
  velocity: PointerVelocity;
};

/** Pointer travel before a press on the Orbit disk starts to turn it. */
const TURN_THRESHOLD_PX = 4;
/** From here on a card reads as a window: its header moves it and its body moves the view. */
const WINDOW_LIKE_PROGRESS = 0.6;
const WINDOW_HEADER_PX = 42;

export type SpaceInteractionControls = {
  /** Something is being held right now: a pan, a turn, a card or a resize handle. */
  isHolding: () => boolean;
  draggingSessionId: string | null;
  resizingSessionId: string | null;
  dockTarget: TerminalDockEdge | null;
  startPan: (event: ReactPointerEvent<HTMLElement>) => void;
  movePan: (event: ReactPointerEvent<HTMLElement>) => void;
  endPan: (event: ReactPointerEvent<HTMLElement>) => void;
  startDrag: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  moveDrag: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  endDrag: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  cancelDrag: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  startResize: (sessionId: string, direction: SpaceResizeDirection, event: ReactPointerEvent<HTMLElement>) => void;
  moveResize: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  endResize: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  cancelResize: (sessionId: string, event: ReactPointerEvent<HTMLElement>) => void;
  nudgeResize: (sessionId: string, direction: SpaceResizeDirection, key: string) => boolean;
  resetInteractions: () => void;
};

type Args = {
  mode: TerminalLayoutMode;
  layout: SpaceLayoutKind;
  camera: SpaceCameraControls;
  viewportRef: React.RefObject<HTMLElement | null>;
  rectsRef: React.MutableRefObject<Record<string, SpaceRect>>;
  getViewportBox: () => SpaceViewportBox;
  getProgress: (sessionId: string) => number;
  /** Shows the card and everything below it moved by this much, without saving it. */
  previewOffset: (sessionId: string, delta: SpacePoint | null) => void;
  commitOffset: () => void;
  setSessionRect: (sessionId: string, next: SpaceRect) => void;
  selectTerminal: (sessionId: string | null, focusTerminal?: boolean) => void;
  setMode: (mode: TerminalLayoutMode) => void;
  turnScene: (dx: number, dy: number) => void;
  endTurn: (vx: number, vy: number) => void;
  onDockToTiledLayout?: (sessionId: string, edge: TerminalDockEdge) => void;
};

export function useSpaceInteractions(args: Args): SpaceInteractionControls {
  const {
    mode, layout, camera, viewportRef, rectsRef, getViewportBox, getProgress, previewOffset, commitOffset, setSessionRect,
    selectTerminal, setMode, turnScene, endTurn, onDockToTiledLayout,
  } = args;
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [resizingSessionId, setResizingSessionId] = useState<string | null>(null);
  const [dockTarget, setDockTarget] = useState<TerminalDockEdge | null>(null);
  const panRef = useRef<PanState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);

  // The grabbing cursor sits on one empty cover: set on the viewport it would restyle every row of every terminal.
  const showPanning = useCallback((on: boolean) => {
    const cover = viewportRef.current?.querySelector<HTMLElement>(".space-pan-cover");
    if (cover) cover.hidden = !on;
  }, [viewportRef]);
  const isHolding = useCallback(() => Boolean(panRef.current || dragRef.current || resizeRef.current), []);

  const resetInteractions = useCallback(() => {
    panRef.current = null;
    dragRef.current = null;
    resizeRef.current = null;
    previewOffset("", null);
    showPanning(false);
    setDraggingSessionId(null);
    setResizingSessionId(null);
    setDockTarget(null);
  }, [previewOffset, showPanning]);

  useEffect(() => {
    if (mode !== "floating") resetInteractions();
  }, [mode, resetInteractions]);

  const beginPan = useCallback((event: ReactPointerEvent<HTMLElement>, turning: boolean) => {
    panRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      turning,
      moved: !turning,
      velocity: new PointerVelocity(event.clientX, event.clientY, performance.now()),
    };
    camera.cancelFlight();
    if (turning) turnScene(0, 0);
    event.preventDefault();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    showPanning(true);
  }, [camera, showPanning, turnScene]);

  const startPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.button !== 1 && !(layout === "orbit" && event.button === 2)) return;
    beginPan(event, layout === "orbit" && event.button === 0);
  }, [beginPan, layout]);

  const movePan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    event.preventDefault();
    const dx = event.clientX - pan.lastX;
    const dy = event.clientY - pan.lastY;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    if (!pan.moved && Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < TURN_THRESHOLD_PX) return;
    pan.moved = true;
    pan.velocity.add(event.clientX, event.clientY, performance.now());
    if (!dx && !dy) return;
    if (pan.turning) turnScene(dx, dy);
    else camera.setLiveCamera(panCameraByScreen(camera.getCamera(), dx, dy));
  }, [camera, turnScene]);

  const endPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panRef.current = null;
    showPanning(false);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    const { vx, vy } = event.type === "pointercancel" ? { vx: 0, vy: 0 } : pan.velocity.release(performance.now());
    if (pan.turning) {
      endTurn(vx, vy);
      return;
    }
    camera.commitCamera();
    if (Math.hypot(vx, vy) > FLING_START_SPEED) camera.fling(vx, vy);
    camera.requestFrame();
  }, [camera, endTurn, showPanning]);

  const startDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "floating" || event.button !== 0) return;
    const rect = rectsRef.current[sessionId];
    if (!rect) return;
    const box = getViewportBox();
    const cam = camera.getCamera();
    const world = screenToWorld(cam, { x: event.clientX - box.left, y: event.clientY - box.top });
    const inBody = getProgress(sessionId) >= WINDOW_LIKE_PROGRESS && (world.y - rect.y) * cam.z > WINDOW_HEADER_PX;
    event.stopPropagation();
    if (layout === "orbit" || inBody) {
      beginPan(event, layout === "orbit" && cam.z < MORPH_START_ZOOM);
      selectTerminal(sessionId);
      return;
    }
    event.preventDefault();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    dragRef.current = {
      sessionId,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startWorldX: world.x,
      startWorldY: world.y,
      moved: false,
    };
    camera.cancelFlight();
    camera.commitCamera();
    selectTerminal(sessionId);
  }, [beginPan, camera, getProgress, getViewportBox, layout, mode, rectsRef, selectTerminal]);

  const moveDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setDraggingSessionId(sessionId);
    }
    const box = getViewportBox();
    const cam = camera.getCamera();
    const world = screenToWorld(cam, { x: event.clientX - box.left, y: event.clientY - box.top });
    previewOffset(sessionId, worldDeltaToTileOffset(layout, cam.z, world.x - drag.startWorldX, world.y - drag.startWorldY));
    setDockTarget(edgeAtPoint(event.clientX, event.clientY, box));
    event.preventDefault();
  }, [camera, getViewportBox, layout, previewOffset]);

  const endDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const edge = drag.moved && onDockToTiledLayout ? edgeAtPoint(event.clientX, event.clientY, getViewportBox()) : null;
    setDraggingSessionId(null);
    setDockTarget(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    if (drag.moved) commitOffset();
    camera.requestFrame();
    if (edge) {
      setMode("tiled");
      onDockToTiledLayout?.(sessionId, edge);
    }
  }, [camera, commitOffset, getViewportBox, onDockToTiledLayout, setMode]);

  const cancelDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.sessionId !== sessionId || dragRef.current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    previewOffset(sessionId, null);
    setDraggingSessionId(null);
    setDockTarget(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
  }, [previewOffset]);

  const startResize = useCallback((sessionId: string, direction: SpaceResizeDirection, event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "floating" || event.button !== 0 || !isAtFullZoom(camera.getCamera().z)) return;
    const rect = rectsRef.current[sessionId];
    if (!rect) return;
    resizeRef.current = {
      sessionId,
      pointerId: event.pointerId,
      direction,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: rect,
    };
    event.preventDefault();
    event.stopPropagation();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    selectTerminal(sessionId);
    setResizingSessionId(sessionId);
  }, [camera, mode, rectsRef, selectTerminal]);

  const moveResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.sessionId !== sessionId || resize.pointerId !== event.pointerId) return;
    if (!isAtFullZoom(camera.getCamera().z)) return;
    const zoom = camera.getCamera().z;
    const deltaX = (event.clientX - resize.startClientX) / zoom;
    const deltaY = (event.clientY - resize.startClientY) / zoom;
    setSessionRect(sessionId, resizeRect(resize.startRect, resize.direction, deltaX, deltaY));
    event.preventDefault();
  }, [camera, setSessionRect]);

  const endResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.sessionId !== sessionId || resize.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    setResizingSessionId(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
  }, []);

  const cancelResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => endResize(sessionId, event), [endResize]);

  const nudgeResize = useCallback((sessionId: string, direction: SpaceResizeDirection, key: string) => {
    if (mode !== "floating" || !isAtFullZoom(camera.getCamera().z)) return false;
    const rect = rectsRef.current[sessionId];
    if (!rect) return false;
    let dx = 0;
    let dy = 0;
    if ((key === "ArrowLeft" || key === "ArrowRight") && (direction.includes("left") || direction.includes("right"))) {
      dx = (key === "ArrowLeft" ? -1 : 1) * KEYBOARD_RESIZE_STEP;
    } else if ((key === "ArrowUp" || key === "ArrowDown") && (direction.includes("top") || direction.includes("bottom"))) {
      dy = (key === "ArrowUp" ? -1 : 1) * KEYBOARD_RESIZE_STEP;
    } else return false;
    setSessionRect(sessionId, resizeRect(rect, direction, dx, dy));
    return true;
  }, [camera, mode, rectsRef, setSessionRect]);

  return {
    isHolding,
    draggingSessionId,
    resizingSessionId,
    dockTarget,
    startPan,
    movePan,
    endPan,
    startDrag,
    moveDrag,
    endDrag,
    cancelDrag,
    startResize,
    moveResize,
    endResize,
    cancelResize,
    nudgeResize,
    resetInteractions,
  };
}
