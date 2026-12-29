import type { OrbitPoint, OrbitSize } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { GAP, MARGIN } from "./orbitEngineGeom";
import { hubOrbit, layoutGroupCards, type GroupCard, type GroupLayout, type HubGroup } from "./orbitEngineHub";
import { smoothControlDown, type PlacedBox } from "./orbitEngineFit";
import type { LayoutInfo, NodeState } from "./orbitEngineLayout";

export type HubFit = {
  compact: boolean;
  scale: number;
  content: OrbitSize;
  orbit: { rx: number; ry: number };
};

export type ClusterLayout = {
  offsets: Map<string, OrbitPoint>;
  placed: PlacedBox[];
  mainLayout: GroupLayout;
  satBoxes: PlacedBox[];
};

export type SettledPose = {
  hubs: Map<string, OrbitPoint>;
  points: Map<string, OrbitPoint>;
  hubAngles: Map<string, number>;
};

export type EffSizeFn = (st: NodeState, compact: boolean, ref: OrbitSize | null) => OrbitSize;

const CLUSTER_GAP = GAP;

export function compareGroupId(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return 1;
  if (b === "") return -1;
  return a < b ? -1 : 1;
}

export function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildChildrenMap(info: LayoutInfo): Map<string, string[]> {
  const byParent = new Map<string, string[]>();
  for (const [id, isSat] of info.satellite) {
    if (!isSat) continue;
    const p = info.parent.get(id);
    if (!p) continue;
    let list = byParent.get(p);
    if (!list) { list = []; byParent.set(p, list); }
    list.push(id);
  }
  for (const list of byParent.values()) list.sort(compareId);
  return byParent;
}

function axisOut(u: number, p: number, d: number): number {
  if (Math.abs(u) < 1e-9) return Infinity;
  return (Math.sign(u) * p + d) / Math.abs(u);
}

function satelliteFanAngles(outAngle: number, count: number): number[] {
  if (count <= 1) return [outAngle];
  if (count === 2) return [outAngle - 0.65, outAngle + 0.65];
  if (count === 3) return [outAngle - 1.05, outAngle, outAngle + 1.05];
  if (count === 4) return [outAngle - 1.38, outAngle - 0.46, outAngle + 0.46, outAngle + 1.38];
  if (count <= 6) {
    const spread = Math.min(Math.PI * 1.65, (count - 1) * 0.82);
    return Array.from({ length: count }, (_, i) => outAngle + (i / (count - 1) - 0.5) * spread);
  }
  return Array.from({ length: count }, (_, i) => outAngle + (Math.PI * 2 * i) / count);
}

function satelliteRadius(
  parentPos: OrbitPoint,
  phw: number,
  phh: number,
  kids: readonly { hw: number; hh: number; ux: number; uy: number }[],
  placed: readonly PlacedBox[],
  gap: number,
): number {
  let radius = 0;
  for (const u of kids) {
    const tx = Math.abs(u.ux) > 1e-9 ? (phw + u.hw + gap) / Math.abs(u.ux) : Infinity;
    const ty = Math.abs(u.uy) > 1e-9 ? (phh + u.hh + gap) / Math.abs(u.uy) : Infinity;
    radius = Math.max(radius, Math.min(tx, ty));
  }
  for (let i = 0; i < kids.length; i += 1) {
    const a = kids[i]!;
    for (let j = i + 1; j < kids.length; j += 1) {
      const b = kids[j]!;
      const dx = Math.abs(a.ux - b.ux), dy = Math.abs(a.uy - b.uy);
      const tx = dx > 1e-9 ? (a.hw + b.hw + gap) / dx : Infinity;
      const ty = dy > 1e-9 ? (a.hh + b.hh + gap) / dy : Infinity;
      radius = Math.max(radius, Math.min(tx, ty));
    }
  }
  for (let guard = 0; guard <= placed.length + 2; guard += 1) {
    let next = radius;
    for (const u of kids) {
      const cx = parentPos.x + radius * u.ux, cy = parentPos.y + radius * u.uy;
      for (const box of placed) {
        const dx = u.hw + box.hw + gap, dy = u.hh + box.hh + gap;
        if (Math.abs(cx - box.x) >= dx - 1e-9 || Math.abs(cy - box.y) >= dy - 1e-9) continue;
        const needX = Math.max(radius, axisOut(u.ux, box.x - parentPos.x, dx));
        const needY = Math.max(radius, axisOut(u.uy, box.y - parentPos.y, dy));
        const need = Math.min(needX, needY);
        if (Number.isFinite(need) && need > next) next = need;
      }
    }
    if (next <= radius + 1e-7) break;
    radius = next;
  }
  return radius;
}

