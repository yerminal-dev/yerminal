import type { OrbitDrag, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
import { alphaFor, clampToBounds, CTRL_H, CTRL_W, Entry, freeAt, freeSpot, GAP, hasConflict, MAX_STEP, MARGIN, MIN_SCALE, ringRadii, solveEntries, SPEED } from "./orbitEngineGeom";
import { assignLayout as assignLayoutInfo, type LayoutInfo, type LayoutRuntime, type NodeState } from "./orbitEngineLayout";
import { growFitSearch, limitMove, type Fit } from "./orbitEngineFit";
import { createHubRuntime, isHubSettling, stepHubScene } from "./orbitEngineHubMotion";

export function createOrbitEngine(): OrbitEngine {
  let stage: OrbitSize = { width: 1200, height: 760 };
  let states = new Map<string, NodeState>();
  let scale = 1, drag: OrbitDrag = null, orbitPhase = 0, fit: Fit | null = null;
  let content: OrbitSize = { ...stage };
  const layoutRuntime: LayoutRuntime = { groupOrder: [] };
  const hubRuntime = createHubRuntime();
  let needsNoHubStep = false;

  function satRef(): OrbitSize | null {
    for (const st of states.values()) if (st.node.satellite) return st.size;
    return null;
  }

  function effSize(st: NodeState, compact: boolean, ref: OrbitSize | null): OrbitSize {
    return !compact || st.node.satellite ? st.size : (ref ?? { width: 164, height: 103 });
  }

  function assignLayout(): LayoutInfo {
    return assignLayoutInfo(states, orbitPhase, layoutRuntime);
  }

  function offsetFor(parent: NodeState, child: NodeState, compact: boolean, scaleValue: number, ref: OrbitSize | null): OrbitPoint {
    const ps = effSize(parent, compact, ref), cs = effSize(child, compact, ref), gap = GAP * scaleValue;
    const needX = ((ps.width + cs.width) * scaleValue) / 2 + gap, needY = ((ps.height + cs.height) * scaleValue) / 2 + gap;
    const angle = child.satAngle, dx = Math.cos(angle), dy = Math.sin(angle);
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
      if (st.restTarget) { tx = st.restTarget.x; ty = st.restTarget.y; }
      else if (info.satellite.get(id)) {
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
        if (tx + needR <= area.width - hw - MARGIN && (needR <= needD || ty + needD > area.height - hh - MARGIN)) tx += needR;
        else ty += needD;
      }
      targets.set(id, { x: tx, y: ty });
    }
    return targets;
  }

  function solveAtScale(base: Map<string, OrbitPoint>, scaleValue: number, area: OrbitSize, bounds: OrbitSize, compact: boolean, ref: OrbitSize | null, allowDrag: boolean, maxIter: number): Entry[] {
    const entries: Entry[] = [];
    for (const [id, st] of states) {
      const p = base.get(id) ?? { x: area.width / 2, y: area.height / 2 }, size = effSize(st, compact, ref);
      entries.push({ id, x: p.x, y: p.y, hw: Math.max(0, (size.width * scaleValue) / 2), hh: Math.max(0, (size.height * scaleValue) / 2), fixed: Boolean(allowDrag && drag?.id === id), anchor: Boolean(allowDrag && st.returning), soft: false });
    }
    if (allowDrag && drag) {
      const dragged = entries.find((e) => e.id === drag?.id);
      if (dragged) { const p = clampToBounds(drag.point.x, drag.point.y, dragged.hw, dragged.hh, bounds); dragged.x = p.x; dragged.y = p.y; }
    }
    return solveEntries(entries, GAP * scaleValue, area, bounds, maxIter);
  }

  function baseScale(compact: boolean, ref: OrbitSize | null, area: OrbitSize): number {
    if (states.size <= 8) return 1;
    let total = 0;
    for (const st of states.values()) { const s = effSize(st, compact, ref); total += Math.max(1, s.width * s.height); }
    return Math.max(MIN_SCALE, Math.min(1, Math.sqrt((area.width * area.height * 0.3) / total)));
  }

  function probe(compact: boolean, scaleValue: number, target: OrbitSize, info: LayoutInfo, ref: OrbitSize | null): boolean {
    for (let i = 0; i < 32; i++) {
      const targets = targetsFor(info, compact, scaleValue, target, ref, (i * Math.PI * 2) / 32);
      const entries = solveAtScale(targets, scaleValue, target, target, compact, ref, false, 220);
      if (hasConflict(entries, target, target)) return false;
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
    return growFitSearch(stage, states, ref, effSize, (c, sc, t) => probe(c, sc, t, info, ref));
  }

  function releaseDrag(released: OrbitDrag): void {
    if (!released) return;
    const st = states.get(released.id);
    if (!st) return;
    const info = assignLayout(), ref = satRef(), compact = info.hubsActive ? (hubRuntime.fit?.compact ?? false) : (fit?.compact ?? false);
    const size = effSize(st, compact, ref), hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
    const point = clampToBounds(released.point.x, released.point.y, hw, hh, content), gap = GAP * scale;
    st.x = point.x; st.y = point.y;
    if (info.hubsActive) {
      st.restTarget = undefined; st.prevTx = undefined; st.prevTy = undefined;
      st.retOffset = undefined; st.retElapsed = undefined; st.retDur = undefined;
      st.transitFrames = 0; st.transitFast = false; st.returning = true;
      return;
    }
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
    for (const node of nodes) {
      if (incoming.has(node.id)) continue;
      incoming.set(node.id, { id: node.id, parentId: node.parentId, satellite: node.satellite, size: { width: node.size.width, height: node.size.height }, groupId: node.groupId });
      order.push(node.id);
    }
    let changed = states.size !== incoming.size;
    const hadHub = [...states.values()].some((st) => st.node.groupId !== undefined);
    const hasHub = order.some((id) => incoming.get(id)?.groupId !== undefined);
    const changedGroups = new Set<string>();

    for (const id of incoming.keys()) {
      if (!states.has(id)) { changed = true; if (hasHub) changedGroups.add(incoming.get(id)?.groupId ?? ""); }
    }
    for (const [id, st] of states) {
      const next = incoming.get(id);
      if (!next) { changed = true; if (hadHub) changedGroups.add(st.node.groupId ?? ""); continue; }
      if (st.node.parentId !== next.parentId || st.node.satellite !== next.satellite || st.node.groupId !== next.groupId || st.size.width !== next.size.width || st.size.height !== next.size.height) {
        changed = true;
        if (hasHub) { changedGroups.add(st.node.groupId ?? ""); changedGroups.add(next.groupId ?? ""); }
      }
    }
    const nextStates = new Map<string, NodeState>();
    for (const [id, st] of states) {
      const next = incoming.get(id);
      if (!next) continue;
      const regrouped = st.node.groupId !== next.groupId || st.node.parentId !== next.parentId || st.node.satellite !== next.satellite;
      if (hasHub && regrouped) {
        st.returning = false; st.retOffset = undefined; st.retElapsed = undefined; st.retDur = undefined;
        st.transitFast = true; st.regrouped = true;
      }
      st.node = next; st.size = next.size;
      nextStates.set(id, st);
    }
    for (const id of order) {
      const node = incoming.get(id);
      if (!nextStates.has(id) && node) nextStates.set(id, { node, size: node.size, angle: 0, hasAngle: false, satAngle: 0, returning: false });
    }
    states = nextStates;
    if (drag && !states.has(drag.id)) drag = null;
    if (states.size === 0) scale = 1;
    if (changed) {
      fit = null;
      hubRuntime.fit = null;
      hubRuntime.cache.clear();
      for (const st of states.values()) {
        st.restTarget = undefined;
        if (!hasHub) {
          st.transitFrames = 0; st.transitFast = false;
          if (hadHub) { st.returning = false; st.retOffset = undefined; st.retElapsed = undefined; st.retDur = undefined; }
        }
      }
      if (hasHub) {
        const hadPositioned = [...states.values()].some((st) => st.x !== undefined && st.y !== undefined);
        if (hadPositioned) {
          hubRuntime.pendingTransition = true;
          if (!hadHub) hubRuntime.allTransition = true;
          for (const g of changedGroups) hubRuntime.changedGroups.add(g);
        }
        needsNoHubStep = false;
      } else {
        hubRuntime.hubs.clear();
        hubRuntime.lastCore = null;
        hubRuntime.pendingTransition = false;
        hubRuntime.changedGroups.clear();
        hubRuntime.allTransition = false;
        if (hadHub) needsNoHubStep = true;
      }
    }
  }

  function setStage(size: OrbitSize): void {
    const width = Number.isFinite(size.width) ? Math.max(0, size.width) : 1200;
    const height = Number.isFinite(size.height) ? Math.max(0, size.height) : 760;
    if (width !== stage.width || height !== stage.height) {
      stage = { width, height };
      if (hubRuntime.hubs.size === 0) content = { width, height };
      fit = null;
      hubRuntime.fit = null;
      hubRuntime.cache.clear();
      if (hubRuntime.hubs.size === 0) {
        for (const st of states.values()) if (st.returning) { st.prevTx = undefined; st.prevTy = undefined; }
      } else {
        hubRuntime.pendingTransition = true;
        hubRuntime.allTransition = true;
      }
    }
  }

  function setDrag(next: OrbitDrag): void {
    if (drag && (!next || next.id !== drag.id)) { const released = drag; drag = null; releaseDrag(released); }
    if (!next || !states.has(next.id)) { drag = null; return; }
    const st = states.get(next.id);
    if (st) {
      st.returning = false; st.retOffset = undefined; st.retElapsed = undefined; st.retDur = undefined;
      st.transitFrames = 0; st.transitFast = false; st.restTarget = undefined;
    }
    drag = { id: next.id, point: { x: next.point.x, y: next.point.y } };
  }

  function step(dt: number, options: { moving: boolean; speed: OrbitSpeed }): OrbitFrame {
    const info = assignLayout();
    if (info.hubsActive) {
      const res = stepHubScene({
        dt, options, stage, states, info, drag, scale, content, orbitPhase,
        ref: satRef(), baseScale, effSize, runtime: hubRuntime,
      });
      scale = res.scale;
      content = res.content;
      orbitPhase = res.orbitPhase;
      return res.frame;
    }
    hubRuntime.hubs.clear();
    hubRuntime.lastCore = null;
    needsNoHubStep = false;
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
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
      const target = targets.get(id) ?? { x: layoutArea.width / 2, y: layoutArea.height / 2 }, corr = alphaFor(0.12, safeDt);
      let point: OrbitPoint;
      if (drag?.id === id) point = clampToBounds(drag.point.x, drag.point.y, hw, hh, bounds);
      else if (st.x === undefined || st.y === undefined) point = freeSpot(target.x, target.y, hw, hh, placed, GAP * scale, layoutArea, bounds);
      else if (st.returning) {
        if (safeDt > 0) {
          const alpha = alphaFor(info.satellite.get(id) ? 0.16 : 0.14, safeDt), x = st.x + (target.x - st.x) * alpha, y = st.y + (target.y - st.y) * alpha;
          point = limitMove(st.x, st.y, Math.hypot(target.x - x, target.y - y) < 1.5 ? target.x : x, Math.hypot(target.x - x, target.y - y) < 1.5 ? target.y : y, maxMove);
        } else point = { x: st.x, y: st.y };
      } else {
        const track = st.prevTx !== undefined && st.prevTy !== undefined;
        const x = track ? target.x + (st.x - st.prevTx!) * (1 - corr) : st.x + (target.x - st.x) * corr;
        const y = track ? target.y + (st.y - st.prevTy!) * (1 - corr) : st.y + (target.y - st.y) * corr;
        point = safeDt > 0 ? limitMove(st.x, st.y, x, y, maxMove) : { x, y };
      }
      proposed.set(id, point);
      placed.push({ id, x: point.x, y: point.y, hw, hh, fixed: false });
    }
    const fromEntries = () => new Map(entries.map((e) => [e.id, { x: e.x, y: e.y }]));
    let entries = solveAtScale(proposed, scale, layoutArea, bounds, active.compact, ref, true, 160);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 400);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(targets, scale, layoutArea, bounds, active.compact, ref, true, 500);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 1500);
    const points: Record<string, OrbitPoint> = {}, hasReturning = [...states.values()].some((st) => st.returning);
    for (const e of entries) {
      const st = states.get(e.id);
      if (!st) continue;
      const target = targets.get(e.id);
      let x = e.x, y = e.y;
      if (hasReturning && drag?.id !== e.id && !st.returning && st.x !== undefined && st.y !== undefined && safeDt > 0) {
        const limited = limitMove(st.x, st.y, x, y, maxMove);
        const hitsEdge = limited.x - e.hw < -0.4 || limited.x + e.hw > bounds.width + 0.4 || limited.y - e.hh < -0.4 || limited.y + e.hh > bounds.height + 0.4;
        if (!hitsEdge) { x = limited.x; y = limited.y; }
      }
      st.x = x; st.y = y;
      if (target) { st.prevTx = target.x; st.prevTy = target.y; }
      points[e.id] = { x, y };
    }
    let anyConflict = false;
    for (let i = 0; i < entries.length && !anyConflict; i += 1) for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!, b = entries[j]!;
      const pa = points[a.id], pb = points[b.id];
      if (pa && pb && Math.abs(pa.x - pb.x) < a.hw + b.hw - 0.01 && Math.abs(pa.y - pb.y) < a.hh + b.hh - 0.01) { anyConflict = true; break; }
    }
    for (const e of entries) {
      const st = states.get(e.id);
      if (!st || !st.returning) continue;
      const target = targets.get(e.id), p = points[e.id];
      if (!anyConflict && (!target || (p && Math.hypot(target.x - p.x, target.y - p.y) < 1.5))) st.returning = false;
    }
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
    const rings = info.rings.map((ring) => ringRadii(ring, layoutArea, scale));
    return { points, scale, core: { x: layoutArea.width / 2, y: layoutArea.height / 2 }, rings, hubs: {}, compact: active.compact, content: { ...content } };
  }

  function settling(): boolean {
    const info = assignLayout();
    if (info.hubsActive) {
      return isHubSettling(states, info, scale, content, hubRuntime, stage, satRef(), baseScale, effSize);
    }
    if (needsNoHubStep) return true;
    if ([...states.values()].some((st) => st.returning)) return true;
    const active = fit ?? (fit = computeFit(info));
    if (Math.abs(scale - active.scale) > 0.002 || content.width > active.content.width + 0.5 || content.height > active.content.height + 0.5) return true;
    return false;
  }

  return { setNodes, setStage, setDrag, step, settling };
}
