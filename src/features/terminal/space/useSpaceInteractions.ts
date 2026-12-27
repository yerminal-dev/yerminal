import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { isAtFullZoom, panCameraByScreen, screenToWorld } from "./spaceCamera";
import { DRAG_THRESHOLD_PX, edgeAtPoint, KEYBOARD_RESIZE_STEP, resizeRect, safeReleasePointerCapture, safeSetPointerCapture, type SpaceResizeDirection, type SpaceViewportBox } from "./spaceInteraction";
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
  startOffset: SpacePoint;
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
  turning: boolean;
  lastDx: number;
  lastDy: number;
  lastMoveTime: number;
};

export type SpaceInteractionControls = {
  panning: boolean;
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
  rectsRef: React.MutableRefObject<Record<string, SpaceRect>>;
  getViewportBox: () => SpaceViewportBox;
  getTileOffset: (sessionId: string) => SpacePoint;
  setTileOffset: (sessionId: string, next: SpacePoint) => void;
  setSessionRect: (sessionId: string, next: SpaceRect) => void;
  selectTerminal: (sessionId: string | null, focusTerminal?: boolean) => void;
  setMode: (mode: TerminalLayoutMode) => void;
  turnScene: (dx: number, dy: number) => void;
  endTurn: (dx: number, dy: number, dt: number) => void;
  onDockToTiledLayout?: (sessionId: string, edge: TerminalDockEdge) => void;
  onWindowClick?: (sessionId: string) => void;
};

export function useSpaceInteractions(args: Args): SpaceInteractionControls {
  const {
    mode, layout, camera, rectsRef, getViewportBox, getTileOffset, setTileOffset, setSessionRect,
    selectTerminal, setMode, turnScene, endTurn, onDockToTiledLayout, onWindowClick,
  } = args;
  const [panning, setPanning] = useState(false);
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [resizingSessionId, setResizingSessionId] = useState<string | null>(null);
  const [dockTarget, setDockTarget] = useState<TerminalDockEdge | null>(null);
  const panRef = useRef<PanState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);

  const resetInteractions = useCallback(() => {
    panRef.current = null;
    dragRef.current = null;
    resizeRef.current = null;
    setPanning(false);
    setDraggingSessionId(null);
    setResizingSessionId(null);
    setDockTarget(null);
  }, []);

  useEffect(() => {
    if (mode !== "floating") resetInteractions();
  }, [mode, resetInteractions]);

  const startPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const turning = layout === "orbit" && event.button === 0;
    const orbitPan = layout === "orbit" && (event.button === 1 || event.button === 2);
    if (layout === "orbit" ? !turning && !orbitPan : event.button !== 0) return;
    const now = typeof performance === "undefined" ? 0 : performance.now();
    panRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
      turning,
      lastDx: 0,
      lastDy: 0,
      lastMoveTime: now,
    };
    camera.cancelFlight();
    camera.commitCamera();
    event.preventDefault();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    setPanning(true);
  }, [camera, layout]);

  const movePan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.lastX;
    const dy = event.clientY - pan.lastY;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    if (pan.turning) {
      if (dx || dy) {
        pan.lastDx = dx;
        pan.lastDy = dy;
        pan.lastMoveTime = typeof performance === "undefined" ? 0 : performance.now();
        turnScene(dx, dy);
      }
      event.preventDefault();
      return;
    }
    if (dx || dy) camera.setLiveCamera(panCameraByScreen(camera.getCamera(), dx, dy));
    event.preventDefault();
  }, [camera, turnScene]);

  const endPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panRef.current = null;
    setPanning(false);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    if (pan.turning) {
      const now = typeof performance === "undefined" ? 0 : performance.now();
      const dt = Math.max(0.001, (now - pan.lastMoveTime) / 1000);
      endTurn(pan.lastDx, pan.lastDy, dt);
      return;
    }
    camera.commitCamera();
  }, [camera, endTurn]);

  const startDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "floating" || event.button !== 0) return;
    const rect = rectsRef.current[sessionId];
    if (!rect) return;
    const box = getViewportBox();
    const world = screenToWorld(camera.getCamera(), { x: event.clientX - box.left, y: event.clientY - box.top });
    event.preventDefault();
    event.stopPropagation();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    dragRef.current = {
      sessionId,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startWorldX: world.x,
      startWorldY: world.y,
      startOffset: getTileOffset(sessionId),
      moved: false,
    };
    camera.cancelFlight();
    camera.commitCamera();
    selectTerminal(sessionId);
    setDraggingSessionId(sessionId);
  }, [camera, getTileOffset, getViewportBox, mode, rectsRef, selectTerminal]);

  const moveDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) >= DRAG_THRESHOLD_PX) drag.moved = true;
    if (!drag.moved) return;
    const box = getViewportBox();
    const cam = camera.getCamera();
    const world = screenToWorld(cam, { x: event.clientX - box.left, y: event.clientY - box.top });
    const delta = worldDeltaToTileOffset(layout, cam.z, world.x - drag.startWorldX, world.y - drag.startWorldY);
    setTileOffset(sessionId, { x: drag.startOffset.x + delta.x, y: drag.startOffset.y + delta.y });
    setDockTarget(drag.moved ? edgeAtPoint(event.clientX, event.clientY, box) : null);
    event.preventDefault();
  }, [camera, getViewportBox, layout, setTileOffset]);

  const endDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const edge = drag.moved ? edgeAtPoint(event.clientX, event.clientY, getViewportBox()) : null;
    setDraggingSessionId(null);
    setDockTarget(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
    if (edge && onDockToTiledLayout) {
      setMode("tiled");
      onDockToTiledLayout(sessionId, edge);
    } else if (!drag.moved && !isAtFullZoom(camera.getCamera().z)) {
      onWindowClick?.(sessionId);
    }
  }, [camera, getViewportBox, onDockToTiledLayout, onWindowClick, setMode]);

  const cancelDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.sessionId !== sessionId || dragRef.current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDraggingSessionId(null);
    setDockTarget(null);
    safeReleasePointerCapture(event.currentTarget, event.pointerId);
  }, []);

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
    panning,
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
