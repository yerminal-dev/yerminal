import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "./spaceCamera";
import type { SpaceRect, TerminalDockEdge } from "./spaceTypes";

export const RESIZE_DIRECTIONS = ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type SpaceResizeDirection = (typeof RESIZE_DIRECTIONS)[number];
export type SpaceViewportBox = { left: number; top: number; width: number; height: number };

export const EDGE_SNAP_DISTANCE = 36;
export const DRAG_THRESHOLD_PX = 3;
export const KEYBOARD_RESIZE_STEP = 24;

export function edgeAtPoint(clientX: number, clientY: number, box: SpaceViewportBox): TerminalDockEdge | null {
  if (box.width <= 0 || box.height <= 0) return null;
  const distances = [
    { edge: "left" as const, distance: clientX - box.left },
    { edge: "right" as const, distance: box.left + box.width - clientX },
    { edge: "top" as const, distance: clientY - box.top },
    { edge: "bottom" as const, distance: box.top + box.height - clientY },
  ].sort((first, second) => first.distance - second.distance);
  return distances[0].distance <= EDGE_SNAP_DISTANCE ? distances[0].edge : null;
}

export function resizeRect(start: SpaceRect, direction: SpaceResizeDirection, dx: number, dy: number): SpaceRect {
  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;
  if (direction.includes("left")) left = Math.min(right - MIN_WINDOW_WIDTH, start.x + dx);
  if (direction.includes("right")) right = Math.max(left + MIN_WINDOW_WIDTH, start.x + start.width + dx);
  if (direction.includes("top")) top = Math.min(bottom - MIN_WINDOW_HEIGHT, start.y + dy);
  if (direction.includes("bottom")) bottom = Math.max(top + MIN_WINDOW_HEIGHT, start.y + start.height + dy);
  return {
    x: left,
    y: top,
    width: Math.max(MIN_WINDOW_WIDTH, right - left),
    height: Math.max(MIN_WINDOW_HEIGHT, bottom - top),
  };
}

export function fitPadding(viewportWidth: number, viewportHeight: number): number {
  return Math.min(90, Math.max(36, Math.min(viewportWidth, viewportHeight) * 0.05));
}

type CaptureTarget = {
  setPointerCapture?: (pointerId: number) => void;
  hasPointerCapture?: (pointerId: number) => boolean;
  releasePointerCapture?: (pointerId: number) => void;
};

export function safeSetPointerCapture(target: CaptureTarget, pointerId: number): void {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic or already-ended pointers may not be capturable; interaction still works without capture.
  }
}

export function safeReleasePointerCapture(target: CaptureTarget, pointerId: number): void {
  try {
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture?.(pointerId);
  } catch {
    // The pointer may already be released by the browser.
  }
}
