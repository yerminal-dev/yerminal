import type { OrbitDrag, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
const SPEED = 0.055, CORE = 66, MARGIN = 4, GAP = 4, MIN_SCALE = 0.6;
const RING_CAP = [8, 12, 16, 20, 24];
const RING_FACTOR = [1, 1.32, 0.58, 1.64, 0.36];
type NodeState = {
  node: OrbitNode; size: OrbitSize; ring?: number; slot?: number; angle: number; hasAngle: boolean;
  satParentId?: string; satAngle: number; returning: boolean; x?: number; y?: number;
};
type Entry = { id: string; x: number; y: number; hw: number; hh: number; fixed: boolean };
type LayoutInfo = { satellite: Map<string, boolean>; parent: Map<string, string>; ordered: string[]; rings: number[] };
export function createOrbitEngine(): OrbitEngine {
  let stage: OrbitSize = { width: 1200, height: 760 };
  let states = new Map<string, NodeState>();
  let scale = 1;
  let drag: OrbitDrag = null;
  let orbitPhase = 0;
  let preferSpring = false;
  const clamp = (v: number, min: number, max: number) => (min > max ? (min + max) / 2 : Math.max(min, Math.min(max, v)));
  function ringRadii(ring: number): { rx: number; ry: number } {
    const baseRx = Math.min(390, stage.width * 0.33), baseRy = Math.min(240, stage.height * 0.32);
    const factor = RING_FACTOR[Math.min(ring, RING_FACTOR.length - 1)] ?? 1;
    if (factor < 1) return { rx: baseRx * factor, ry: baseRy * factor };
    const maxRx = Math.max(baseRx * 0.5, stage.width / 2 - 120);
    const maxRy = Math.max(baseRy * 0.5, stage.height / 2 - 82);
    return { rx: Math.min(maxRx, baseRx * factor), ry: Math.min(maxRy, baseRy * factor) };
  }
  function baseScale(): number {
    if (states.size <= 8) return 1;
    let area = 0;
    for (const s of states.values()) area += Math.max(1, s.size.width * s.size.height);
    return Math.max(MIN_SCALE, Math.min(1, Math.sqrt((stage.width * stage.height * 0.45) / area)));
  }
  function gapAngle(raw: number[], fallback: number): number {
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
  function computeLayout(): LayoutInfo {
    const candidate = (id: string) => {
      const st = states.get(id), p = st?.node.parentId;
      return !!st?.node.satellite && !!p && p !== id && states.has(p);
    };
    const cycle = new Set<string>();
    for (const id of states.keys()) {
      const seen = new Set<string>();
      let cur = id;
      while (candidate(cur) && !seen.has(cur)) { seen.add(cur); cur = states.get(cur)?.node.parentId ?? ""; }
      if (seen.has(cur)) {
        let node: string | undefined = cur;
        const guard = new Set<string>();
        while (node && !guard.has(node)) { guard.add(node); cycle.add(node); node = states.get(node)?.node.parentId; }
      }
    }
    const satellite = new Map<string, boolean>(), parent = new Map<string, string>();
    for (const [id, st] of states) {
      const p = st.node.parentId, sat = candidate(id) && !cycle.has(id) && !!p && states.has(p);
      satellite.set(id, sat);
      if (sat && p) parent.set(id, p);
    }
    const depth = new Map<string, number>();
    const getDepth = (id: string): number => {
      const known = depth.get(id);
      if (known !== undefined) return known;
      const value = satellite.get(id) ? 1 + getDepth(parent.get(id) ?? "") : 0;
      depth.set(id, value);
      return value;
    };
    for (const id of states.keys()) getDepth(id);
    const ordered = [...states.keys()].sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0));
    return { satellite, parent, ordered, rings: [] };
  }
  function assignLayout(): LayoutInfo {
    const info = computeLayout();
    const usedRings = new Map<number, Set<number>>();
    for (const [id, sat] of info.satellite) {
      if (sat) continue;
      const st = states.get(id);
      if (!st) continue;
      let ring = st.ring;
      let slot = st.slot;
      let kept = false;
      if (ring !== undefined && slot !== undefined && ring >= 0 && ring < RING_CAP.length && slot >= 0 && slot < (RING_CAP[ring] ?? 0)) {
        const used = usedRings.get(ring) ?? new Set<number>();
        if (!used.has(slot)) { used.add(slot); usedRings.set(ring, used); kept = true; }
      }
      if (!kept) {
        let found = false;
        outer: for (let r = 0; r < RING_CAP.length; r++) {
          const used = usedRings.get(r) ?? new Set<number>();
          for (let s = 0; s < (RING_CAP[r] ?? 0); s++) {
            if (!used.has(s)) { used.add(s); usedRings.set(r, used); ring = r; slot = s; found = true; break outer; }
          }
        }
        if (!found) { ring = ring ?? 0; slot = slot ?? 0; }
      }
      if (ring === undefined || slot === undefined) continue;
      st.ring = ring; st.slot = slot;
      if (!st.hasAngle) {
        const angles: number[] = [];
        for (const [otherId, otherSat] of info.satellite) {
          if (otherSat || otherId === id) continue;
          const other = states.get(otherId);
          if (other?.ring === ring && other.hasAngle) angles.push(other.angle);
        }
        st.angle = gapAngle(angles, orbitPhase + 0.15 + ring * 0.2);
        st.hasAngle = true;
      }
    }
    for (const [id, sat] of info.satellite) {
      if (!sat) continue;
      const st = states.get(id);
      const p = info.parent.get(id);
      if (!st || !p || st.satParentId === p) continue;
      const angles: number[] = [];
      for (const [otherId, otherSat] of info.satellite) {
        if (!otherSat || otherId === id || info.parent.get(otherId) !== p) continue;
        const other = states.get(otherId);
        if (other?.satParentId === p) angles.push(other.satAngle);
      }
      st.satParentId = p;
      st.satAngle = gapAngle(angles, 0.55);
    }
    const rings = new Set<number>();
    for (const [id, sat] of info.satellite) if (!sat && states.get(id)?.ring !== undefined) rings.add(states.get(id)!.ring!);
    info.rings = [...rings].sort((a, b) => a - b);
    return info;
  }
  function offsetFor(parent: NodeState, child: NodeState): OrbitPoint {
    const gap = GAP * scale, needX = ((parent.size.width + child.size.width) * scale) / 2 + gap;
    const needY = ((parent.size.height + child.size.height) * scale) / 2 + gap;
    const dx = Math.cos(child.satAngle), dy = Math.sin(child.satAngle);
    const tx = Math.abs(dx) > 1e-6 ? needX / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? needY / Math.abs(dy) : Infinity;
    const dist = Math.min(tx, ty);
    return { x: dx * dist, y: dy * dist };
  }
  function clampToStage(x: number, y: number, hw: number, hh: number): OrbitPoint {
    return { x: clamp(x, hw + MARGIN, stage.width - hw - MARGIN), y: clamp(y, hh + MARGIN, stage.height - hh - MARGIN) };
  }

  function releaseDrag(released: OrbitDrag): void {
    if (!released) return;
    const st = states.get(released.id);
    if (!st) return;
    const info = assignLayout(), hw = (st.size.width * scale) / 2, hh = (st.size.height * scale) / 2;
    const point = clampToStage(released.point.x, released.point.y, hw, hh);
    st.x = point.x; st.y = point.y;
    if (info.satellite.get(released.id)) {
      const parent = states.get(info.parent.get(released.id) ?? "");
      if (parent?.x !== undefined && parent.y !== undefined) st.satAngle = Math.atan2(point.y - parent.y, point.x - parent.x);
    } else {
      const radii = ringRadii(st.ring ?? 0);
      st.angle = Math.atan2((point.y - stage.height / 2) / (radii.ry || 1), (point.x - stage.width / 2) / (radii.rx || 1));
      st.hasAngle = true;
    }
    st.returning = true;
  }
  function setNodes(nodes: readonly OrbitNode[]): void {
    const incoming = new Map<string, OrbitNode>(), order: string[] = [];
    for (const node of nodes) {
      if (incoming.has(node.id)) continue;
      incoming.set(node.id, { id: node.id, parentId: node.parentId, satellite: node.satellite, size: { width: node.size.width, height: node.size.height } });
      order.push(node.id);
    }
    let changed = false;
    for (const id of incoming.keys()) if (!states.has(id)) changed = true;
    for (const [id, st] of states) {
      const next = incoming.get(id);
      if (next && (st.node.parentId !== next.parentId || st.node.satellite !== next.satellite || st.size.width !== next.size.width || st.size.height !== next.size.height)) changed = true;
    }
    const nextStates = new Map<string, NodeState>();
    for (const [id, st] of states) {
      const next = incoming.get(id);
      if (!next) continue;
      st.node = next; st.size = next.size; nextStates.set(id, st);
    }
    for (const id of order) {
      const node = incoming.get(id);
      if (!nextStates.has(id) && node) nextStates.set(id, { node, size: node.size, angle: 0, hasAngle: false, satAngle: 0, returning: false });
    }
    states = nextStates;
    if (drag && !states.has(drag.id)) drag = null;
    if (states.size === 0) scale = 1;
    else if (changed) scale = Math.min(scale, baseScale());
    if (changed) preferSpring = false;
  }
  function setStage(size: OrbitSize): void {
    const width = Number.isFinite(size.width) ? Math.max(0, size.width) : 1200, height = Number.isFinite(size.height) ? Math.max(0, size.height) : 760;
    if (width === stage.width && height === stage.height) return;
    stage = { width, height };
    scale = baseScale();
    preferSpring = false;
  }
  function setDrag(next: OrbitDrag): void {
    if (drag && (!next || next.id !== drag.id)) { const released = drag; drag = null; releaseDrag(released); }
    if (!next) { drag = null; return; }
    if (!states.has(next.id)) { drag = null; return; }
    const st = states.get(next.id);
    if (st) st.returning = false;
    drag = { id: next.id, point: { x: next.point.x, y: next.point.y } };
  }
  function freeAt(x: number, y: number, hw: number, hh: number, placed: Entry[], gap: number): boolean {
    if (x - hw < MARGIN || x + hw > stage.width - MARGIN || y - hh < MARGIN || y + hh > stage.height - MARGIN) return false;
    if (Math.abs(x - stage.width / 2) < hw + CORE && Math.abs(y - stage.height / 2) < hh + CORE) return false;
    for (const o of placed) if (Math.abs(x - o.x) < hw + o.hw + gap && Math.abs(y - o.y) < hh + o.hh + gap) return false;
    return true;
  }
  function freeSpot(prefX: number, prefY: number, hw: number, hh: number, placed: Entry[], gap: number): OrbitPoint {
    const base = clampToStage(prefX, prefY, hw, hh);
    if (freeAt(base.x, base.y, hw, hh, placed, gap)) return base;
    const step = 8;
    const maxR = Math.ceil(Math.max(stage.width, stage.height) / step) + 2;
    for (let r = 1; r <= maxR; r++) {
      for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) {
        const x = base.x + dx * step; const y = base.y + dy * step;
        if (freeAt(x, y, hw, hh, placed, gap)) return { x, y };
      }
      for (let dy = -r + 1; dy < r; dy++) for (const dx of [-r, r]) {
        const x = base.x + dx * step; const y = base.y + dy * step;
        if (freeAt(x, y, hw, hh, placed, gap)) return { x, y };
      }
    }
    return base;
  }
  function solveAtScale(base: Map<string, OrbitPoint>, scaleValue: number, maxIter: number): Entry[] {
    const entries: Entry[] = [];
    for (const [id, st] of states) {
      const p = base.get(id) ?? { x: stage.width / 2, y: stage.height / 2 };
      entries.push({ id, x: p.x, y: p.y, hw: Math.max(0, (st.size.width * scaleValue) / 2), hh: Math.max(0, (st.size.height * scaleValue) / 2), fixed: drag?.id === id });
    }
    if (drag) {
      const dragged = entries.find((e) => e.id === drag?.id);
      if (dragged) { const p = clampToStage(drag.point.x, drag.point.y, dragged.hw, dragged.hh); dragged.x = p.x; dragged.y = p.y; }
    }
    const gap = GAP * scaleValue;
    const cx = stage.width / 2;
    const cy = stage.height / 2;
    for (let iter = 0; iter < maxIter; iter++) {
      let changed = false;
      for (let i = 0; i < entries.length; i++) {
        const a = entries[i];
        if (!a) continue;
        for (let j = i + 1; j < entries.length; j++) {
          const b = entries[j];
          if (!b || (a.fixed && b.fixed)) continue;
          const dx = b.x - a.x; const dy = b.y - a.y;
          const ox = a.hw + b.hw + gap - Math.abs(dx);
          if (ox <= 0) continue;
          const oy = a.hh + b.hh + gap - Math.abs(dy);
          if (oy <= 0) continue;
          changed = true;
          if (ox < oy) {
            const push = (dx >= 0 ? 1 : -1) * ox;
            if (a.fixed) b.x += push; else if (b.fixed) a.x -= push; else { a.x -= push / 2; b.x += push / 2; }
          } else {
            const push = (dy >= 0 ? 1 : -1) * oy;
            if (a.fixed) b.y += push; else if (b.fixed) a.y -= push; else { a.y -= push / 2; b.y += push / 2; }
          }
        }
      }
      for (const e of entries) {
        if (!e.fixed) {
          const dx = e.x - cx; const dy = e.y - cy;
          const ox = CORE + e.hw - Math.abs(dx); const oy = CORE + e.hh - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            changed = true;
            if (ox < oy) e.x += ox * (dx >= 0 ? 1 : -1); else e.y += oy * (dy >= 0 ? 1 : -1);
          }
        }
        const nx = clamp(e.x, e.hw + MARGIN, stage.width - e.hw - MARGIN);
        const ny = clamp(e.y, e.hh + MARGIN, stage.height - e.hh - MARGIN);
        if (Math.abs(nx - e.x) > 1e-6 || Math.abs(ny - e.y) > 1e-6) { changed = true; e.x = nx; e.y = ny; }
      }
      if (!changed) break;
    }
    return entries;
  }
  function hasConflict(entries: Entry[]): boolean {
    const eps = 1e-3;
    const cx = stage.width / 2;
    const cy = stage.height / 2;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (!a) continue;
      if (a.x - a.hw < -eps || a.x + a.hw > stage.width + eps || a.y - a.hh < -eps || a.y + a.hh > stage.height + eps) return true;
      if (!a.fixed && Math.abs(a.x - cx) < a.hw + CORE - eps && Math.abs(a.y - cy) < a.hh + CORE - eps) return true;
      for (let j = i + 1; j < entries.length; j++) {
        const b = entries[j];
        if (b && Math.abs(b.x - a.x) < a.hw + b.hw - eps && Math.abs(b.y - a.y) < a.hh + b.hh - eps) return true;
      }
    }
    return false;
  }
  function solveWithScale(base: Map<string, OrbitPoint>, maxIter: number): Entry[] | null {
    let value = scale;
    for (let attempt = 0; attempt < 12; attempt++) {
      const entries = solveAtScale(base, value, value <= MIN_SCALE + 1e-6 ? 240 : maxIter);
      if (!hasConflict(entries)) { scale = value; return entries; }
      const next = Math.max(MIN_SCALE, value * 0.92);
      if (next === value) return null;
      value = next;
    }
    return null;
  }
  function step(dt: number, options: { moving: boolean; speed: OrbitSpeed }): OrbitFrame {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0, info = assignLayout();
    const canMove = options.moving && !drag && safeDt > 0;
    if (canMove) {
      orbitPhase += SPEED * options.speed * safeDt;
      for (const [id, sat] of info.satellite) {
        const st = states.get(id);
        if (!sat && st && !st.returning) st.angle += SPEED * options.speed * safeDt;
      }
    }
    const alphaFor = (base: number) => 1 - Math.pow(1 - base, safeDt * 60);
    const gap = GAP * scale, placed: Entry[] = [], candidate = new Map<string, OrbitPoint>();
    for (const id of info.ordered) {
      const st = states.get(id);
      if (!st) continue;
      const hw = Math.max(0, (st.size.width * scale) / 2), hh = Math.max(0, (st.size.height * scale) / 2);
      let tx = stage.width / 2, ty = stage.height / 2;
      if (info.satellite.get(id)) {
        const pId = info.parent.get(id);
        const parent = pId ? states.get(pId) : undefined;
        const pos = pId ? candidate.get(pId) : undefined;
        if (!parent || !pos) continue;
        const offset = offsetFor(parent, st);
        tx = pos.x + offset.x; ty = pos.y + offset.y;
      } else {
        const radii = ringRadii(st.ring ?? 0);
        tx = stage.width / 2 + radii.rx * Math.cos(st.angle);
        ty = stage.height / 2 + radii.ry * Math.sin(st.angle);
      }
      let point: OrbitPoint;
      if (drag?.id === id) point = clampToStage(drag.point.x, drag.point.y, hw, hh);
      else if (st.x === undefined || st.y === undefined) point = freeSpot(tx, ty, hw, hh, placed, gap);
      else if (st.returning) {
        let x = st.x; let y = st.y;
        if (canMove) {
          const alpha = alphaFor(info.satellite.get(id) ? 0.16 : 0.14);
          x += (tx - x) * alpha; y += (ty - y) * alpha;
          if (Math.hypot(tx - x, ty - y) < 1.5) { x = tx; y = ty; st.returning = false; }
        }
        point = { x, y };
      } else point = { x: tx, y: ty };
      candidate.set(id, point);
      placed.push({ id, x: point.x, y: point.y, hw, hh, fixed: false });
    }
    let result: Entry[] | null = null;
    if (!preferSpring) {
      result = solveWithScale(candidate, 80);
      if (!result) preferSpring = true;
    }
    if (!result) {
      const spring = canMove ? Math.min(0.35, alphaFor(0.08)) : 0;
      for (const mult of [1, 0.5, 0.25, 0]) {
        const base = new Map<string, OrbitPoint>();
        for (const id of info.ordered) {
          const st = states.get(id);
          if (!st) continue;
          const existing = st.x !== undefined && st.y !== undefined;
          if (drag?.id === id || !existing) { base.set(id, candidate.get(id) ?? { x: stage.width / 2, y: stage.height / 2 }); continue; }
          if (st.returning && mult > 0) { base.set(id, candidate.get(id) ?? { x: st.x ?? 0, y: st.y ?? 0 }); continue; }
          let dx = stage.width / 2, dy = stage.height / 2;
          if (info.satellite.get(id)) {
            const pId = info.parent.get(id), parent = pId ? states.get(pId) : undefined, pos = pId ? base.get(pId) : undefined;
            if (parent && pos) { const offset = offsetFor(parent, st); dx = pos.x + offset.x; dy = pos.y + offset.y; }
          } else {
            const radii = ringRadii(st.ring ?? 0);
            dx = stage.width / 2 + radii.rx * Math.cos(st.angle);
            dy = stage.height / 2 + radii.ry * Math.sin(st.angle);
          }
          const oldX = st.x ?? dx, oldY = st.y ?? dy, alpha = st.returning ? 0 : spring * mult;
          base.set(id, { x: oldX + (dx - oldX) * alpha, y: oldY + (dy - oldY) * alpha });
        }
        result = solveWithScale(base, 160);
        if (result) break;
      }
    }
    if (!result) result = solveAtScale(candidate, scale, 240);
    const points: Record<string, OrbitPoint> = {};
    for (const e of result) {
      points[e.id] = { x: e.x, y: e.y };
      const st = states.get(e.id);
      if (st) { st.x = e.x; st.y = e.y; }
    }
    return { points, scale, core: { x: stage.width / 2, y: stage.height / 2 }, rings: info.rings.map((ring) => ringRadii(ring)) };
  }
  function settling(): boolean { return [...states.values()].some((st) => st.returning); }
  return { setNodes, setStage, setDrag, step, settling };
}
