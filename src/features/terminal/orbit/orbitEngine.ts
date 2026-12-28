import type { OrbitDrag, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
const SPEED = 0.055, CORE = 66, MARGIN = 4, GAP = 4, MIN_SCALE = 0.6, MAX_STEP = 3, CTRL_W = 336, CTRL_H = 60;
const RING_CAP = [8, 12, 16, 20, 24], RING_FACTOR = [1, 1.32, 0.58, 1.64, 0.36];
type NodeState = { node: OrbitNode; size: OrbitSize; ring?: number; slot?: number; angle: number; hasAngle: boolean; satParentId?: string; satAngle: number; returning: boolean; x?: number; y?: number; prevTx?: number; prevTy?: number; restTarget?: OrbitPoint };
type Entry = { id: string; x: number; y: number; hw: number; hh: number; fixed: boolean; anchor?: boolean };
type LayoutInfo = { satellite: Map<string, boolean>; parent: Map<string, string>; ordered: string[]; rings: number[] };
type Fit = { compact: boolean; scale: number; content: OrbitSize };
export function createOrbitEngine(): OrbitEngine {
  let stage: OrbitSize = { width: 1200, height: 760 };
  let states = new Map<string, NodeState>();
  let scale = 1, drag: OrbitDrag = null, orbitPhase = 0, fit: Fit | null = null;
  let content: OrbitSize = { ...stage };
  const clamp = (v: number, min: number, max: number) => (min > max ? (min + max) / 2 : Math.max(min, Math.min(max, v))); const alphaFor = (base: number, dt: number) => 1 - Math.pow(1 - base, dt * 60);
  function satRef(): OrbitSize | null { for (const st of states.values()) if (st.node.satellite) return st.size; return null; }
  function effSize(st: NodeState, compact: boolean, ref: OrbitSize | null): OrbitSize { return !compact || st.node.satellite ? st.size : (ref ?? { width: 164, height: 103 }); }
  function ringRadii(ring: number, area: OrbitSize, scaleValue: number): { rx: number; ry: number } {
    const baseRx = Math.min(390, area.width * 0.33), baseRy = Math.min(240, area.height * 0.32), factor = RING_FACTOR[Math.min(ring, RING_FACTOR.length - 1)] ?? 1;
    if (factor < 1) return { rx: baseRx * factor, ry: baseRy * factor };
    const maxRx = Math.max(baseRx, area.width / 2 - 112 * scaleValue - MARGIN), maxRy = Math.max(baseRy, area.height / 2 - 73 * scaleValue - MARGIN);
    return { rx: Math.min(maxRx, baseRx * factor), ry: Math.min(maxRy, baseRy * factor) };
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
    const candidate = (id: string) => { const st = states.get(id), p = st?.node.parentId; return !!st?.node.satellite && !!p && p !== id && states.has(p); };
    const cycle = new Set<string>();
    for (const id of states.keys()) {
      const seen = new Set<string>(); let cur = id;
      while (candidate(cur) && !seen.has(cur)) { seen.add(cur); cur = states.get(cur)?.node.parentId ?? ""; }
      if (seen.has(cur)) {
        let node: string | undefined = cur; const guard = new Set<string>();
        while (node && !guard.has(node)) { guard.add(node); cycle.add(node); node = states.get(node)?.node.parentId; }
      }
    }
    const satellite = new Map<string, boolean>(), parent = new Map<string, string>();
    for (const [id, st] of states) {
      const p = st.node.parentId, sat = candidate(id) && !cycle.has(id) && !!p && states.has(p);
      satellite.set(id, sat); if (sat && p) parent.set(id, p);
    }
    const depth = new Map<string, number>();
    const getDepth = (id: string): number => {
      const known = depth.get(id); if (known !== undefined) return known;
      const value = satellite.get(id) ? 1 + getDepth(parent.get(id) ?? "") : 0;
      depth.set(id, value); return value;
    };
    for (const id of states.keys()) getDepth(id);
    const ordered = [...states.keys()].sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0));
    return { satellite, parent, ordered, rings: [] };
  }
  function assignLayout(): LayoutInfo {
    const info = computeLayout(), usedRings = new Map<number, Set<number>>();
    for (const [id, sat] of info.satellite) {
      if (sat) continue;
      const st = states.get(id);
      if (!st) continue;
      let ring = st.ring, slot = st.slot, kept = false;
      if (ring !== undefined && slot !== undefined && ring >= 0 && ring < RING_CAP.length && slot >= 0 && slot < (RING_CAP[ring] ?? 0)) {
        const used = usedRings.get(ring) ?? new Set<number>();
        if (!used.has(slot)) { used.add(slot); usedRings.set(ring, used); kept = true; }
      }
      if (!kept) {
        let found = false;
        outer: for (let r = 0; r < RING_CAP.length; r++) {
          const used = usedRings.get(r) ?? new Set<number>();
          for (let s = 0; s < (RING_CAP[r] ?? 0); s++) if (!used.has(s)) { used.add(s); usedRings.set(r, used); ring = r; slot = s; found = true; break outer; }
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
        st.angle = gapAngle(angles, orbitPhase + 0.15 + ring * 0.2); st.hasAngle = true;
      }
    }
    for (const [id, sat] of info.satellite) {
      if (!sat) continue;
      const st = states.get(id), p = info.parent.get(id);
      if (!st || !p || st.satParentId === p) continue;
      const angles: number[] = [];
      for (const [otherId, otherSat] of info.satellite) {
        if (!otherSat || otherId === id || info.parent.get(otherId) !== p) continue;
        const other = states.get(otherId);
        if (other?.satParentId === p) angles.push(other.satAngle);
      }
      st.satParentId = p; st.satAngle = gapAngle(angles, 0.55);
    }
    const rings = new Set<number>();
    for (const [id, sat] of info.satellite) if (!sat && states.get(id)?.ring !== undefined) rings.add(states.get(id)!.ring!);
    info.rings = [...rings].sort((a, b) => a - b);
    return info;
  }
  function offsetFor(parent: NodeState, child: NodeState, compact: boolean, scaleValue: number, ref: OrbitSize | null): OrbitPoint {
    const ps = effSize(parent, compact, ref), cs = effSize(child, compact, ref), gap = GAP * scaleValue;
    const needX = ((ps.width + cs.width) * scaleValue) / 2 + gap, needY = ((ps.height + cs.height) * scaleValue) / 2 + gap;
    const dx = Math.cos(child.satAngle), dy = Math.sin(child.satAngle);
    const tx = Math.abs(dx) > 1e-6 ? needX / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? needY / Math.abs(dy) : Infinity;
    const dist = Math.min(tx, ty);
    return { x: dx * dist, y: dy * dist };
  }
  function targetsFor(info: LayoutInfo, compact: boolean, scaleValue: number, area: OrbitSize, ref: OrbitSize | null, phase = 0): Map<string, OrbitPoint> {
    const targets = new Map<string, OrbitPoint>();
    for (const id of info.ordered) {
      const st = states.get(id);
      if (!st) continue;
      let tx: number, ty: number;
      if (st.restTarget) {
        tx = st.restTarget.x; ty = st.restTarget.y;
      } else if (info.satellite.get(id)) {
        const pId = info.parent.get(id), parent = pId ? states.get(pId) : undefined, pos = pId ? targets.get(pId) : undefined;
        if (!parent || !pos) continue;
        const offset = offsetFor(parent, st, compact, scaleValue, ref);
        tx = pos.x + offset.x; ty = pos.y + offset.y;
      } else {
        const radii = ringRadii(st.ring ?? 0, area, scaleValue);
        tx = area.width / 2 + radii.rx * Math.cos(st.angle + phase);
        ty = area.height / 2 + radii.ry * Math.sin(st.angle + phase);
      }
      const size = effSize(st, compact, ref), hw = (size.width * scaleValue) / 2, hh = (size.height * scaleValue) / 2;
      const needR = CTRL_W + MARGIN - (tx - hw), needD = CTRL_H + MARGIN - (ty - hh);
      if (needR > 0 && needD > 0) {
        if (tx + needR <= area.width - hw - MARGIN && (needR <= needD || ty + needD > area.height - hh - MARGIN)) tx += needR; else ty += needD;
      }
      targets.set(id, { x: tx, y: ty });
    }
    return targets;
  }
  function clampToBounds(x: number, y: number, hw: number, hh: number, bounds: OrbitSize): OrbitPoint { return { x: clamp(x, hw + MARGIN, bounds.width - hw - MARGIN), y: clamp(y, hh + MARGIN, bounds.height - hh - MARGIN) }; }
  function freeAt(x: number, y: number, hw: number, hh: number, placed: Entry[], gap: number, area: OrbitSize, bounds: OrbitSize): boolean {
    if (x - hw < MARGIN || x + hw > bounds.width - MARGIN || y - hh < MARGIN || y + hh > bounds.height - MARGIN) return false;
    if (Math.abs(x - area.width / 2) < hw + CORE && Math.abs(y - area.height / 2) < hh + CORE) return false;
    if (x - hw < CTRL_W + MARGIN && y - hh < CTRL_H + MARGIN) return false;
    return !placed.some((o) => Math.abs(x - o.x) < hw + o.hw + gap && Math.abs(y - o.y) < hh + o.hh + gap);
  }
  function freeSpot(prefX: number, prefY: number, hw: number, hh: number, placed: Entry[], gap: number, area: OrbitSize, bounds: OrbitSize): OrbitPoint {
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
  function solveAtScale(base: Map<string, OrbitPoint>, scaleValue: number, area: OrbitSize, bounds: OrbitSize, compact: boolean, ref: OrbitSize | null, allowDrag: boolean, maxIter: number): Entry[] {
    const entries: Entry[] = [], gap = GAP * scaleValue;
    for (const [id, st] of states) {
      const p = base.get(id) ?? { x: area.width / 2, y: area.height / 2 }, size = effSize(st, compact, ref);
      entries.push({ id, x: p.x, y: p.y, hw: Math.max(0, (size.width * scaleValue) / 2), hh: Math.max(0, (size.height * scaleValue) / 2), fixed: Boolean(allowDrag && drag?.id === id), anchor: Boolean(allowDrag && states.get(id)?.returning) });
    }
    if (allowDrag && drag) {
      const dragged = entries.find((e) => e.id === drag?.id);
      if (dragged) { const p = clampToBounds(drag.point.x, drag.point.y, dragged.hw, dragged.hh, bounds); dragged.x = p.x; dragged.y = p.y; }
    }
    const cx = area.width / 2, cy = area.height / 2;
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
          const aFixed = a.fixed || Boolean(a.anchor && !b.anchor), bFixed = b.fixed || Boolean(b.anchor && !a.anchor);
          if (aFixed && bFixed) continue;
          if (ox < oy) {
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
        const nx = clamp(e.x, e.hw + MARGIN, bounds.width - e.hw - MARGIN), ny = clamp(e.y, e.hh + MARGIN, bounds.height - e.hh - MARGIN);
        if (Math.abs(nx - e.x) > 1e-6 || Math.abs(ny - e.y) > 1e-6) { changed = true; e.x = nx; e.y = ny; }
      }
      if (!changed) break;
    }
    return entries;
  }
  function hasConflict(entries: Entry[], area: OrbitSize, bounds: OrbitSize): boolean {
    const eps = 0.01, cx = area.width / 2, cy = area.height / 2;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (!a) continue;
      if (a.x - a.hw < -eps || a.x + a.hw > bounds.width + eps || a.y - a.hh < -eps || a.y + a.hh > bounds.height + eps) return true;
      if (!a.fixed && Math.abs(a.x - cx) < a.hw + CORE - eps && Math.abs(a.y - cy) < a.hh + CORE - eps) return true;
      if (a.x - a.hw < CTRL_W + MARGIN - eps && a.y - a.hh < CTRL_H + MARGIN - eps) return true;
      for (let j = i + 1; j < entries.length; j++) if (entries[j] && Math.abs(entries[j]!.x - a.x) < a.hw + entries[j]!.hw - eps && Math.abs(entries[j]!.y - a.y) < a.hh + entries[j]!.hh - eps) return true;
    }
    return false;
  }
  function baseScale(compact: boolean, ref: OrbitSize | null, area: OrbitSize): number {
    if (states.size <= 8) return 1;
    let total = 0;
    for (const st of states.values()) { const s = effSize(st, compact, ref); total += Math.max(1, s.width * s.height); }
    return Math.max(MIN_SCALE, Math.min(1, Math.sqrt((area.width * area.height * 0.3) / total)));
  }
  function probe(compact: boolean, scaleValue: number, target: OrbitSize, info: LayoutInfo, ref: OrbitSize | null): boolean {
    for (let i = 0; i < 32; i++) {
      const base = targetsFor(info, compact, scaleValue, target, ref, (i * Math.PI * 2) / 32);
      if (hasConflict(solveAtScale(base, scaleValue, target, target, compact, ref, false, 220), target, target)) return false;
    }
    return true;
  }
  function computeFit(info: LayoutInfo): Fit {
    const ref = satRef();
    let s = baseScale(false, ref, stage);
    while (s >= MIN_SCALE - 1e-6) {
      const clamped = Math.max(MIN_SCALE, s);
      if (probe(false, clamped, stage, info, ref)) return { compact: false, scale: clamped, content: { ...stage } };
      const next = Math.max(MIN_SCALE, s * 0.92);
      if (Math.abs(next - s) < 1e-6) break;
      s = next;
    }
    if (probe(true, MIN_SCALE, stage, info, ref)) return { compact: true, scale: MIN_SCALE, content: { ...stage } };
    let total = 0;
    for (const st of states.values()) { const sz = effSize(st, true, ref); total += (sz.width * MIN_SCALE + GAP) * (sz.height * MIN_SCALE + GAP); }
    let k = Math.max(1.05, Math.sqrt((total + 4 * CORE * CORE) / 0.45 / Math.max(1, stage.width * stage.height)));
    for (let attempt = 0; attempt < 14; attempt++) {
      const c = { width: stage.width * k, height: stage.height * k };
      if (probe(true, MIN_SCALE, c, info, ref)) return { compact: true, scale: MIN_SCALE, content: c };
      k *= 1.12;
    }
    return { compact: true, scale: MIN_SCALE, content: { width: stage.width * k, height: stage.height * k } };
  }
  function releaseDrag(released: OrbitDrag): void {
    if (!released) return;
    const st = states.get(released.id);
    if (!st) return;
    const info = assignLayout(), ref = satRef(), compact = fit?.compact ?? false, size = effSize(st, compact, ref);
    const hw = (size.width * scale) / 2, hh = (size.height * scale) / 2, point = clampToBounds(released.point.x, released.point.y, hw, hh, content), gap = GAP * scale;
    st.x = point.x; st.y = point.y;
    const satellite = info.satellite.get(released.id), parent = satellite ? states.get(info.parent.get(released.id) ?? "") : undefined;
    const radii = ringRadii(st.ring ?? 0, content, scale);
    const baseAngle = satellite ? (parent?.x !== undefined && parent.y !== undefined ? Math.atan2(point.y - parent.y, point.x - parent.x) : st.satAngle) : Math.atan2((point.y - content.height / 2) / (radii.ry || 1), (point.x - content.width / 2) / (radii.rx || 1));
    const freeTargetAt = (angle: number): OrbitPoint | null => {
      if (satellite) st.satAngle = angle; else st.angle = angle;
      const targets = targetsFor(info, compact, scale, content, ref), target = targets.get(released.id);
      if (!target) return null;
      const placed: Entry[] = [];
      for (const [id, other] of states) {
        if (id === released.id) continue;
        const otherSize = effSize(other, compact, ref), hwOther = (otherSize.width * scale) / 2, hhOther = (otherSize.height * scale) / 2, otherTarget = targets.get(id);
        if (otherTarget) placed.push({ id, x: otherTarget.x, y: otherTarget.y, hw: hwOther, hh: hhOther, fixed: false });
        if (other.x !== undefined && other.y !== undefined) placed.push({ id, x: other.x, y: other.y, hw: hwOther, hh: hhOther, fixed: false });
      }
      return freeAt(target.x, target.y, hw, hh, placed, gap, content, content) ? target : null;
    };
    st.restTarget = undefined;
    if (freeTargetAt(baseAngle)) { if (satellite) st.satAngle = baseAngle; else { st.angle = baseAngle; st.hasAngle = true; } }
    else st.restTarget = freeSpot(point.x, point.y, hw, hh, [], gap, content, content);
    st.returning = true;
  }
  function setNodes(nodes: readonly OrbitNode[]): void {
    const incoming = new Map<string, OrbitNode>(), order: string[] = [];
    for (const node of nodes) { if (incoming.has(node.id)) continue; incoming.set(node.id, { id: node.id, parentId: node.parentId, satellite: node.satellite, size: { width: node.size.width, height: node.size.height } }); order.push(node.id); }
    let changed = states.size !== incoming.size;
    for (const id of incoming.keys()) if (!states.has(id)) changed = true;
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) { changed = true; continue; } if (st.node.parentId !== next.parentId || st.node.satellite !== next.satellite || st.size.width !== next.size.width || st.size.height !== next.size.height) changed = true; }
    const nextStates = new Map<string, NodeState>();
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) continue; st.node = next; st.size = next.size; nextStates.set(id, st); }
    for (const id of order) { const node = incoming.get(id); if (!nextStates.has(id) && node) nextStates.set(id, { node, size: node.size, angle: 0, hasAngle: false, satAngle: 0, returning: false }); }
    states = nextStates;
    if (drag && !states.has(drag.id)) drag = null;
    if (states.size === 0) scale = 1;
    if (changed) { fit = null; for (const st of states.values()) st.restTarget = undefined; }
  }
  function setStage(size: OrbitSize): void { const width = Number.isFinite(size.width) ? Math.max(0, size.width) : 1200, height = Number.isFinite(size.height) ? Math.max(0, size.height) : 760; if (width !== stage.width || height !== stage.height) { stage = { width, height }; content = { width, height }; fit = null; } }
  function setDrag(next: OrbitDrag): void {
    if (drag && (!next || next.id !== drag.id)) { const released = drag; drag = null; releaseDrag(released); }
    if (!next) { drag = null; return; }
    if (!states.has(next.id)) { drag = null; return; }
    const st = states.get(next.id); if (st) { st.returning = false; st.restTarget = undefined; }
    drag = { id: next.id, point: { x: next.point.x, y: next.point.y } };
  }
  function limitMove(oldX: number, oldY: number, x: number, y: number, maxMove: number): OrbitPoint {
    const dx = x - oldX, dy = y - oldY, dist = Math.hypot(dx, dy);
    return dist <= maxMove || dist < 1e-6 ? { x, y } : { x: oldX + (dx / dist) * maxMove, y: oldY + (dy / dist) * maxMove };
  }
  function step(dt: number, options: { moving: boolean; speed: OrbitSpeed }): OrbitFrame {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0, info = assignLayout();
    if (!fit) fit = computeFit(info);
    const active = fit, ref = satRef();
    if (scale > active.scale) scale = active.scale;
    else if (scale < active.scale && safeDt > 0) {
      scale += (active.scale - scale) * alphaFor(0.08, safeDt);
      if (Math.abs(active.scale - scale) < 0.002) scale = active.scale;
    }
    const layoutArea = active.content;
    if (content.width < layoutArea.width || content.height < layoutArea.height) content = { ...layoutArea };
    const bounds = layoutArea;
    if (options.moving && !drag && safeDt > 0) {
      orbitPhase += SPEED * options.speed * safeDt;
      for (const [id, sat] of info.satellite) { const st = states.get(id); if (!sat && st && !st.returning) st.angle += SPEED * options.speed * safeDt; }
    }
    const targets = targetsFor(info, active.compact, scale, layoutArea, ref);
    const proposed = new Map<string, OrbitPoint>(), placed: Entry[] = [];
    const maxMove = MAX_STEP * Math.max(1, safeDt * 60);
    for (const id of info.ordered) {
      const st = states.get(id);
      if (!st) continue;
      const size = effSize(st, active.compact, ref), hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
      const target = targets.get(id) ?? { x: layoutArea.width / 2, y: layoutArea.height / 2 };
      let point: OrbitPoint;
      if (drag?.id === id) point = clampToBounds(drag.point.x, drag.point.y, hw, hh, bounds);
      else if (st.x === undefined || st.y === undefined) point = freeSpot(target.x, target.y, hw, hh, placed, GAP * scale, layoutArea, bounds);
      else if (st.returning) {
        if (safeDt > 0) {
          const alpha = alphaFor(info.satellite.get(id) ? 0.16 : 0.14, safeDt);
          let x = st.x + (target.x - st.x) * alpha, y = st.y + (target.y - st.y) * alpha;
          if (Math.hypot(target.x - x, target.y - y) < 1.5) { x = target.x; y = target.y; }
          point = limitMove(st.x, st.y, x, y, maxMove);
        } else point = { x: st.x, y: st.y };
      } else {
        const corr = alphaFor(0.12, safeDt);
        const track = st.prevTx !== undefined && st.prevTy !== undefined;
        const x = track ? target.x + (st.x - st.prevTx!) * (1 - corr) : st.x + (target.x - st.x) * corr;
        const y = track ? target.y + (st.y - st.prevTy!) * (1 - corr) : st.y + (target.y - st.y) * corr;
        point = safeDt > 0 ? limitMove(st.x, st.y, x, y, maxMove) : { x, y };
      }
      proposed.set(id, point);
      placed.push({ id, x: point.x, y: point.y, hw, hh, fixed: false });
    }
    let entries = solveAtScale(proposed, scale, layoutArea, bounds, active.compact, ref, true, 160);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(new Map(entries.map((e) => [e.id, { x: e.x, y: e.y }])), scale, layoutArea, bounds, active.compact, ref, true, 400);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(targets, scale, layoutArea, bounds, active.compact, ref, true, 500);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(new Map(entries.map((e) => [e.id, { x: e.x, y: e.y }])), scale, layoutArea, bounds, active.compact, ref, true, 1500);
    const points: Record<string, OrbitPoint> = {}, hasReturning = [...states.values()].some((st) => st.returning);
    for (const e of entries) {
      const st = states.get(e.id); if (!st) continue;
      const target = targets.get(e.id); let x = e.x, y = e.y;
      if (hasReturning && drag?.id !== e.id && !st.returning && st.x !== undefined && st.y !== undefined && safeDt > 0) { const limited = limitMove(st.x, st.y, x, y, maxMove); x = limited.x; y = limited.y; }
      st.x = x; st.y = y; if (target) { st.prevTx = target.x; st.prevTy = target.y; } points[e.id] = { x, y };
    }
    let anyConflict = false;
    for (let i = 0; i < entries.length && !anyConflict; i += 1) for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!, b = entries[j]!, pa = points[a.id], pb = points[b.id];
      if (pa && pb && Math.abs(pa.x - pb.x) < a.hw + b.hw - 0.01 && Math.abs(pa.y - pb.y) < a.hh + b.hh - 0.01) { anyConflict = true; break; }
    }
    for (const e of entries) { const st = states.get(e.id); if (!st || !st.returning) continue; const target = targets.get(e.id), p = points[e.id]; if (!anyConflict && (!target || (p && Math.hypot(target.x - p.x, target.y - p.y) < 1.5))) st.returning = false; }
    if (layoutArea.width < content.width || layoutArea.height < content.height) {
      let inside = true;
      for (const e of entries) {
        const st = states.get(e.id);
        if (!st) continue;
        const size = effSize(st, active.compact, ref), hw = (size.width * scale) / 2, hh = (size.height * scale) / 2, p = points[e.id];
        if (p && (p.x - hw < -0.01 || p.x + hw > layoutArea.width + 0.01 || p.y - hh < -0.01 || p.y + hh > layoutArea.height + 0.01)) inside = false;
      }
      if (inside) content = { ...layoutArea };
    }
    return { points, scale, core: { x: layoutArea.width / 2, y: layoutArea.height / 2 }, rings: info.rings.map((ring) => ringRadii(ring, layoutArea, scale)), compact: active.compact, content: { ...content } };
  }
  function settling(): boolean {
    if ([...states.values()].some((st) => st.returning)) return true; const active = fit ?? (fit = computeFit(assignLayout())); return Math.abs(scale - active.scale) > 0.002 || content.width > active.content.width + 0.5 || content.height > active.content.height + 0.5;
  }
  return { setNodes, setStage, setDrag, step, settling };
}
