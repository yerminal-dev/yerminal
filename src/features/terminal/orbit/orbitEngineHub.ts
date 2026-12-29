import type { OrbitPoint, OrbitSize } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { clamp, CORE, GAP, MARGIN, type Entry } from "./orbitEngineGeom";
import { controlNeed, controlsClear, smoothControlDown } from "./orbitEngineFit";
export { controlsClear };

export type HubGroup = { id: string; mainIds: string[] };
export type GroupCard = { id: string; width: number; height: number };
export type GroupLayout = {
  offsets: Map<string, OrbitPoint>;
  placed: Placed[];
  maxRadius: number;
  maxDiag: number;
  reachX: number;
  reachY: number;
};

type Placed = { x: number; y: number; hw: number; hh: number };

export function collectGroups(nodes: readonly { id: string; satellite: boolean; groupId?: string }[]): { hubsActive: boolean; groups: HubGroup[] } {
  let hubsActive = false;
  for (const node of nodes) if (node.groupId !== undefined) hubsActive = true;
  if (!hubsActive) return { hubsActive: false, groups: [] };
  const byId = new Map<string, HubGroup>();
  for (const node of nodes) {
    const id = node.groupId ?? "";
    let group = byId.get(id);
    if (!group) {
      group = { id, mainIds: [] };
      byId.set(id, group);
    }
    if (!node.satellite) group.mainIds.push(node.id);
  }
  for (const group of byId.values()) group.mainIds.sort();
  return { hubsActive: true, groups: [...byId.values()] };
}

function layerRadius(cards: readonly GroupCard[], inner: readonly Placed[], phi: number, gap: number, hubHw: number, hubHh: number, angles?: readonly number[]): number {
  const n = cards.length;
  const us = cards.map((_, i) => {
    const a = angles ? angles[i] ?? 0 : phi + (Math.PI * 2 * i) / n;
    return { x: Math.cos(a), y: Math.sin(a), hw: (cards[i]?.width ?? 0) / 2, hh: (cards[i]?.height ?? 0) / 2 };
  });
  let radius = 0;
  for (const u of us) {
    const tx = Math.abs(u.x) > 1e-9 ? (u.hw + hubHw + gap) / Math.abs(u.x) : Infinity;
    const ty = Math.abs(u.y) > 1e-9 ? (u.hh + hubHh + gap) / Math.abs(u.y) : Infinity;
    radius = Math.max(radius, Math.min(tx, ty));
  }
  for (let i = 0; i < us.length; i += 1) {
    for (let j = i + 1; j < us.length; j += 1) {
      const a = us[i]!, b = us[j]!;
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      const tx = dx > 1e-9 ? (a.hw + b.hw + gap) / dx : Infinity;
      const ty = dy > 1e-9 ? (a.hh + b.hh + gap) / dy : Infinity;
      radius = Math.max(radius, Math.min(tx, ty));
    }
  }
  if (inner.length > 0) {
    let innerR = 0;
    for (const p of inner) innerR = Math.max(innerR, Math.hypot(p.x, p.y) + Math.hypot(p.hw, p.hh));
    for (const u of us) radius = Math.max(radius, innerR + Math.hypot(u.hw, u.hh) + gap);
  }
  return radius;
}

