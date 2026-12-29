import type { OrbitPoint, OrbitSize } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { alphaFor, clampToBounds, CTRL_H, CTRL_W, GAP, MARGIN, MIN_SCALE } from "./orbitEngineGeom";
import type { GroupLayout } from "./orbitEngineHub";
import type { LayoutInfo, NodeState } from "./orbitEngineLayout";

export type Fit = { compact: boolean; scale: number; content: OrbitSize };

export type PlacedBox = { x: number; y: number; hw: number; hh: number };
export const TRANSIT_STEP = 7.9;
export const TRANSIT_ENTER_DIST = 24;
export const DRIFT_ENTER_DIST = 40;

export function satOutwardAngle(parentAngle: number, index: number, total: number): number {
  if (total <= 1) return parentAngle;
  const spread = Math.min(1.1, 0.75 * (total - 1));
  return parentAngle + ((index / (total - 1)) - 0.5) * spread;
}

export function controlPenalty(x: number, y: number, rects: readonly { left: number; top: number }[]): number {
  const n = controlNeed(x, y, rects);
  return n.r > 0 && n.d > 0 ? Math.min(n.r, n.d) : 0;
}

export function controlsClear(x: number, y: number, rects: readonly { left: number; top: number }[]): boolean {
  for (const q of rects) if (x + q.left < CTRL_W + MARGIN && y + q.top < CTRL_H + MARGIN) return false;
  return true;
}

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

export function controlNeed(x: number, y: number, rects: readonly { left: number; top: number }[]): { r: number; d: number } {
  let r = 0, d = 0;
  for (const q of rects) {
    const left = x + q.left, top = y + q.top;
    if (left < CTRL_W + MARGIN && top < CTRL_H + MARGIN) {
      r = Math.max(r, CTRL_W + MARGIN - left);
      d = Math.max(d, CTRL_H + MARGIN - top);
    }
  }
  return { r, d };
}

export function limitMove(oldX: number, oldY: number, x: number, y: number, maxMove: number): OrbitPoint {
  const dx = x - oldX, dy = y - oldY, dist = Math.hypot(dx, dy);
  return dist <= maxMove || dist < 1e-6 ? { x, y } : { x: oldX + (dx / dist) * maxMove, y: oldY + (dy / dist) * maxMove };
}

export function buildSatBoxes(
  group: { id: string; mainIds: string[] },
  layout: GroupLayout,
  info: LayoutInfo,
  states: Map<string, NodeState>,
  compact: boolean,
  ref: OrbitSize | null,
  angle: number,
  effSize: (st: NodeState, compact: boolean, ref: OrbitSize | null) => OrbitSize,
  offsetFor: (parent: NodeState, child: NodeState, compact: boolean, scaleValue: number, ref: OrbitSize | null, rotation?: number) => OrbitPoint,
): PlacedBox[] {
  const children = new Map<string, string[]>();
  for (const [id, isSat] of info.satellite) {
    if (!isSat) continue;
    const pId = info.parent.get(id);
    if (!pId) continue;
    let list = children.get(pId);
    if (!list) { list = []; children.set(pId, list); }
    list.push(id);
  }
  const extra: PlacedBox[] = [];
  const queue: { id: string; off: OrbitPoint }[] = [];
  for (const mainId of group.mainIds) {
    const off = layout.offsets.get(mainId);
    if (off && children.has(mainId)) queue.push({ id: mainId, off });
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const parent = states.get(cur.id);
    const kids = children.get(cur.id);
    if (!parent || !kids) continue;
    for (const kidId of kids) {
      const child = states.get(kidId);
      if (!child) continue;
      const delta = offsetFor(parent, child, compact, 1, ref, angle);
      const off = { x: cur.off.x + delta.x, y: cur.off.y + delta.y };
      const size = effSize(child, compact, ref);
      extra.push({ x: off.x, y: off.y, hw: size.width / 2, hh: size.height / 2 });
      if (children.has(kidId)) queue.push({ id: kidId, off });
    }
  }
  return extra;
}

export function groupRects(layout: GroupLayout, extra: readonly PlacedBox[], scaleValue: number): { left: number; top: number }[] {
  const rects = [{ left: (-ORBIT_HUB_SIZE.width * scaleValue) / 2, top: (-ORBIT_HUB_SIZE.height * scaleValue) / 2 }];
  for (const p of layout.placed) rects.push({ left: (p.x - p.hw) * scaleValue, top: (p.y - p.hh) * scaleValue });
  for (const p of extra) rects.push({ left: (p.x - p.hw) * scaleValue, top: (p.y - p.hh) * scaleValue });
  return rects;
}

