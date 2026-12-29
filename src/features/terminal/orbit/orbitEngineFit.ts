import type { OrbitPoint, OrbitSize } from "./orbitTypes";
import { CTRL_H, CTRL_W, GAP, MARGIN, MIN_SCALE } from "./orbitEngineGeom";
import type { NodeState } from "./orbitEngineLayout";

export type Fit = { compact: boolean; scale: number; content: OrbitSize };

export type PlacedBox = { x: number; y: number; hw: number; hh: number };

export function smoothControlDown(x: number, y: number, rects: readonly { left: number; top: number }[]): number {
  const edgeX = CTRL_W + MARGIN, edgeY = CTRL_H + MARGIN;
  let d = 0;
  for (const q of rects) {
    const left = x + q.left, top = y + q.top;
    if (top < edgeY) {
      const needD = edgeY - top;
      if (left < edgeX) d = Math.max(d, needD);
      else if (left < edgeX + needD / 2) d = Math.max(d, needD - 2 * (left - edgeX));
    }
  }
  return d;
}

export function limitMove(oldX: number, oldY: number, x: number, y: number, maxMove: number): OrbitPoint {
  const dx = x - oldX, dy = y - oldY, dist = Math.hypot(dx, dy);
  return dist <= maxMove || dist < 1e-6 ? { x, y } : { x: oldX + (dx / dist) * maxMove, y: oldY + (dy / dist) * maxMove };
}

export function growFitSearch(
  stage: OrbitSize,
  states: Map<string, NodeState>,
  ref: OrbitSize | null,
  effSize: (st: NodeState, compact: boolean, ref: OrbitSize | null) => OrbitSize,
  probeFn: (compact: boolean, scaleValue: number, target: OrbitSize) => boolean,
): Fit {
  let total = 0;
  for (const st of states.values()) { const sz = effSize(st, true, ref); total += (sz.width * MIN_SCALE + GAP) * (sz.height * MIN_SCALE + GAP); }
  const fitW = stage.width > 0 ? stage.width : 1200, fitH = stage.height > 0 ? stage.height : 760;
  let k = Math.max(1.05, Math.sqrt((total + 4 * 66 * 66) / 0.45 / Math.max(1, fitW * fitH)));
  for (let attempt = 0; attempt < 14; attempt++) {
    const c = { width: fitW * k, height: fitH * k };
    if (probeFn(true, MIN_SCALE, c)) return { compact: true, scale: MIN_SCALE, content: c };
    k *= 1.12;
  }
  return { compact: true, scale: MIN_SCALE, content: { width: fitW * k, height: fitH * k } };
}