export function layoutGroupCluster(
  group: HubGroup,
  angle: number,
  compact: boolean,
  ref: OrbitSize | null,
  states: Map<string, NodeState>,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
): ClusterLayout {
  const mainCards: GroupCard[] = group.mainIds.map((id) => {
    const size = effSize(states.get(id)!, compact, ref);
    return { id, width: size.width, height: size.height };
  });
  const mainLayout = layoutGroupCards(mainCards, CLUSTER_GAP, undefined, angle);
  const offsets = new Map<string, OrbitPoint>(mainLayout.offsets);
  const placed: PlacedBox[] = [
    { x: 0, y: 0, hw: ORBIT_HUB_SIZE.width / 2, hh: ORBIT_HUB_SIZE.height / 2 },
    ...mainLayout.placed,
  ];
  const satBoxes: PlacedBox[] = [];
  const queue: { id: string; pos: OrbitPoint }[] = [];
  for (const mainId of group.mainIds) {
    const pos = offsets.get(mainId);
    if (pos && childrenByParent.has(mainId)) queue.push({ id: mainId, pos });
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const parent = states.get(cur.id);
    const kidIds = childrenByParent.get(cur.id);
    if (!parent || !kidIds || kidIds.length === 0) continue;
    const pSize = effSize(parent, compact, ref);
    const phw = pSize.width / 2, phh = pSize.height / 2;
    const outAngle = Math.hypot(cur.pos.x, cur.pos.y) > 1e-6 ? Math.atan2(cur.pos.y, cur.pos.x) : angle;
    const angles = satelliteFanAngles(outAngle, kidIds.length);
    const kids = kidIds.map((kidId, idx) => {
      const child = states.get(kidId)!;
      const cSize = effSize(child, compact, ref);
      const a = angles[idx]!;
      return { id: kidId, hw: cSize.width / 2, hh: cSize.height / 2, ux: Math.cos(a), uy: Math.sin(a) };
    });
    const r = satelliteRadius(cur.pos, phw, phh, kids, placed, CLUSTER_GAP);
    for (const kid of kids) {
      const pos = { x: cur.pos.x + r * kid.ux, y: cur.pos.y + r * kid.uy };
      offsets.set(kid.id, pos);
      const box = { x: pos.x, y: pos.y, hw: kid.hw, hh: kid.hh };
      placed.push(box);
      satBoxes.push(box);
      if (childrenByParent.has(kid.id)) queue.push({ id: kid.id, pos });
    }
  }
  return { offsets, placed: placed.slice(1), mainLayout, satBoxes };
}

export function clusterRectsAtScale(cluster: ClusterLayout, scale: number): { left: number; top: number }[] {
  const rects = [{ left: (-ORBIT_HUB_SIZE.width * scale) / 2, top: (-ORBIT_HUB_SIZE.height * scale) / 2 }];
  for (const p of cluster.placed) rects.push({ left: (p.x - p.hw) * scale, top: (p.y - p.hh) * scale });
  return rects;
}

export function placeHubSmooth(
  angle: number,
  rx: number,
  ry: number,
  center: OrbitPoint,
  rects: readonly { left: number; top: number }[],
): OrbitPoint {
  const tx = center.x + rx * Math.cos(angle);
  let ty = center.y + ry * Math.sin(angle);
  const down = smoothControlDown(tx, ty, rects);
  if (down > 0) ty += down;
  return { x: tx, y: ty };
}

export class ClusterCache {
  private map = new Map<string, ClusterLayout>();
  clear(): void { this.map.clear(); }
  get(
    group: HubGroup,
    angle: number,
    compact: boolean,
    ref: OrbitSize | null,
    states: Map<string, NodeState>,
    childrenByParent: Map<string, string[]>,
    effSize: EffSizeFn,
  ): ClusterLayout {
    let rot = angle % (Math.PI * 2);
    if (rot < 0) rot += Math.PI * 2;
    const key = `${group.id}|${compact ? 1 : 0}|${Math.round(rot * 20000)}`;
    const hit = this.map.get(key);
    if (hit) return hit;
    const cluster = layoutGroupCluster(group, angle, compact, ref, states, childrenByParent, effSize);
    if (this.map.size > 2000) this.map.clear();
    this.map.set(key, cluster);
    return cluster;
  }
}

