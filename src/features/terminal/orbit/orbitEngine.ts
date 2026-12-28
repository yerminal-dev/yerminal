import type { OrbitDrag, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { alphaFor, clampToBounds, CTRL_H, CTRL_W, Entry, freeAt, freeSpot, GAP, hasConflict, MAX_STEP, MARGIN, MIN_SCALE, ringRadii, solveEntries, SPEED } from "./orbitEngineGeom";
import { GroupLayout, hubOrbit, layoutGroupCards, nearestGapAngle, ownershipConflict, placeHubOnOrbit, resolveHubCollisions, shortestAngle, steerAround, type HubBox, type RectObstacle } from "./orbitEngineHub";
import { assignLayout as assignLayoutInfo, type LayoutInfo, type LayoutRuntime, type NodeState } from "./orbitEngineLayout";

type HubState = { offset: number; x?: number; y?: number };
type Fit = { compact: boolean; scale: number; content: OrbitSize };
type LayoutMemo = { sig: string; layout: GroupLayout };
export function createOrbitEngine(): OrbitEngine {
  let stage: OrbitSize = { width: 1200, height: 760 };
  let states = new Map<string, NodeState>(), hubStates = new Map<string, HubState>();
  let scale = 1, drag: OrbitDrag = null, orbitPhase = 0, fit: Fit | null = null;
  let content: OrbitSize = { ...stage };
  let layoutMemo = new Map<string, LayoutMemo>(), layoutCacheInfo: LayoutInfo | null = null, layoutCacheKey = "", layoutCache = new Map<string, GroupLayout>();
  const layoutRuntime: LayoutRuntime = { groupOrder: [] };
  let hubsNeedSettle = false, hubResidual = Infinity, hubStable = 0;
  function satRef(): OrbitSize | null { for (const st of states.values()) if (st.node.satellite) return st.size; return null; }
  function effSize(st: NodeState, compact: boolean, ref: OrbitSize | null): OrbitSize { return !compact || st.node.satellite ? st.size : (ref ?? { width: 164, height: 103 }); }
  function layoutsFor(info: LayoutInfo, compact: boolean, ref: OrbitSize | null): Map<string, GroupLayout> {
    const key = `${compact ? 1 : 0}|${ref ? `${ref.width}x${ref.height}` : "-"}`;
    if (layoutCacheInfo === info && layoutCacheKey === key) return layoutCache;
    const map = new Map<string, GroupLayout>();
    for (const group of info.groups) {
      const cards = group.mainIds.map((id) => { const st = states.get(id)!; const size = effSize(st, compact, ref); return { id, width: size.width, height: size.height }; });
      const sig = cards.map((c) => `${c.id}:${c.width}:${c.height}`).join("\u0001");
      let memo = layoutMemo.get(group.id);
      if (!memo || memo.sig !== sig) {
        const preferred = new Map<string, number>();
        if (memo) for (const card of cards) {
          const old = memo.layout.offsets.get(card.id);
          if (old) preferred.set(card.id, Math.atan2(old.y, old.x));
          else {
            const st = states.get(card.id), hs = hubStates.get(group.id);
            if (st?.x !== undefined && st.y !== undefined && hs?.x !== undefined && hs.y !== undefined) preferred.set(card.id, Math.atan2(st.y - hs.y, st.x - hs.x));
          }
        }
        memo = { sig, layout: layoutGroupCards(cards, GAP + 0.25, preferred) };
        layoutMemo.set(group.id, memo);
      }
      map.set(group.id, memo.layout);
    }
    layoutCacheInfo = info; layoutCacheKey = key; layoutCache = map;
    return map;
  }
  function assignLayout(): LayoutInfo { return assignLayoutInfo(states, orbitPhase, layoutRuntime); }
  function offsetFor(parent: NodeState, child: NodeState, compact: boolean, scaleValue: number, ref: OrbitSize | null): OrbitPoint {
    const ps = effSize(parent, compact, ref), cs = effSize(child, compact, ref), gap = GAP * scaleValue;
    const needX = ((ps.width + cs.width) * scaleValue) / 2 + gap, needY = ((ps.height + cs.height) * scaleValue) / 2 + gap;
    const dx = Math.cos(child.satAngle), dy = Math.sin(child.satAngle);
    const tx = Math.abs(dx) > 1e-6 ? needX / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? needY / Math.abs(dy) : Infinity;
    const dist = Math.min(tx, ty);
    return { x: dx * dist, y: dy * dist };
  }
  function hubEntriesFor(hubs: Map<string, OrbitPoint>, scaleValue: number): Entry[] {
    const hw = (ORBIT_HUB_SIZE.width * scaleValue) / 2, hh = (ORBIT_HUB_SIZE.height * scaleValue) / 2, entries: Entry[] = [];
    for (const [id, point] of hubs) entries.push({ id: `\u0000hub:${id}`, x: point.x, y: point.y, hw, hh, fixed: true, hub: true });
    return entries;
  }
  function targetsFor(info: LayoutInfo, compact: boolean, scaleValue: number, area: OrbitSize, ref: OrbitSize | null, phase = 0, actualHubs?: Map<string, OrbitPoint>): { targets: Map<string, OrbitPoint>; hubs: Map<string, OrbitPoint>; orbit?: { rx: number; ry: number } } {
    const targets = new Map<string, OrbitPoint>(), hubs = new Map<string, OrbitPoint>();
    let layouts: Map<string, GroupLayout> | null = null, orbit: { rx: number; ry: number } | undefined;
    if (info.hubsActive) {
      layouts = layoutsFor(info, compact, ref);
      const extents = info.groups.map((group) => { const layout = layouts!.get(group.id)!; return { radius: layout.maxRadius * scaleValue, reach: (layout.maxRadius + layout.maxDiag) * scaleValue }; });
      const base = ringRadii(0, area, scaleValue);
      orbit = hubOrbit(base.rx, base.ry, extents, scaleValue, Math.max(1, 2 * GAP * scaleValue + 0.5));
      const hubHw = (ORBIT_HUB_SIZE.width * scaleValue) / 2, hubHh = (ORBIT_HUB_SIZE.height * scaleValue) / 2, hubGap = GAP * scaleValue;
      const center = { x: area.width / 2, y: area.height / 2 }, count = info.groups.length;
      for (let i = 0; i < count; i++) {
        const id = info.groups[i]!.id;
        if (actualHubs) { const point = actualHubs.get(id); if (point) hubs.set(id, point); }
        else hubs.set(id, placeHubOnOrbit(phase + (Math.PI * 2 * i) / Math.max(1, count), orbit.rx, orbit.ry, center, hubHw, hubHh, area, hubGap, false));
      }
    }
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
      } else if (info.hubsActive) {
        const groupId = st.node.groupId ?? "", layout = layouts?.get(groupId), offset = layout?.offsets.get(id), hub = hubs.get(groupId);
        if (!offset || !hub) continue;
        tx = hub.x + offset.x * scaleValue; ty = hub.y + offset.y * scaleValue;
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
    return { targets, hubs, orbit };
  }
  function solveAtScale(base: Map<string, OrbitPoint>, scaleValue: number, area: OrbitSize, bounds: OrbitSize, compact: boolean, ref: OrbitSize | null, allowDrag: boolean, maxIter: number, hubEntries: Entry[] = []): Entry[] {
    const entries: Entry[] = [];
    for (const [id, st] of states) {
      const p = base.get(id) ?? { x: area.width / 2, y: area.height / 2 }, size = effSize(st, compact, ref);
      entries.push({ id, x: p.x, y: p.y, hw: Math.max(0, (size.width * scaleValue) / 2), hh: Math.max(0, (size.height * scaleValue) / 2), fixed: Boolean(allowDrag && drag?.id === id), anchor: Boolean(allowDrag && st.returning), soft: Boolean(allowDrag && st.returning && hubEntries.length > 0) });
    }
    if (allowDrag && drag) {
      const dragged = entries.find((e) => e.id === drag?.id);
      if (dragged) { const p = clampToBounds(drag.point.x, drag.point.y, dragged.hw, dragged.hh, bounds); dragged.x = p.x; dragged.y = p.y; }
    }
    for (const hub of hubEntries) entries.push(hub);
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
      const result = targetsFor(info, compact, scaleValue, target, ref, (i * Math.PI * 2) / 32);
      const hubEntries = info.hubsActive ? hubEntriesFor(result.hubs, scaleValue) : [];
      const entries = solveAtScale(result.targets, scaleValue, target, target, compact, ref, false, 220, hubEntries);
      if (hasConflict(entries, target, target)) return false;
      if (info.hubsActive && ownershipConflict(info.groups, result.hubs, entries)) return false;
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
    if (info.hubsActive) {
      const layouts = layoutsFor(info, true, ref);
      let grouped = 0;
      for (const group of info.groups) {
        const layout = layouts.get(group.id)!;
        const side = 2 * (layout.maxRadius + layout.maxDiag) * MIN_SCALE + GAP;
        grouped += side * side;
      }
      total = Math.max(total, grouped);
    }
    const fitW = stage.width > 0 ? stage.width : 1200, fitH = stage.height > 0 ? stage.height : 760;
    let k = Math.max(1.05, Math.sqrt((total + 4 * 66 * 66) / 0.45 / Math.max(1, fitW * fitH)));
    for (let attempt = 0; attempt < 14; attempt++) {
      const c = { width: fitW * k, height: fitH * k };
      if (probe(true, MIN_SCALE, c, info, ref)) return { compact: true, scale: MIN_SCALE, content: c };
      k *= 1.12;
    }
    return { compact: true, scale: MIN_SCALE, content: { width: fitW * k, height: fitH * k } };
  }
  function releaseDrag(released: OrbitDrag): void {
    if (!released) return;
    const st = states.get(released.id);
    if (!st) return;
    const info = assignLayout(), ref = satRef(), compact = fit?.compact ?? false, size = effSize(st, compact, ref);
    const hw = (size.width * scale) / 2, hh = (size.height * scale) / 2, point = clampToBounds(released.point.x, released.point.y, hw, hh, content), gap = GAP * scale;
    st.x = point.x; st.y = point.y;
    if (info.hubsActive && !info.satellite.get(released.id)) {
      const hubHw = (ORBIT_HUB_SIZE.width * scale) / 2, hubHh = (ORBIT_HUB_SIZE.height * scale) / 2;
      const centerX = content.width / 2, centerY = content.height / 2;
      let hardOverlap = Math.abs(point.x - centerX) < hw + 66 + gap && Math.abs(point.y - centerY) < hh + 66 + gap;
      if (point.x - hw < CTRL_W + MARGIN && point.y - hh < CTRL_H + MARGIN) hardOverlap = true;
      for (const hs of hubStates.values()) {
        if (hs.x !== undefined && hs.y !== undefined && Math.abs(point.x - hs.x) < hw + hubHw + gap && Math.abs(point.y - hs.y) < hh + hubHh + gap) hardOverlap = true;
      }
      if (hardOverlap) {
        const groupId = st.node.groupId ?? "", layout = layoutsFor(info, compact, ref).get(groupId), offset = layout?.offsets.get(released.id), hs = hubStates.get(groupId);
        if (offset && hs?.x !== undefined && hs.y !== undefined) {
          let tx = hs.x + offset.x * scale, ty = hs.y + offset.y * scale;
          const needR = CTRL_W + MARGIN - (tx - hw), needD = CTRL_H + MARGIN - (ty - hh);
          if (needR > 0 && needD > 0) { if (tx + needR <= content.width - hw - MARGIN && (needR <= needD || ty + needD > content.height - hh - MARGIN)) tx += needR; else ty += needD; }
          const home = clampToBounds(tx, ty, hw, hh, content);
          st.x = home.x; st.y = home.y;
        }
      }
      st.restTarget = undefined; st.prevTx = undefined; st.prevTy = undefined; st.returning = true; return;
    }
    const satellite = info.satellite.get(released.id), parent = satellite ? states.get(info.parent.get(released.id) ?? "") : undefined;
    const radii = ringRadii(st.ring ?? 0, content, scale);
    const baseAngle = satellite ? (parent?.x !== undefined && parent.y !== undefined ? Math.atan2(point.y - parent.y, point.x - parent.x) : st.satAngle) : Math.atan2((point.y - content.height / 2) / (radii.ry || 1), (point.x - content.width / 2) / (radii.rx || 1));
    const freeTargetAt = (angle: number): OrbitPoint | null => {
      if (satellite) st.satAngle = angle; else st.angle = angle;
      const targets = targetsFor(info, compact, scale, content, ref).targets, target = targets.get(released.id);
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
    for (const node of nodes) { if (incoming.has(node.id)) continue; incoming.set(node.id, { id: node.id, parentId: node.parentId, satellite: node.satellite, size: { width: node.size.width, height: node.size.height }, groupId: node.groupId }); order.push(node.id); }
    let changed = states.size !== incoming.size;
    const hadHub = [...states.values()].some((st) => st.node.groupId !== undefined);
    const hasHub = order.some((id) => incoming.get(id)?.groupId !== undefined);
    for (const id of incoming.keys()) if (!states.has(id)) changed = true;
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) { changed = true; continue; } if (st.node.parentId !== next.parentId || st.node.satellite !== next.satellite || st.node.groupId !== next.groupId || st.size.width !== next.size.width || st.size.height !== next.size.height) changed = true; }
    const nextStates = new Map<string, NodeState>();
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) continue; st.node = next; st.size = next.size; nextStates.set(id, st); }
    for (const id of order) { const node = incoming.get(id); if (!nextStates.has(id) && node) nextStates.set(id, { node, size: node.size, angle: 0, hasAngle: false, satAngle: 0, returning: false }); }
    states = nextStates;
    if (drag && !states.has(drag.id)) drag = null;
    if (states.size === 0) scale = 1;
    if (changed) {
      fit = null; layoutCacheInfo = null;
      for (const st of states.values()) { st.restTarget = undefined; if (hadHub || hasHub) { st.prevTx = undefined; st.prevTy = undefined; } }
      if (hadHub || hasHub) { hubsNeedSettle = true; hubResidual = Infinity; hubStable = 0; }
    }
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
    const hubs = new Map<string, OrbitPoint>();
    let hubEntries: Entry[] = [], hubOrbitRadii: { rx: number; ry: number } | undefined;
    if (info.hubsActive) {
      const ids = new Set(info.groups.map((group) => group.id));
      for (const id of [...hubStates.keys()]) if (!ids.has(id)) hubStates.delete(id);
      const count = info.groups.length, layouts = layoutsFor(info, active.compact, ref);
      const extents = info.groups.map((group) => { const layout = layouts.get(group.id)!; return { radius: layout.maxRadius * scale, reach: (layout.maxRadius + layout.maxDiag) * scale }; });
      const base = ringRadii(0, layoutArea, scale);
      hubOrbitRadii = hubOrbit(base.rx, base.ry, extents, scale, Math.max(1, 2 * GAP * scale + 0.5));
      const fresh = hubStates.size === 0;
      for (let i = 0; i < count; i++) {
        const group = info.groups[i]!, target = (Math.PI * 2 * i) / Math.max(1, count);
        let hs = hubStates.get(group.id);
        if (!hs) { const existing = [...hubStates.values()].map((state) => state.offset); hs = { offset: fresh || existing.length === 0 ? target : nearestGapAngle(existing, target) }; hubStates.set(group.id, hs); }
        if (safeDt > 0) {
          const delta = shortestAngle(target - hs.offset);
          if (Math.abs(delta) < 1e-4) hs.offset = target; else hs.offset += delta * alphaFor(0.12, safeDt);
        }
      }
      const center = { x: layoutArea.width / 2, y: layoutArea.height / 2 }, hubHw = (ORBIT_HUB_SIZE.width * scale) / 2, hubHh = (ORBIT_HUB_SIZE.height * scale) / 2, hubGap = GAP * scale;
      const maxMove = MAX_STEP * Math.max(1, safeDt * 60), boxes: HubBox[] = [];
      for (let i = 0; i < count; i++) {
        const group = info.groups[i]!, hs = hubStates.get(group.id)!;
        const desired = placeHubOnOrbit(orbitPhase + hs.offset, hubOrbitRadii.rx, hubOrbitRadii.ry, center, hubHw, hubHh, bounds, hubGap, true);
        const point = hs.x !== undefined && hs.y !== undefined && safeDt > 0 ? limitMove(hs.x, hs.y, desired.x, desired.y, maxMove) : desired;
        boxes.push({ id: group.id, x: point.x, y: point.y, hw: hubHw, hh: hubHh });
      }
      resolveHubCollisions(boxes, layoutArea, bounds, hubGap);
      for (const box of boxes) { const hs = hubStates.get(box.id)!; hs.x = box.x; hs.y = box.y; hubs.set(box.id, { x: box.x, y: box.y }); }
      hubEntries = hubEntriesFor(hubs, scale);
    } else { hubStates.clear(); }
    const targetResult = info.hubsActive ? targetsFor(info, active.compact, scale, layoutArea, ref, 0, hubs) : targetsFor(info, active.compact, scale, layoutArea, ref);
    const targets = targetResult.targets;
    const proposed = new Map<string, OrbitPoint>(), placed: Entry[] = [];
    const maxMove = MAX_STEP * Math.max(1, safeDt * 60);
    for (const id of info.ordered) {
      const st = states.get(id);
      if (!st) continue;
      const size = effSize(st, active.compact, ref), hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
      const target = targets.get(id) ?? { x: layoutArea.width / 2, y: layoutArea.height / 2 };
      const corr = alphaFor(0.12, safeDt);
      const steered = info.hubsActive && st.x !== undefined && st.y !== undefined && corr < 0.9 ? (() => {
        const hubHalfW = (ORBIT_HUB_SIZE.width * scale) / 2, hubHalfH = (ORBIT_HUB_SIZE.height * scale) / 2, gapScale = GAP * scale;
        const obstacles: RectObstacle[] = [];
        for (const hubPoint of hubs.values()) obstacles.push({ minX: hubPoint.x - hubHalfW - hw - gapScale, maxX: hubPoint.x + hubHalfW + hw + gapScale, minY: hubPoint.y - hubHalfH - hh - gapScale, maxY: hubPoint.y + hubHalfH + hh + gapScale });
        const cx = layoutArea.width / 2, cy = layoutArea.height / 2;
        obstacles.push({ minX: cx - 66 - hw - gapScale, maxX: cx + 66 + hw + gapScale, minY: cy - 66 - hh - gapScale, maxY: cy + 66 + hh + gapScale });
        return steerAround({ x: st.x!, y: st.y! }, target, obstacles);
      })() : target;
      let point: OrbitPoint;
      if (drag?.id === id) point = clampToBounds(drag.point.x, drag.point.y, hw, hh, bounds);
      else if (st.x === undefined || st.y === undefined) point = freeSpot(target.x, target.y, hw, hh, placed, GAP * scale, layoutArea, bounds);
      else if (st.returning) {
        if (safeDt > 0) {
          const alpha = alphaFor(info.satellite.get(id) ? 0.16 : 0.14, safeDt);
          let x = st.x + (steered.x - st.x) * alpha, y = st.y + (steered.y - st.y) * alpha;
          if (Math.hypot(steered.x - x, steered.y - y) < 1.5) { x = steered.x; y = steered.y; }
          point = limitMove(st.x, st.y, x, y, maxMove);
        } else point = { x: st.x, y: st.y };
      } else {
        const steering = Math.abs(steered.x - target.x) > 1e-6 || Math.abs(steered.y - target.y) > 1e-6;
        const track = st.prevTx !== undefined && st.prevTy !== undefined;
        const x = steering ? st.x + (steered.x - st.x) * corr : track ? target.x + (st.x - st.prevTx!) * (1 - corr) : st.x + (target.x - st.x) * corr;
        const y = steering ? st.y + (steered.y - st.y) * corr : track ? target.y + (st.y - st.prevTy!) * (1 - corr) : st.y + (target.y - st.y) * corr;
        point = safeDt > 0 ? limitMove(st.x, st.y, x, y, maxMove) : { x, y };
      }
      proposed.set(id, point);
      placed.push({ id, x: point.x, y: point.y, hw, hh, fixed: false });
    }
    const fromEntries = () => new Map(entries.map((e) => [e.id, { x: e.x, y: e.y }]));
    let entries = solveAtScale(proposed, scale, layoutArea, bounds, active.compact, ref, true, 160, hubEntries);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 400, hubEntries);
    if (info.hubsActive) {
      if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 1500, hubEntries);
    } else {
      if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(targets, scale, layoutArea, bounds, active.compact, ref, true, 500, hubEntries);
      if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 1500, hubEntries);
    }
    const points: Record<string, OrbitPoint> = {}, hasReturning = [...states.values()].some((st) => st.returning);
    for (const e of entries) {
      const st = states.get(e.id); if (!st) continue;
      const target = targets.get(e.id); let x = e.x, y = e.y;
      if (hasReturning && drag?.id !== e.id && !st.returning && st.x !== undefined && st.y !== undefined && safeDt > 0) { const limited = limitMove(st.x, st.y, x, y, maxMove); x = limited.x; y = limited.y; }
      st.x = x; st.y = y; if (target) { st.prevTx = target.x; st.prevTy = target.y; } points[e.id] = { x, y };
    }
    if (!info.hubsActive) hubsNeedSettle = false;
    else if (hubsNeedSettle) {
      let residual = 0;
      for (const st of states.values()) {
        if (st.x === undefined || st.y === undefined || st.prevTx === undefined || st.prevTy === undefined) { residual = Infinity; break; }
        residual = Math.max(residual, Math.hypot(st.x - st.prevTx, st.y - st.prevTy));
      }
      if (!Number.isFinite(residual)) { hubResidual = Infinity; hubStable = 0; }
      else if (Math.abs(residual - hubResidual) < 0.05) { hubResidual = residual; hubStable += 1; if (hubStable >= 6) hubsNeedSettle = false; }
      else { hubResidual = residual; hubStable = 0; }
    }
    let anyConflict = false;
    for (let i = 0; i < entries.length && !anyConflict; i += 1) for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!, b = entries[j]!, pa = points[a.id], pb = points[b.id];
      if (a.hub || b.hub) continue;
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
    const hubOut: Record<string, OrbitPoint> = {};
    for (const [id, point] of hubs) hubOut[id] = { x: point.x, y: point.y };
    const rings = info.hubsActive && hubOrbitRadii ? [{ rx: hubOrbitRadii.rx, ry: hubOrbitRadii.ry }] : info.rings.map((ring) => ringRadii(ring, layoutArea, scale));
    return { points, scale, core: { x: layoutArea.width / 2, y: layoutArea.height / 2 }, rings, hubs: hubOut, compact: active.compact, content: { ...content } };
  }
  function settling(): boolean {
    if ([...states.values()].some((st) => st.returning)) return true;
    const active = fit ?? (fit = computeFit(assignLayout()));
    if (Math.abs(scale - active.scale) > 0.002 || content.width > active.content.width + 0.5 || content.height > active.content.height + 0.5) return true;
    const info = assignLayout();
    if (info.hubsActive && hubsNeedSettle) return true;
    if (info.hubsActive) {
      const count = info.groups.length;
      for (let i = 0; i < count; i++) {
        const hs = hubStates.get(info.groups[i]!.id), target = (Math.PI * 2 * i) / Math.max(1, count);
        if (!hs || Math.abs(shortestAngle(target - hs.offset)) > 1e-3) return true;
      }
    }
    return false;
  }
  return { setNodes, setStage, setDrag, step, settling };
}