export function layoutGroupCards(cards: readonly GroupCard[], gap = GAP, preferred?: ReadonlyMap<string, number>, rotation?: number): GroupLayout {
  const offsets = new Map<string, OrbitPoint>();
  if (cards.length === 0) return { offsets, placed: [], maxRadius: 0, maxDiag: 0, reachX: 0, reachY: 0 };
  const hubHw = ORBIT_HUB_SIZE.width / 2, hubHh = ORBIT_HUB_SIZE.height / 2;
  const inner: Placed[] = [];
  let maxRadius = 0, maxDiag = 0, reachX = 0, reachY = 0, index = 0, layer = 0;
  while (index < cards.length) {
    const capacity = layer === 0 && cards.length === 5 ? 5 : 4 * (layer + 1);
    const layerCards = cards.slice(index, index + capacity);
    index += layerCards.length;
    const n = layerCards.length;
    const preferredCandidates: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const pref = preferred?.get(layerCards[i]!.id);
      if (pref !== undefined) preferredCandidates.push(pref - (Math.PI * 2 * i) / n);
    }
    let bestR = Infinity, bestPhi = 0, bestScore = Infinity;
    const consider = (phi: number, scorePreferred: boolean) => {
      const r = layerRadius(layerCards, inner, phi, gap, hubHw, hubHh);
      if (!scorePreferred) { if (r < bestR - 1e-7) { bestR = r; bestPhi = phi; } return; }
      let score = 0;
      for (let i = 0; i < n; i += 1) {
        const pref = preferred?.get(layerCards[i]!.id);
        if (pref === undefined) continue;
        const diff = Math.atan2(Math.sin(pref - phi - (Math.PI * 2 * i) / n), Math.cos(pref - phi - (Math.PI * 2 * i) / n));
        score += diff * diff;
      }
      if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && r < bestR - 1e-7)) { bestScore = score; bestR = r; bestPhi = phi; }
    };
    let customAngles: readonly number[] | null = null;
    let customRadii: readonly number[] | null = null;
    if (rotation !== undefined) {
      if (layer === 0 && n === 3) {
        customAngles = [rotation, rotation + Math.PI / 2, rotation - Math.PI / 2];
        bestPhi = rotation;
        const cardR = (c: GroupCard, a: number) => {
          const ux = Math.abs(Math.cos(a)), uy = Math.abs(Math.sin(a));
          const tx = ux > 1e-9 ? (c.width / 2 + hubHw + gap) / ux : Infinity;
          const ty = uy > 1e-9 ? (c.height / 2 + hubHh + gap) / uy : Infinity;
          return Math.min(tx, ty);
        };
        const rSide = Math.max(cardR(layerCards[1]!, customAngles[1]!), cardR(layerCards[2]!, customAngles[2]!));
        let r0 = cardR(layerCards[0]!, customAngles[0]!);
        const u0x = Math.cos(customAngles[0]!), u0y = Math.sin(customAngles[0]!);
        const c0 = layerCards[0]!;
        for (const idx of [1, 2] as const) {
          const cs = layerCards[idx]!, sx = rSide * Math.cos(customAngles[idx]!), sy = rSide * Math.sin(customAngles[idx]!);
          const dx = c0.width / 2 + cs.width / 2 + gap, dy = c0.height / 2 + cs.height / 2 + gap;
          const nx = Math.abs(u0x) > 1e-9 ? (Math.sign(u0x) * sx + dx) / Math.abs(u0x) : (Math.abs(sx) < dx ? Infinity : 0);
          const ny = Math.abs(u0y) > 1e-9 ? (Math.sign(u0y) * sy + dy) / Math.abs(u0y) : (Math.abs(sy) < dy ? Infinity : 0);
          const need = Math.min(Math.max(r0, nx), Math.max(r0, ny));
          const smooth = (dx + rSide * Math.abs(u0y)) * u0x * u0x + (dy + rSide * Math.abs(u0x)) * u0y * u0y;
          const target = Number.isFinite(need) ? Math.max(need, smooth) : smooth;
          if (target > r0) r0 = target;
        }
        customRadii = [r0, rSide, rSide];
        bestR = Math.max(r0, rSide);
      } else {
        const phase = n === 1 ? Math.PI / 2 : n % 2 === 0 ? Math.PI / n : 0;
        bestPhi = rotation + phase;
        bestR = layerRadius(layerCards, inner, bestPhi, gap, hubHw, hubHh);
      }
    } else if (preferredCandidates.length > 0) for (const phi of preferredCandidates) consider(phi, true);
    else for (let k = 0; k < 24; k += 1) consider((k * Math.PI * 2) / 24, false);
    for (let i = 0; i < n; i += 1) {
      const card = layerCards[i]!;
      const a = customAngles ? customAngles[i]! : bestPhi + (Math.PI * 2 * i) / n;
      const rCard = customRadii ? customRadii[i]! : bestR;
      const x = rCard * Math.cos(a), y = rCard * Math.sin(a);
      const hw = card.width / 2, hh = card.height / 2;
      offsets.set(card.id, { x, y });
      inner.push({ x, y, hw, hh });
      maxRadius = Math.max(maxRadius, rCard);
      maxDiag = Math.max(maxDiag, Math.hypot(hw, hh));
      reachX = Math.max(reachX, Math.abs(x) + hw);
      reachY = Math.max(reachY, Math.abs(y) + hh);
    }
    layer += 1;
  }
  return { offsets, placed: inner, maxRadius, maxDiag, reachX, reachY };
}