export function computeOrbitFor(
  area: OrbitSize,
  groups: readonly HubGroup[],
  compact: boolean,
  scale: number,
  ref: OrbitSize | null,
  states: Map<string, NodeState>,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): { rx: number; ry: number; rxMax: number; ryMax: number } {
  return hubOrbit(
    area,
    groups.map((group) => ({
      layoutAt: (angle: number) => cache.get(group, angle, compact, ref, states, childrenByParent, effSize).mainLayout,
      extraAt: (angle: number) => cache.get(group, angle, compact, ref, states, childrenByParent, effSize).satBoxes,
    })),
    scale,
    MARGIN,
  );
}

export function evaluateSettledPose(
  groups: readonly HubGroup[],
  orbit: { rx: number; ry: number },
  compact: boolean,
  scale: number,
  area: OrbitSize,
  ref: OrbitSize | null,
  phase: number,
  states: Map<string, NodeState>,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): SettledPose {
  const hubs = new Map<string, OrbitPoint>();
  const points = new Map<string, OrbitPoint>();
  const hubAngles = new Map<string, number>();
  const center = { x: area.width / 2, y: area.height / 2 };
  const count = Math.max(1, groups.length);
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!;
    const angle = phase + (Math.PI * 2 * i) / count;
    const cluster = cache.get(group, angle, compact, ref, states, childrenByParent, effSize);
    const rects = clusterRectsAtScale(cluster, scale);
    const hub = placeHubSmooth(angle, orbit.rx, orbit.ry, center, rects);
    hubs.set(group.id, hub);
    hubAngles.set(group.id, angle);
    for (const [id, off] of cluster.offsets) {
      points.set(id, { x: hub.x + off.x * scale, y: hub.y + off.y * scale });
    }
  }
  return { hubs, points, hubAngles };
}

export function stepAroundHub(
  base: OrbitPoint,
  target: OrbitPoint,
  hub: OrbitPoint,
  hw: number,
  hh: number,
  scale: number,
  stepDist: number,
  bounds: OrbitSize,
): OrbitPoint {
  const dx = target.x - base.x, dy = target.y - base.y, dist = Math.hypot(dx, dy);
  let moved = dist <= stepDist || dist < 1e-6 ? { x: target.x, y: target.y } : { x: base.x + (dx / dist) * stepDist, y: base.y + (dy / dist) * stepDist };
  const padX = hw + (ORBIT_HUB_SIZE.width * scale) / 2 + GAP * scale;
  const padY = hh + (ORBIT_HUB_SIZE.height * scale) / 2 + GAP * scale;
  if (Math.abs(moved.x - hub.x) < padX && Math.abs(moved.y - hub.y) < padY) {
    const a0 = Math.atan2(base.y - hub.y, base.x - hub.x);
    const a1 = Math.atan2(target.y - hub.y, target.x - hub.x);
    const r0 = Math.max(1, Math.hypot(base.x - hub.x, base.y - hub.y));
    const r1 = Math.max(1, Math.hypot(target.x - hub.x, target.y - hub.y));
    let da = Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0));
    if (Math.abs(da) < 1e-3 || Math.abs(Math.abs(da) - Math.PI) < 0.05) {
      const trySign = (sign: number) => {
        const aMid = a0 + sign * (Math.PI / 2);
        const px = hub.x + Math.cos(aMid) * Math.max(r0, r1);
        const py = hub.y + Math.sin(aMid) * Math.max(r0, r1);
        return Math.min(px - hw, bounds.width - (px + hw), py - hh, bounds.height - (py + hh));
      };
      da = trySign(1) >= trySign(-1) ? Math.PI : -Math.PI;
    }
    let angStep = Math.min(Math.abs(da), stepDist / Math.max(r0, r1));
    for (let k = 0; k < 4; k += 1) {
      const aNext = a0 + Math.sign(da) * angStep;
      const ux = Math.abs(Math.cos(aNext)), uy = Math.abs(Math.sin(aNext));
      const rClear = Math.min(ux > 1e-9 ? padX / ux : Infinity, uy > 1e-9 ? padY / uy : Infinity);
      const rNext = Math.max(rClear, r0 + ((r1 - r0) * angStep) / Math.max(1e-6, Math.abs(da)));
      moved = { x: hub.x + Math.cos(aNext) * rNext, y: hub.y + Math.sin(aNext) * rNext };
      if (Math.hypot(moved.x - base.x, moved.y - base.y) <= stepDist + 1e-6) break;
      angStep *= 0.55;
    }
    if (Math.hypot(moved.x - base.x, moved.y - base.y) > stepDist + 1e-6) {
      const mdx = moved.x - base.x, mdy = moved.y - base.y, md = Math.hypot(mdx, mdy);
      if (md > 1e-6) moved = { x: base.x + (mdx / md) * stepDist, y: base.y + (mdy / md) * stepDist };
    }
  }
  return moved;
}
