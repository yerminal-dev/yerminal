import type { OrbitPoint, OrbitSize } from "./orbitTypes";

export const SPEED = 0.055;
export const CORE = 66;
export const MARGIN = 4;
export const GAP = 4;
export const MIN_SCALE = 0.6;
export const MAX_STEP = 3;
export const CTRL_W = 336;
export const CTRL_H = 60;
export const RING_CAP = [8, 12, 16, 20, 24];
export const RING_FACTOR = [1, 1.32, 0.58, 1.64, 0.36];

export type Entry = {
  id: string;
  x: number;
  y: number;
  hw: number;
  hh: number;
  fixed: boolean;
  anchor?: boolean;
  hub?: boolean;
  soft?: boolean;
};

export const clamp = (v: number, min: number, max: number): number =>
  min > max ? (min + max) / 2 : Math.max(min, Math.min(max, v));

export const alphaFor = (base: number, dt: number): number => 1 - Math.pow(1 - base, dt * 60);

export function ringRadii(ring: number, area: OrbitSize, scaleValue: number): { rx: number; ry: number } {
  const baseRx = Math.min(390, area.width * 0.33), baseRy = Math.min(240, area.height * 0.32), factor = RING_FACTOR[Math.min(ring, RING_FACTOR.length - 1)] ?? 1;
  if (factor < 1) return { rx: baseRx * factor, ry: baseRy * factor };
  const maxRx = Math.max(baseRx, area.width / 2 - 112 * scaleValue - MARGIN), maxRy = Math.max(baseRy, area.height / 2 - 73 * scaleValue - MARGIN);
  return { rx: Math.min(maxRx, baseRx * factor), ry: Math.min(maxRy, baseRy * factor) };
}

export function gapAngle(raw: number[], fallback: number): number {
  const twoPi = Math.PI * 2;
  if (raw.length === 0) return fallback;
  const angles = raw.map((a) => ((a % twoPi) + twoPi) % twoPi).sort((a, b) => a - b);
  let bestGap = -1, best = angles[0] ?? 0;
  for (let i = 0; i < angles.length; i++) {
    const cur = angles[i] ?? 0, next = i + 1 < angles.length ? angles[i + 1] ?? cur + twoPi : (angles[0] ?? 0) + twoPi;
    if (next - cur > bestGap) { bestGap = next - cur; best = cur + (next - cur) / 2; }
  }
  return ((best % twoPi) + twoPi) % twoPi;
}

export function clampToBounds(x: number, y: number, hw: number, hh: number, bounds: OrbitSize): OrbitPoint {
  return { x: clamp(x, hw + MARGIN, bounds.width - hw - MARGIN), y: clamp(y, hh + MARGIN, bounds.height - hh - MARGIN) };
}

export function freeAt(x: number, y: number, hw: number, hh: number, placed: Entry[], gap: number, area: OrbitSize, bounds: OrbitSize): boolean {
  if (x - hw < MARGIN || x + hw > bounds.width - MARGIN || y - hh < MARGIN || y + hh > bounds.height - MARGIN) return false;
  if (Math.abs(x - area.width / 2) < hw + CORE && Math.abs(y - area.height / 2) < hh + CORE) return false;
  if (x - hw < CTRL_W + MARGIN && y - hh < CTRL_H + MARGIN) return false;
  return !placed.some((o) => Math.abs(x - o.x) < hw + o.hw + gap && Math.abs(y - o.y) < hh + o.hh + gap);
}

export function freeSpot(prefX: number, prefY: number, hw: number, hh: number, placed: Entry[], gap: number, area: OrbitSize, bounds: OrbitSize): OrbitPoint {
  const base = clampToBounds(prefX, prefY, hw, hh, bounds);
  if (freeAt(base.x, base.y, hw, hh, placed, gap, area, bounds)) return base;
  const step = 8, maxR = Math.ceil(Math.max(bounds.width, bounds.height) / step) + 2;
  for (let r = 1; r <= maxR; r++) {
    for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) {
      const x = base.x + dx * step, y = base.y + dy * step;
      if (freeAt(x, y, hw, hh, placed, gap, area, bounds)) return { x, y };
    }
    for (let dy = -r + 1; dy < r; dy++) for (const dx of [-r, r]) {
      const x = base.x + dx * step, y = base.y + dy * step;
      if (freeAt(x, y, hw, hh, placed, gap, area, bounds)) return { x, y };
    }
  }
  return base;
}