export function stepHubCard(
  st: NodeState,
  isSat: boolean,
  target: OrbitPoint,
  hw: number,
  hh: number,
  bounds: OrbitSize,
  safeDt: number,
  maxMove: number,
): { point: OrbitPoint; skipSolve: boolean } {
  const clamped = clampToBounds(target.x, target.y, hw, hh, bounds);
  if (st.x === undefined || st.y === undefined) return { point: clamped, skipSolve: false };
  if (st.returning) {
    if (safeDt <= 0) return { point: { x: st.x, y: st.y }, skipSolve: Math.hypot(clamped.x - st.x, clamped.y - st.y) >= 1.5 };
    const follow = st.prevTx !== undefined && st.prevTy !== undefined ? limitMove(0, 0, target.x - st.prevTx, target.y - st.prevTy, maxMove) : { x: 0, y: 0 };
    const bx = st.x + follow.x, by = st.y + follow.y, alpha = alphaFor(isSat ? 0.16 : 0.14, safeDt);
    const nx = bx + (clamped.x - bx) * alpha, ny = by + (clamped.y - by) * alpha;
    const close = Math.hypot(clamped.x - nx, clamped.y - ny) < 1.5;
    const point = clampToBounds(close ? clamped.x : nx, close ? clamped.y : ny, hw, hh, bounds);
    return { point, skipSolve: Math.hypot(clamped.x - point.x, clamped.y - point.y) >= 1.5 };
  }
  if (st.transit) {
    if (safeDt <= 0) return { point: { x: st.x, y: st.y }, skipSolve: Math.hypot(clamped.x - st.x, clamped.y - st.y) >= 1.5 };
    const transitMax = TRANSIT_STEP * Math.max(1, safeDt * 60);
    const moved = limitMove(st.x, st.y, clamped.x, clamped.y, transitMax);
    const close = Math.hypot(clamped.x - moved.x, clamped.y - moved.y) < 1.5;
    const point = clampToBounds(close ? clamped.x : moved.x, close ? clamped.y : moved.y, hw, hh, bounds);
    return { point, skipSolve: Math.hypot(clamped.x - point.x, clamped.y - point.y) >= 1.5 };
  }
  const corr = alphaFor(0.12, safeDt);
  const track = st.prevTx !== undefined && st.prevTy !== undefined;
  const x = track ? target.x + (st.x - st.prevTx!) * (1 - corr) : st.x + (target.x - st.x) * corr;
  const y = track ? target.y + (st.y - st.prevTy!) * (1 - corr) : st.y + (target.y - st.y) * corr;
  const point = safeDt > 0 ? limitMove(st.x, st.y, x, y, maxMove) : { x, y };
  return { point, skipSolve: false };
}

export function shouldBreakStall(
  st: NodeState,
  id: string,
  info: LayoutInfo,
  hubs: Map<string, OrbitPoint>,
  target: OrbitPoint,
  hw: number,
  hh: number,
  bounds: OrbitSize,
  safeDt: number,
  maxMove: number,
): boolean {
  if (st.x === undefined || st.y === undefined) return false;
  const ownId = st.node.groupId ?? "", ownHub = !info.satellite.get(id) ? hubs.get(ownId) : undefined;
  if (ownHub && hubs.size > 1) {
    const dOwn = Math.hypot(st.x - ownHub.x, st.y - ownHub.y);
    for (const [otherId, otherHub] of hubs) if (otherId !== ownId && Math.hypot(st.x - otherHub.x, st.y - otherHub.y) <= dOwn) return true;
  }
  const ct = clampToBounds(target.x, target.y, hw, hh, bounds);
  const dist = Math.hypot(ct.x - st.x, ct.y - st.y);
  if (safeDt > 0 && dist > Math.max(40, maxMove * 2)) {
    if (st.stallDist !== undefined && dist >= st.stallDist - 0.25) {
      st.stall = (st.stall ?? 0) + 1;
      if (st.stall >= 12) { st.stall = 0; st.stallDist = undefined; return true; }
    } else st.stall = 0;
    st.stallDist = dist;
  } else { st.stall = 0; st.stallDist = undefined; }
  return false;
}