export function hubOrbit(area: OrbitSize, groups: readonly { layoutAt: (angle: number) => GroupLayout; extraAt?: (angle: number) => readonly Placed[] }[], scale: number, safety: number): { rx: number; ry: number; rxMax: number; ryMax: number } {
  const halfW = area.width / 2, halfH = area.height / 2;
  const hubHwU = ORBIT_HUB_SIZE.width / 2, hubHhU = ORBIT_HUB_SIZE.height / 2;
  const samples = 64, cardSafety = 0.5, hubSafety = safety;
  let rxMax = Infinity, ryMax = Infinity;
  const boxesOf = (layout: GroupLayout, extra?: readonly Placed[]): readonly Placed[] => (extra && extra.length > 0 ? [...layout.placed, ...extra] : layout.placed);
  const bbox = (boxes: readonly Placed[]) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of boxes) {
      minX = Math.min(minX, p.x - p.hw); maxX = Math.max(maxX, p.x + p.hw);
      minY = Math.min(minY, p.y - p.hh); maxY = Math.max(maxY, p.y + p.hh);
    }
    return { minX, maxX, minY, maxY };
  };
  for (let k = 0; k < samples; k += 1) {
    const angle = (k * Math.PI * 2) / samples;
    const cs = Math.cos(angle), sn = Math.sin(angle);
    if (cs > 1e-6) rxMax = Math.min(rxMax, (halfW - hubSafety - hubHwU * scale) / cs);
    else if (cs < -1e-6) rxMax = Math.min(rxMax, (halfW - hubSafety - hubHwU * scale) / -cs);
    if (sn > 1e-6) ryMax = Math.min(ryMax, (halfH - hubSafety - hubHhU * scale) / sn);
    else if (sn < -1e-6) ryMax = Math.min(ryMax, (halfH - hubSafety - hubHhU * scale) / -sn);
    for (const group of groups) {
      const box = bbox(boxesOf(group.layoutAt(angle), group.extraAt?.(angle)));
      if (!Number.isFinite(box.minX)) continue;
      if (cs > 1e-6) rxMax = Math.min(rxMax, (halfW - cardSafety - box.maxX * scale) / cs);
      else if (cs < -1e-6) rxMax = Math.min(rxMax, (halfW - cardSafety + box.minX * scale) / -cs);
      if (sn > 1e-6) ryMax = Math.min(ryMax, (halfH - cardSafety - box.maxY * scale) / sn);
      else if (sn < -1e-6) ryMax = Math.min(ryMax, (halfH - cardSafety + box.minY * scale) / -sn);
    }
  }
  rxMax = Number.isFinite(rxMax) ? Math.max(0, rxMax) : 0;
  ryMax = Number.isFinite(ryMax) ? Math.max(0, ryMax) : 0;
  const support = (boxes: readonly Placed[], nx: number, ny: number): number => {
    let s = hubHwU * Math.abs(nx) + hubHhU * Math.abs(ny);
    const an = Math.abs(nx), bn = Math.abs(ny);
    for (const p of boxes) s = Math.max(s, p.x * nx + p.y * ny + p.hw * an + p.hh * bn);
    return s * scale;
  };
  const inward = (boxes: readonly Placed[], nx: number, ny: number): number => {
    let s = hubHwU * Math.abs(nx) + hubHhU * Math.abs(ny);
    const an = Math.abs(nx), bn = Math.abs(ny);
    for (const p of boxes) s = Math.max(s, -(p.x * nx + p.y * ny) + p.hw * an + p.hh * bn);
    return s * scale;
  };
  const count = groups.length;
  let kReq = 0;
  if (count > 0) for (let step = 0; step < samples; step += 1) {
    const phase = (step * Math.PI * 2) / samples;
    const allBoxes = groups.map((group, i) => {
      const a = phase + (Math.PI * 2 * i) / count;
      return boxesOf(group.layoutAt(a), group.extraAt?.(a));
    });
    for (let i = 0; i < count; i += 1) {
      const angle = phase + (Math.PI * 2 * i) / count;
      const px = rxMax * Math.cos(angle), py = ryMax * Math.sin(angle), d = Math.hypot(px, py);
      if (d > 1e-9) {
        const nx = px / d, ny = py / d;
        kReq = Math.max(kReq, (CORE * (Math.abs(nx) + Math.abs(ny)) + inward(allBoxes[i]!, nx, ny)) / d);
      }
      const j = (i + 1) % count;
      if (j === i || (count === 2 && i === 1)) continue;
      const angleB = phase + (Math.PI * 2 * j) / count;
      const bx = rxMax * Math.cos(angleB), by = ryMax * Math.sin(angleB);
      const dx = bx - px, dy = by - py, dist = Math.hypot(dx, dy);
      if (dist <= 1e-9) continue;
      const nx = dx / dist, ny = dy / dist;
      const need = support(allBoxes[i]!, nx, ny) + support(allBoxes[j]!, -nx, -ny) + GAP * scale + 0.5;
      kReq = Math.max(kReq, need / dist);
    }
  }
  const k = Math.min(1, Math.max(0, kReq + 0.02));
  return { rx: rxMax * k, ry: ryMax * k, rxMax, ryMax };
}

