import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { panCameraByScreen, screenToWorld } from "./spaceCamera";
import { DRAG_THRESHOLD_PX, edgeAtPoint, KEYBOARD_RESIZE_STEP, resizeRect, type SpaceResizeDirection, type SpaceViewportBox } from "./spaceInteraction";
import type { SpaceRect, TerminalDockEdge, TerminalLayoutMode } from "./spaceTypes";
import type { SpaceCameraControls } from "./useSpaceCamera";

type DragState = {
  sessionId: string;
  pointerId: number;
  offsetX: number;
  offsetY: number;
  startClientX: number;
  startClientY: number;
  startRect: SpaceRect;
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
type PanState = { pointerId: number; lastX: number; lastY: number };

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
  camera: SpaceCameraControls;
  rectsRef: React.MutableRefObject<Record<string, SpaceRect>>;
  getViewportBox: () => SpaceViewportBox;
  setManualRect: (sessionId: string, next: SpaceRect) => void;
  selectTerminal: (sessionId: string | null, focusTerminal?: boolean) => void;
  setMode: (mode: TerminalLayoutMode) => void;
  onDockToTiledLayout?: (sessionId: string, edge: TerminalDockEdge) => void;
  onWindowClick?: (sessionId: string) => void;
};

export function useSpaceInteractions(args: Args): SpaceInteractionControls {
  const { mode, camera, rectsRef, getViewportBox, setManualRect, selectTerminal, setMode, onDockToTiledLayout, onWindowClick } = args;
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
    if (event.button !== 0) return;
    panRef.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
    camera.cancelFlight();
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPanning(true);
  }, [camera]);

  const movePan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.lastX;
    const dy = event.clientY - pan.lastY;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    if (dx || dy) camera.applyCamera(panCameraByScreen(camera.cameraRef.current, dx, dy));
    event.preventDefault();
  }, [camera]);

  const endPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (panRef.current?.pointerId !== event.pointerId) return;
    panRef.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const startDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "floating" || event.button !== 0) return;
    const rect = rectsRef.current[sessionId];
    if (!rect) return;
    const box = getViewportBox();
    const world = screenToWorld(camera.cameraRef.current, { x: event.clientX - box.left, y: event.clientY - box.top });
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      sessionId,
      pointerId: event.pointerId,
      offsetX: world.x - rect.x,
      offsetY: world.y - rect.y,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: rect,
      moved: false,
    };
    camera.cancelFlight();
    selectTerminal(sessionId);
    setDraggingSessionId(sessionId);
  }, [camera, getViewportBox, mode, rectsRef, selectTerminal]);

  const moveDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) >= DRAG_THRESHOLD_PX) drag.moved = true;
    const box = getViewportBox();
    const world = screenToWorld(camera.cameraRef.current, { x: event.clientX - box.left, y: event.clientY - box.top });
    setManualRect(sessionId, { ...drag.startRect, x: world.x - drag.offsetX, y: world.y - drag.offsetY });
    setDockTarget(drag.moved ? edgeAtPoint(event.clientX, event.clientY, box) : null);
    event.preventDefault();
  }, [camera, getViewportBox, setManualRect]);

  const endDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.sessionId !== sessionId || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const edge = drag.moved ? edgeAtPoint(event.clientX, event.clientY, getViewportBox()) : null;
    setDraggingSessionId(null);
    setDockTarget(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (edge && onDockToTiledLayout) {
      setMode("tiled");
      onDockToTiledLayout(sessionId, edge);
    } else if (!drag.moved && Math.abs(camera.cameraRef.current.z - 1) > 1e-6) {
      onWindowClick?.(sessionId);
    }
  }, [camera, getViewportBox, onDockToTiledLayout, onWindowClick, setMode]);

  const cancelDrag = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.sessionId !== sessionId || dragRef.current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDraggingSessionId(null);
    setDockTarget(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const startResize = useCallback((sessionId: string, direction: SpaceResizeDirection, event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "floating" || event.button !== 0) return;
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
    event.currentTarget.setPointerCapture?.(event.pointerId);
    selectTerminal(sessionId);
    setResizingSessionId(sessionId);
  }, [mode, rectsRef, selectTerminal]);

  const moveResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.sessionId !== sessionId || resize.pointerId !== event.pointerId) return;
    const deltaX = (event.clientX - resize.startClientX) / camera.cameraRef.current.z;
    const deltaY = (event.clientY - resize.startClientY) / camera.cameraRef.current.z;
    setManualRect(sessionId, resizeRect(resize.startRect, resize.direction, deltaX, deltaY));
    event.preventDefault();
  }, [camera, setManualRect]);

  const endResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.sessionId !== sessionId || resize.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    setResizingSessionId(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const cancelResize = useCallback((sessionId: string, event: ReactPointerEvent<HTMLElement>) => endResize(sessionId, event), [endResize]);

  const nudgeResize = useCallback((sessionId: string, direction: SpaceResizeDirection, key: string) => {
    if (mode !== "floating") return false;
    const rect = rectsRef.current[sessionId];
    if (!rect) return false;
    let dx = 0;
    let dy = 0;
    if ((key === "ArrowLeft" || key === "ArrowRight") && (direction.includes("left") || direction.includes("right"))) {
      dx = (key === "ArrowLeft" ? -1 : 1) * KEYBOARD_RESIZE_STEP;
    } else if ((key === "ArrowUp" || key === "ArrowDown") && (direction.includes("top") || direction.includes("bottom"))) {
      dy = (key === "ArrowUp" ? -1 : 1) * KEYBOARD_RESIZE_STEP;
    } else return false;
    setManualRect(sessionId, resizeRect(rect, direction, dx, dy));
    return true;
  }, [mode, rectsRef, setManualRect]);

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