export function solveEntries(entries: Entry[], gap: number, area: OrbitSize, bounds: OrbitSize, maxIter: number): Entry[] {
  const cx = area.width / 2, cy = area.height / 2, hasHubs = entries.some((e) => e.hub), edge = hasHubs ? 0.5 : MARGIN;
  const validMove = (e: Entry, x: number, y: number): boolean => {
    if (x - e.hw < edge - 1e-6 || x + e.hw > bounds.width - edge + 1e-6 || y - e.hh < edge - 1e-6 || y + e.hh > bounds.height - edge + 1e-6) return false;
    if (Math.abs(x - cx) < e.hw + CORE - 1e-6 && Math.abs(y - cy) < e.hh + CORE - 1e-6) return false;
    if (x - e.hw < CTRL_W + MARGIN - 1e-6 && y - e.hh < CTRL_H + MARGIN - 1e-6) return false;
    return true;
  };
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (!a) continue;
      for (let j = i + 1; j < entries.length; j++) {
        const b = entries[j];
        if (!b || (a.fixed && b.fixed)) continue;
        const dx = b.x - a.x, dy = b.y - a.y, ox = a.hw + b.hw + gap - Math.abs(dx);
        if (ox <= 0) continue;
        const oy = a.hh + b.hh + gap - Math.abs(dy);
        if (oy <= 0) continue;
        changed = true;
        let aFixed = a.fixed || Boolean(a.anchor && !b.anchor && !b.hub), bFixed = b.fixed || Boolean(b.anchor && !a.anchor && !a.hub);
        if (a.soft || b.soft) {
          if (a.soft && b.soft) { aFixed = Boolean(a.fixed); bFixed = Boolean(b.fixed); }
          else if (a.soft) { aFixed = Boolean(a.fixed); bFixed = true; }
          else { aFixed = true; bFixed = Boolean(b.fixed); }
        }
        if (aFixed && bFixed) continue;
        let useX = ox < oy;
        if (hasHubs && (a.hub || b.hub)) {
          const alt = useX ? oy : ox;
          if (alt <= 7) {
            const trial = (axisX: boolean): boolean => {
              let ax = a.x, ay = a.y, bx = b.x, by = b.y;
              if (axisX) { const push = (dx >= 0 ? 1 : -1) * ox; if (aFixed) bx += push; else if (bFixed) ax -= push; else { ax -= push / 2; bx += push / 2; } }
              else { const push = (dy >= 0 ? 1 : -1) * oy; if (aFixed) by += push; else if (bFixed) ay -= push; else { ay -= push / 2; by += push / 2; } }
              return (aFixed || validMove(a, ax, ay)) && (bFixed || validMove(b, bx, by));
            };
            if (!trial(useX) && trial(!useX)) useX = !useX;
          }
        }
        if (useX) {
          const push = (dx >= 0 ? 1 : -1) * ox;
          if (aFixed) b.x += push; else if (bFixed) a.x -= push; else { a.x -= push / 2; b.x += push / 2; }
        } else {
          const push = (dy >= 0 ? 1 : -1) * oy;
          if (aFixed) b.y += push; else if (bFixed) a.y -= push; else { a.y -= push / 2; b.y += push / 2; }
        }
      }
    }
    for (const e of entries) {
      if (!e.fixed) {
        const dx = e.x - cx, dy = e.y - cy, ox = CORE + e.hw - Math.abs(dx), oy = CORE + e.hh - Math.abs(dy);
        if (ox > 0 && oy > 0) {
          changed = true;
          if (ox < oy) e.x += ox * (dx >= 0 ? 1 : -1); else e.y += oy * (dy >= 0 ? 1 : -1);
        }
        const needR = CTRL_W + MARGIN - (e.x - e.hw), needD = CTRL_H + MARGIN - (e.y - e.hh);
        if (needR > 0 && needD > 0) {
          changed = true;
          const maxX = bounds.width - e.hw - MARGIN, maxY = bounds.height - e.hh - MARGIN;
          const rightOk = e.x + needR <= maxX + 1e-6, downOk = e.y + needD <= maxY + 1e-6;
          if (rightOk && (!downOk || needR <= needD)) e.x += needR; else if (downOk) e.y += needD;
          else if (rightOk) e.x += needR; else if (needR <= needD) e.x += needR; else e.y += needD;
        }
      }
      const nx = clamp(e.x, e.hw + edge, bounds.width - e.hw - edge), ny = clamp(e.y, e.hh + edge, bounds.height - e.hh - edge);
      if (Math.abs(nx - e.x) > 1e-6 || Math.abs(ny - e.y) > 1e-6) { changed = true; e.x = nx; e.y = ny; }
    }
    if (!changed) break;
  }
  return entries;
}

export function hasConflict(entries: Entry[], area: OrbitSize, bounds: OrbitSize): boolean {
  const eps = 0.01, cx = area.width / 2, cy = area.height / 2;
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    if (!a) continue;
    if (a.x - a.hw < -eps || a.x + a.hw > bounds.width + eps || a.y - a.hh < -eps || a.y + a.hh > bounds.height + eps) return true;
    if ((!a.fixed || a.hub) && Math.abs(a.x - cx) < a.hw + CORE - eps && Math.abs(a.y - cy) < a.hh + CORE - eps) return true;
    if (a.x - a.hw < CTRL_W + MARGIN - eps && a.y - a.hh < CTRL_H + MARGIN - eps) return true;
    for (let j = i + 1; j < entries.length; j++) if (entries[j] && Math.abs(entries[j]!.x - a.x) < a.hw + entries[j]!.hw - eps && Math.abs(entries[j]!.y - a.y) < a.hh + entries[j]!.hh - eps) return true;
  }
  return false;
}