export function nearestGapAngle(raw: readonly number[], target: number): number {
  const twoPi = Math.PI * 2;
  if (raw.length === 0) return ((target % twoPi) + twoPi) % twoPi;
  const angles = raw.map((a) => ((a % twoPi) + twoPi) % twoPi).sort((a, b) => a - b);
  let best = angles[0] ?? 0, bestDiff = Infinity;
  for (let i = 0; i < angles.length; i += 1) {
    const cur = angles[i] ?? 0;
    const next = i + 1 < angles.length ? angles[i + 1] ?? cur + twoPi : (angles[0] ?? 0) + twoPi;
    const mid = cur + (next - cur) / 2;
    const diff = Math.abs(Math.atan2(Math.sin(mid - target), Math.cos(mid - target)));
    if (diff < bestDiff) { bestDiff = diff; best = mid; }
  }
  return ((best % twoPi) + twoPi) % twoPi;
}

export function shortestAngle(delta: number): number {
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

export function placeHubOnOrbit(angle: number, rx: number, ry: number, core: OrbitPoint, hw: number, hh: number, bounds: OrbitSize, gap: number, clampBounds = true, rects?: readonly { left: number; top: number }[]): OrbitPoint {
  let tx = core.x + rx * Math.cos(angle), ty = core.y + ry * Math.sin(angle);
  const ox = CORE + hw + gap - Math.abs(tx - core.x), oy = CORE + hh + gap - Math.abs(ty - core.y);
  if (ox > 0 && oy > 0) {
    if (ox < oy) tx += ox * (tx >= core.x ? 1 : -1); else ty += oy * (ty >= core.y ? 1 : -1);
  }
  const list = rects ?? [{ left: -hw, top: -hh }];
  const down = smoothControlDown(tx, ty, list);
  if (down > 0) {
    const downY = ty + down;
    const hitsCore = Math.abs(tx - core.x) < CORE + hw + gap && Math.abs(downY - core.y) < CORE + hh + gap;
    if (downY <= bounds.height - hh - MARGIN && !hitsCore) ty = downY;
    else { const need = controlNeed(tx, ty, list); if (need.r > 0 && need.d > 0) tx += need.r; }
  }
  if (clampBounds) {
    tx = clamp(tx, hw + MARGIN, bounds.width - hw - MARGIN);
    ty = clamp(ty, hh + MARGIN, bounds.height - hh - MARGIN);
  }
  return { x: tx, y: ty };
}

export type HubBox = { id: string; x: number; y: number; hw: number; hh: number; rects?: readonly { left: number; top: number }[] };

export function resolveHubCollisions(hubs: HubBox[], area: OrbitSize, bounds: OrbitSize, gap: number): void {
  const cx = area.width / 2, cy = area.height / 2;
  for (let iter = 0; iter < 24; iter += 1) {
    let changed = false;
    for (let i = 0; i < hubs.length; i += 1) {
      const a = hubs[i]!;
      for (let j = i + 1; j < hubs.length; j += 1) {
        const b = hubs[j]!;
        const dx = b.x - a.x, dy = b.y - a.y, ox = a.hw + b.hw + gap - Math.abs(dx), oy = a.hh + b.hh + gap - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        changed = true;
        if (ox < oy) {
          const push = (dx >= 0 ? 1 : -1) * ox / 2;
          a.x -= push; b.x += push;
        } else {
          const push = (dy >= 0 ? 1 : -1) * oy / 2;
          a.y -= push; b.y += push;
        }
      }
    }
    for (const h of hubs) {
      const dx = h.x - cx, dy = h.y - cy, ox = CORE + h.hw + gap - Math.abs(dx), oy = CORE + h.hh + gap - Math.abs(dy);
      if (ox > 0 && oy > 0) {
        changed = true;
        if (ox < oy) h.x += ox * (dx >= 0 ? 1 : -1); else h.y += oy * (dy >= 0 ? 1 : -1);
      }
      const list = h.rects ?? [{ left: -h.hw, top: -h.hh }];
      const need = controlNeed(h.x, h.y, list);
      if (need.r > 0 && need.d > 0) {
        changed = true;
        const maxX = bounds.width - h.hw - MARGIN, maxY = bounds.height - h.hh - MARGIN;
        const downOk = h.y + need.d <= maxY + 1e-6, rightOk = h.x + need.r <= maxX + 1e-6;
        if (downOk) h.y += need.d;
        else if (rightOk) h.x += need.r;
        else h.y += need.d;
      }
      const nx = clamp(h.x, h.hw + MARGIN, bounds.width - h.hw - MARGIN), ny = clamp(h.y, h.hh + MARGIN, bounds.height - h.hh - MARGIN);
      if (Math.abs(nx - h.x) > 1e-6 || Math.abs(ny - h.y) > 1e-6) { changed = true; h.x = nx; h.y = ny; }
    }
    if (!changed) break;
  }
}

export type RectObstacle = { minX: number; maxX: number; minY: number; maxY: number };

function insideRect(x: number, y: number, box: RectObstacle): boolean {
  return x > box.minX && x < box.maxX && y > box.minY && y < box.maxY;
}

function segmentHitsBox(ax: number, ay: number, bx: number, by: number, box: RectObstacle): boolean {
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, ax - box.minX) && clip(dx, box.maxX - ax) && clip(-dy, ay - box.minY) && clip(dy, box.maxY - ay) && t0 <= t1;
}