export function markTransitCards(
  info: LayoutInfo,
  states: Map<string, NodeState>,
  targets: Map<string, OrbitPoint>,
  hubs: Map<string, OrbitPoint>,
  dragId: string | undefined,
  compact: boolean,
  scale: number,
  ref: OrbitSize | null,
  bounds: OrbitSize,
  effSize: (st: NodeState, compact: boolean, ref: OrbitSize | null) => OrbitSize,
  forceAll = false,
): void {
  for (const id of info.ordered) {
    const st = states.get(id);
    if (!st || dragId === id || st.returning || st.x === undefined || st.y === undefined) continue;
    const target = targets.get(id);
    if (!target) continue;
    const size = effSize(st, compact, ref);
    const ct = clampToBounds(target.x, target.y, (size.width * scale) / 2, (size.height * scale) / 2, bounds);
    if (Math.hypot(ct.x - st.x, ct.y - st.y) <= TRANSIT_ENTER_DIST) continue;
    if (forceAll) { st.transit = true; st.prevTx = undefined; st.prevTy = undefined; continue; }
    const ownId = st.node.groupId ?? "", ownHub = !info.satellite.get(id) ? hubs.get(ownId) : undefined;
    if (ownHub && hubs.size > 1) {
      const dOwn = Math.hypot(st.x - ownHub.x, st.y - ownHub.y);
      let wrongHub = false;
      for (const [otherId, otherHub] of hubs) if (otherId !== ownId && Math.hypot(st.x - otherHub.x, st.y - otherHub.y) <= dOwn) { wrongHub = true; break; }
      if (!wrongHub) continue;
    }
    st.transit = true; st.prevTx = undefined; st.prevTy = undefined;
  }
}

export function updateHubSettle(
  states: Map<string, NodeState>,
  skipSolve: ReadonlySet<string>,
  hubResidual: number,
  hubStable: number,
  safeDt: number,
): { hubsNeedSettle: boolean; hubResidual: number; hubStable: number } {
  let residual = 0, stalling = false;
  for (const [id, st] of states) {
    if (st.returning || st.transit || skipSolve.has(id)) continue;
    if ((st.stall ?? 0) > 0) stalling = true;
    if (st.x === undefined || st.y === undefined || st.prevTx === undefined || st.prevTy === undefined) { residual = Infinity; break; }
    residual = Math.max(residual, Math.hypot(st.x - st.prevTx, st.y - st.prevTy));
  }
  if (!Number.isFinite(residual)) return { hubsNeedSettle: true, hubResidual: Infinity, hubStable: 0 };
  if (residual < 0.05 && safeDt > 0) return { hubsNeedSettle: false, hubResidual: residual, hubStable };
  if (!stalling && Math.abs(residual - hubResidual) < 0.05) {
    const nextStable = hubStable + 1;
    return { hubsNeedSettle: nextStable < 6, hubResidual: residual, hubStable: nextStable };
  }
  return { hubsNeedSettle: true, hubResidual: residual, hubStable: 0 };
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

export function computeHubFitSearch(
  stage: OrbitSize,
  baseScaleValue: number,
  probeFn: (compact: boolean, scaleValue: number, target: OrbitSize) => boolean,
  growFn: () => Fit,
): Fit {
  let s = baseScaleValue;
  while (s >= 0.72 - 1e-6) {
    const clamped = Math.max(0.72, s);
    if (probeFn(false, clamped, stage)) return { compact: false, scale: clamped, content: { ...stage } };
    const next = Math.max(0.72, s * 0.96); if (Math.abs(next - s) < 1e-6) break; s = next;
  }
  if (!probeFn(true, MIN_SCALE, stage)) return growFn();
  let c = 1;
  while (c >= MIN_SCALE - 1e-6) {
    const clamped = Math.max(MIN_SCALE, c);
    if (clamped <= MIN_SCALE + 1e-6 || probeFn(true, clamped, stage)) return { compact: true, scale: clamped, content: { ...stage } };
    let next = Math.max(MIN_SCALE, c * 0.96);
    if (c > 0.8 + 1e-6 && next < 0.8 - 1e-6) next = 0.8;
    if (Math.abs(next - c) < 1e-6) break; c = next;
  }
  return growFn();
}