function cornerTarget(start: OrbitPoint, target: OrbitPoint, box: RectObstacle): OrbitPoint {
  const m = 2;
  const corners = [
    { x: box.minX - m, y: box.minY - m },
    { x: box.maxX + m, y: box.minY - m },
    { x: box.maxX + m, y: box.maxY + m },
    { x: box.minX - m, y: box.maxY + m },
  ];
  const nodes = [...corners, start, target];
  const dist = nodes.map(() => Infinity), prev = nodes.map(() => -1), used = nodes.map(() => false);
  dist[4] = 0;
  const link = (a: number, b: number) => {
    const d = Math.hypot(nodes[a]!.x - nodes[b]!.x, nodes[a]!.y - nodes[b]!.y);
    if (dist[a]! + d < dist[b]!) { dist[b] = dist[a]! + d; prev[b] = a; }
  };
  for (let step = 0; step < 6; step += 1) {
    let u = -1;
    for (let i = 0; i < 6; i += 1) if (!used[i] && (u < 0 || dist[i]! < dist[u]!)) u = i;
    if (u < 0 || !Number.isFinite(dist[u]!)) break;
    used[u] = true;
    if (u === 4) {
      for (let i = 0; i < 4; i += 1) {
        const d = Math.hypot(nodes[4]!.x - corners[i]!.x, nodes[4]!.y - corners[i]!.y);
        if (d < 1e-6 || !segmentHitsBox(start.x, start.y, corners[i]!.x, corners[i]!.y, box)) link(4, i);
      }
    } else if (u < 4) {
      const next = (u + 1) % 4, other = (u + 3) % 4;
      link(u, next); link(u, other);
      if (Math.hypot(corners[u]!.x - target.x, corners[u]!.y - target.y) < 1e-6 || !segmentHitsBox(corners[u]!.x, corners[u]!.y, target.x, target.y, box)) link(u, 5);
    }
  }
  let node = 5;
  if (!Number.isFinite(dist[node]!)) return corners[0]!;
  const path: number[] = [];
  while (node >= 0) { path.unshift(node); node = prev[node]!; }
  for (const id of path) {
    if (id < 4) {
      const corner = corners[id]!;
      if (Math.hypot(corner.x - start.x, corner.y - start.y) > 1e-3) return corner;
    }
  }
  return target;
}

export function steerAround(start: OrbitPoint, target: OrbitPoint, obstacles: readonly RectObstacle[]): OrbitPoint {
  for (const box of obstacles) {
    if (insideRect(start.x, start.y, box) || insideRect(target.x, target.y, box)) continue;
    if (!segmentHitsBox(start.x, start.y, target.x, target.y, box)) continue;
    return cornerTarget(start, target, box);
  }
  return target;
}

export function ownershipConflict(groups: readonly { id: string; mainIds: readonly string[] }[], hubs: Map<string, OrbitPoint>, entries: readonly Entry[]): boolean {
  if (hubs.size < 2) return false;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const group of groups) {
    const ownHub = hubs.get(group.id);
    if (!ownHub) continue;
    for (const id of group.mainIds) {
      const entry = byId.get(id);
      if (!entry) continue;
      const own = Math.hypot(entry.x - ownHub.x, entry.y - ownHub.y);
      for (const [otherId, otherHub] of hubs) {
        if (otherId === group.id) continue;
        const other = Math.hypot(entry.x - otherHub.x, entry.y - otherHub.y);
        if (other - own <= 0.01) return true;
      }
    }
  }
  return false;
}
