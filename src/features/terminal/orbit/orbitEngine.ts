import type { OrbitDrag, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { alphaFor, clampToBounds, CORE, CTRL_H, CTRL_W, Entry, freeAt, freeSpot, GAP, gapAngle, hasConflict, MAX_STEP, MARGIN, MIN_SCALE, ringRadii, solveEntries, SPEED } from "./orbitEngineGeom";
import { GroupLayout, controlsClear, hubOrbit, layoutGroupCards, ownershipConflict, placeHubOnOrbit, resolveHubCollisions, shortestAngle, steerAround, type GroupCard, type HubBox } from "./orbitEngineHub";
import { assignLayout as assignLayoutInfo, type LayoutInfo, type LayoutRuntime, type NodeState } from "./orbitEngineLayout";
import { buildSatBoxes, computeHubFitSearch, controlPenalty, groupRects, growFitSearch, limitMove, markTransitCards, shouldBreakStall, stepHubCard, updateHubSettle, type Fit } from "./orbitEngineFit";
type HubState = { offset: number; x?: number; y?: number };
export function createOrbitEngine(): OrbitEngine {
  let stage: OrbitSize = { width: 1200, height: 760 };
  let states = new Map<string, NodeState>(), hubStates = new Map<string, HubState>();
  let scale = 1, drag: OrbitDrag = null, orbitPhase = 0, fit: Fit | null = null;
  let content: OrbitSize = { ...stage };
  const layoutCache = new Map<string, GroupLayout>(), orbitCache = new Map<string, { rx: number; ry: number }>();
  const layoutRuntime: LayoutRuntime = { groupOrder: [] };
  let hubsNeedSettle = false, hubResidual = Infinity, hubStable = 0, hubsLag = false, needsTransitCheck = false, forceTransit = false;
  function satRef(): OrbitSize | null { for (const st of states.values()) if (st.node.satellite) return st.size; return null; }
  function effSize(st: NodeState, compact: boolean, ref: OrbitSize | null): OrbitSize { return !compact || st.node.satellite ? st.size : (ref ?? { width: 164, height: 103 }); }
  function groupCards(group: { id: string; mainIds: string[] }, compact: boolean, ref: OrbitSize | null): { cards: GroupCard[]; sig: string } {
    const cards = group.mainIds.map((id) => { const st = states.get(id)!; const size = effSize(st, compact, ref); return { id, width: size.width, height: size.height }; });
    return { cards, sig: cards.map((c) => `${c.id}:${c.width}:${c.height}`).join("\u0001") };
  }
  function layoutForCards(groupId: string, cards: GroupCard[], sig: string, angle: number): GroupLayout {
    let rot = angle % (Math.PI * 2); if (rot < 0) rot += Math.PI * 2;
    const key = `${groupId}|${sig}|${Math.round(rot * 20000)}`, hit = layoutCache.get(key);
    if (hit) return hit;
    const layout = layoutGroupCards(cards, GAP + 0.25, undefined, angle);
    if (layoutCache.size > 1500) layoutCache.clear();
    layoutCache.set(key, layout); return layout;
  }
  function layoutFor(group: { id: string; mainIds: string[] }, compact: boolean, ref: OrbitSize | null, angle: number): GroupLayout {
    const { cards, sig } = groupCards(group, compact, ref); return layoutForCards(group.id, cards, sig, angle);
  }
  function satBoxesFor(group: { id: string; mainIds: string[] }, layout: GroupLayout, info: LayoutInfo, compact: boolean, ref: OrbitSize | null, angle: number) {
    return buildSatBoxes(group, layout, info, states, compact, ref, angle, effSize, offsetFor);
  }
  function hubRects(group: { id: string; mainIds: string[] }, layout: GroupLayout, info: LayoutInfo, compact: boolean, ref: OrbitSize | null, angle: number, scaleValue: number): { left: number; top: number }[] {
    return groupRects(layout, satBoxesFor(group, layout, info, compact, ref, angle), scaleValue);
  }
  function orbitFor(info: LayoutInfo, compact: boolean, scaleValue: number, area: OrbitSize, ref: OrbitSize | null): { rx: number; ry: number } {
    const prepared = info.groups.map((group) => ({ group, ...groupCards(group, compact, ref) }));
    const key = `${compact ? 1 : 0}|${Math.round(scaleValue * 1e4)}|${Math.round(area.width * 10)}x${Math.round(area.height * 10)}|${prepared.map((p) => `${p.group.id}:${p.sig}`).join("\u0002")}`;
    const hit = orbitCache.get(key); if (hit) return hit;
    const orbit = hubOrbit(area, prepared.map((p) => ({
      layoutAt: (angle: number) => layoutForCards(p.group.id, p.cards, p.sig, angle),
      extraAt: (angle: number) => satBoxesFor(p.group, layoutForCards(p.group.id, p.cards, p.sig, angle), info, compact, ref, angle),
    })), scaleValue, MARGIN);
    if (orbitCache.size > 128) orbitCache.clear();
    orbitCache.set(key, orbit); return orbit;
  }
  function assignLayout(): LayoutInfo { return assignLayoutInfo(states, orbitPhase, layoutRuntime); }
  function offsetFor(parent: NodeState, child: NodeState, compact: boolean, scaleValue: number, ref: OrbitSize | null, rotation = 0): OrbitPoint {
    const ps = effSize(parent, compact, ref), cs = effSize(child, compact, ref), gap = GAP * scaleValue;
    const needX = ((ps.width + cs.width) * scaleValue) / 2 + gap, needY = ((ps.height + cs.height) * scaleValue) / 2 + gap;
    const angle = child.satAngle + rotation, dx = Math.cos(angle), dy = Math.sin(angle);
    const tx = Math.abs(dx) > 1e-6 ? needX / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? needY / Math.abs(dy) : Infinity;
    const dist = Math.min(tx, ty); return { x: dx * dist, y: dy * dist };
  }
  function hubEntriesFor(hubs: Map<string, OrbitPoint>, scaleValue: number): Entry[] {
    const hw = (ORBIT_HUB_SIZE.width * scaleValue) / 2, hh = (ORBIT_HUB_SIZE.height * scaleValue) / 2, entries: Entry[] = [];
    for (const [id, point] of hubs) entries.push({ id: `\u0000hub:${id}`, x: point.x, y: point.y, hw, hh, fixed: true, hub: true });
    return entries;
  }
  function targetsFor(info: LayoutInfo, compact: boolean, scaleValue: number, area: OrbitSize, ref: OrbitSize | null, phase = 0, actualHubs?: Map<string, OrbitPoint>, givenOrbit?: { rx: number; ry: number }, hubAngles?: Map<string, number>): { targets: Map<string, OrbitPoint>; hubs: Map<string, OrbitPoint>; orbit?: { rx: number; ry: number } } {
    const targets = new Map<string, OrbitPoint>(), hubs = new Map<string, OrbitPoint>(), groupAngles = new Map<string, number>();
    let layouts: Map<string, GroupLayout> | null = null, orbit: { rx: number; ry: number } | undefined;
    if (info.hubsActive) {
      orbit = givenOrbit ?? orbitFor(info, compact, scaleValue, area, ref);
      const hubHw = (ORBIT_HUB_SIZE.width * scaleValue) / 2, hubHh = (ORBIT_HUB_SIZE.height * scaleValue) / 2, hubGap = GAP * scaleValue, count = info.groups.length;
      const center = { x: area.width / 2, y: area.height / 2 }; layouts = new Map();
      for (let i = 0; i < count; i++) {
        const group = info.groups[i]!, id = group.id, given = actualHubs?.get(id);
        const angle = hubAngles?.get(id) ?? (given ? Math.atan2(given.y - center.y, given.x - center.x) : phase + (Math.PI * 2 * i) / Math.max(1, count));
        const layout = layoutFor(group, compact, ref, angle);
        const point = given ?? placeHubOnOrbit(angle, orbit.rx, orbit.ry, center, hubHw, hubHh, area, hubGap, false, hubRects(group, layout, info, compact, ref, angle, scaleValue));
        hubs.set(id, point); layouts.set(id, layout); groupAngles.set(id, angle);
      }
      if (!actualHubs) {
        const boxes: HubBox[] = info.groups.map((group) => { const p = hubs.get(group.id)!, angle = groupAngles.get(group.id) ?? 0, rects = hubRects(group, layouts!.get(group.id)!, info, compact, ref, angle, scaleValue); return { id: group.id, x: p.x, y: p.y, hw: hubHw, hh: hubHh, rects }; });
        resolveHubCollisions(boxes, area, area, hubGap);
        for (const box of boxes) hubs.set(box.id, { x: box.x, y: box.y });
      }
    }
    for (const id of info.ordered) {
      const st = states.get(id); if (!st) continue;
      let tx: number, ty: number;
      if (st.restTarget) { tx = st.restTarget.x; ty = st.restTarget.y; }
      else if (info.satellite.get(id)) {
        const pId = info.parent.get(id), parent = pId ? states.get(pId) : undefined, pos = pId ? targets.get(pId) : undefined;
        if (!parent || !pos) continue;
        const offset = offsetFor(parent, st, compact, scaleValue, ref, info.hubsActive ? groupAngles.get(parent.node.groupId ?? "") ?? 0 : 0);
        tx = pos.x + offset.x; ty = pos.y + offset.y;
      } else if (info.hubsActive) {
        const groupId = st.node.groupId ?? "", layout = layouts?.get(groupId), offset = layout?.offsets.get(id), hub = hubs.get(groupId);
        if (!offset || !hub) continue;
        tx = hub.x + offset.x * scaleValue; ty = hub.y + offset.y * scaleValue;
      } else {
        const radii = ringRadii(st.ring ?? 0, area, scaleValue);
        tx = area.width / 2 + radii.rx * Math.cos(st.angle + phase); ty = area.height / 2 + radii.ry * Math.sin(st.angle + phase);
      }
      const size = effSize(st, compact, ref), hw = (size.width * scaleValue) / 2, hh = (size.height * scaleValue) / 2;
      const needR = CTRL_W + MARGIN - (tx - hw), needD = CTRL_H + MARGIN - (ty - hh);
      if (needR > 0 && needD > 0) { if (tx + needR <= area.width - hw - MARGIN && (needR <= needD || ty + needD > area.height - hh - MARGIN)) tx += needR; else ty += needD; }
      targets.set(id, { x: tx, y: ty });
    }
    return { targets, hubs, orbit };
  }
  function solveAtScale(base: Map<string, OrbitPoint>, scaleValue: number, area: OrbitSize, bounds: OrbitSize, compact: boolean, ref: OrbitSize | null, allowDrag: boolean, maxIter: number, hubEntries: Entry[] = [], skipIds?: ReadonlySet<string>): Entry[] {
    const entries: Entry[] = [];
    for (const [id, st] of states) {
      if (skipIds?.has(id)) continue;
      const p = base.get(id) ?? { x: area.width / 2, y: area.height / 2 }, size = effSize(st, compact, ref);
      entries.push({ id, x: p.x, y: p.y, hw: Math.max(0, (size.width * scaleValue) / 2), hh: Math.max(0, (size.height * scaleValue) / 2), fixed: Boolean(allowDrag && drag?.id === id), anchor: Boolean(allowDrag && st.returning), soft: Boolean(allowDrag && st.returning && hubEntries.length > 0) });
    }
    if (allowDrag && drag) { const dragged = entries.find((e) => e.id === drag?.id); if (dragged) { const p = clampToBounds(drag.point.x, drag.point.y, dragged.hw, dragged.hh, bounds); dragged.x = p.x; dragged.y = p.y; } }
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
    const large = info.hubsActive && states.size > 16;
    const orbit = info.hubsActive ? orbitFor(info, compact, scaleValue, target, ref) : undefined;
    const phases = info.hubsActive ? (large ? 24 : 64) : 32, maxIter = large ? 15 : 220;
    for (let i = 0; i < phases; i++) {
      const result = targetsFor(info, compact, scaleValue, target, ref, (i * Math.PI * 2) / phases, undefined, orbit);
      const hubEntries = info.hubsActive ? hubEntriesFor(result.hubs, scaleValue) : [];
      const entries = solveAtScale(result.targets, scaleValue, target, target, compact, ref, false, maxIter, hubEntries);
      if (hasConflict(entries, target, target)) return false;
      if (info.hubsActive) {
        const limit = compact ? 6.5 : 1.5;
        for (const e of entries) { const t = result.targets.get(e.id); if (t && Math.hypot(e.x - t.x, e.y - t.y) > limit) return false; }
        if (ownershipConflict(info.groups, result.hubs, entries)) return false;
      }
    }
    return true;
  }
  function growFit(info: LayoutInfo, ref: OrbitSize | null): Fit {
    return growFitSearch(stage, states, ref, effSize, (c, s, t) => probe(c, s, t, info, ref));
  }
  function computeFit(info: LayoutInfo): Fit {
    const ref = satRef();
    if (info.hubsActive) return computeHubFitSearch(stage, baseScale(false, ref, stage), (c, s, t) => probe(c, s, t, info, ref), () => growFit(info, ref));
    let s = baseScale(false, ref, stage);
    while (s >= MIN_SCALE - 1e-6) {
      const clamped = Math.max(MIN_SCALE, s);
      if (probe(false, clamped, stage, info, ref)) return { compact: false, scale: clamped, content: { ...stage } };
      const next = Math.max(MIN_SCALE, s * 0.92); if (Math.abs(next - s) < 1e-6) break; s = next;
    }
    if (probe(true, MIN_SCALE, stage, info, ref)) return { compact: true, scale: MIN_SCALE, content: { ...stage } };
    return growFit(info, ref);
  }
  function releaseDrag(released: OrbitDrag): void {
    if (!released) return;
    const st = states.get(released.id); if (!st) return;
    const info = assignLayout(), ref = satRef(), compact = fit?.compact ?? false, size = effSize(st, compact, ref);
    const hw = (size.width * scale) / 2, hh = (size.height * scale) / 2, point = clampToBounds(released.point.x, released.point.y, hw, hh, content), gap = GAP * scale;
    st.x = point.x; st.y = point.y;
    if (info.hubsActive) {
      st.restTarget = undefined; st.prevTx = undefined; st.prevTy = undefined; st.transit = false; st.returning = true; return;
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
    const hadHub = [...states.values()].some((st) => st.node.groupId !== undefined), hasHub = order.some((id) => incoming.get(id)?.groupId !== undefined);
    for (const id of incoming.keys()) if (!states.has(id)) changed = true;
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) { changed = true; continue; } if (st.node.parentId !== next.parentId || st.node.satellite !== next.satellite || st.node.groupId !== next.groupId || st.size.width !== next.size.width || st.size.height !== next.size.height) changed = true; }
    const nextStates = new Map<string, NodeState>();
    for (const [id, st] of states) { const next = incoming.get(id); if (!next) continue; const regrouped = st.node.groupId !== next.groupId || st.node.parentId !== next.parentId || st.node.satellite !== next.satellite; if (hasHub && regrouped) { st.returning = false; st.transit = true; } st.node = next; st.size = next.size; nextStates.set(id, st); }
    for (const id of order) { const node = incoming.get(id); if (!nextStates.has(id) && node) nextStates.set(id, { node, size: node.size, angle: 0, hasAngle: false, satAngle: 0, returning: false, transit: false }); }
    states = nextStates; if (drag && !states.has(drag.id)) drag = null; if (states.size === 0) scale = 1;
    if (changed) {
      fit = null; layoutCache.clear(); orbitCache.clear();
      for (const st of states.values()) { st.restTarget = undefined; if (hadHub || hasHub) { st.prevTx = undefined; st.prevTy = undefined; } if (!hasHub) st.transit = false; }
      if (hadHub || hasHub) { hubsNeedSettle = true; hubsLag = true; hubResidual = Infinity; hubStable = 0; needsTransitCheck = hasHub; forceTransit = forceTransit || (!hadHub && hasHub); }
    }
  }
  function setStage(size: OrbitSize): void {
    const width = Number.isFinite(size.width) ? Math.max(0, size.width) : 1200, height = Number.isFinite(size.height) ? Math.max(0, size.height) : 760;
    if (width !== stage.width || height !== stage.height) {
      stage = { width, height }; content = { width, height }; fit = null; orbitCache.clear();
      for (const st of states.values()) if (st.returning || st.transit) { st.prevTx = undefined; st.prevTy = undefined; }
      if (hubStates.size > 0) {
        for (const hs of hubStates.values()) { hs.x = undefined; hs.y = undefined; }
        needsTransitCheck = true; forceTransit = true; hubsNeedSettle = true; hubResidual = Infinity; hubStable = 0;
      }
    }
  }
  function setDrag(next: OrbitDrag): void {
    if (drag && (!next || next.id !== drag.id)) { const released = drag; drag = null; releaseDrag(released); }
    if (!next || !states.has(next.id)) { drag = null; return; }
    const st = states.get(next.id); if (st) { st.returning = false; st.transit = false; st.restTarget = undefined; }
    drag = { id: next.id, point: { x: next.point.x, y: next.point.y } };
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
    const hubs = new Map<string, OrbitPoint>(), hubAngles = new Map<string, number>();
    let hubEntries: Entry[] = [], hubOrbitRadii: { rx: number; ry: number } | undefined;
    if (info.hubsActive) {
      const ids = new Set(info.groups.map((group) => group.id));
      for (const id of [...hubStates.keys()]) if (!ids.has(id)) hubStates.delete(id);
      const count = info.groups.length;
      hubOrbitRadii = orbitFor(info, active.compact, scale, layoutArea, ref);
      const fresh = hubStates.size === 0;
      for (let i = 0; i < count; i++) {
        const group = info.groups[i]!, target = (Math.PI * 2 * i) / Math.max(1, count);
        let hs = hubStates.get(group.id);
        if (!hs) { const existing = [...hubStates.values()].map((state) => state.offset); hs = { offset: fresh || existing.length === 0 ? target : gapAngle(existing, target) }; hubStates.set(group.id, hs); }
        if (safeDt > 0) {
          const delta = shortestAngle(target - hs.offset);
          if (Math.abs(delta) < 1e-4) hs.offset = target; else hs.offset += delta * alphaFor(0.12, safeDt);
        }
      }
      const center = { x: layoutArea.width / 2, y: layoutArea.height / 2 }, hubHw = (ORBIT_HUB_SIZE.width * scale) / 2, hubHh = (ORBIT_HUB_SIZE.height * scale) / 2, hubGap = GAP * scale;
      const maxMove = MAX_STEP * Math.max(1, safeDt * 60), boxes: HubBox[] = [];
      let lagNow = false;
      for (let i = 0; i < count; i++) {
        const group = info.groups[i]!, hs = hubStates.get(group.id)!, angle = orbitPhase + hs.offset;
        hubAngles.set(group.id, angle);
        const rects = hubRects(group, layoutFor(group, active.compact, ref, angle), info, active.compact, ref, angle, scale);
        const desired = placeHubOnOrbit(angle, hubOrbitRadii.rx, hubOrbitRadii.ry, center, hubHw, hubHh, bounds, hubGap, true, rects);
        const needsLimit = hs.x !== undefined && hs.y !== undefined && safeDt > 0 && Math.hypot(desired.x - hs.x, desired.y - hs.y) > maxMove + 1e-6;
        if (needsLimit) lagNow = true;
        const point = hs.x !== undefined && hs.y !== undefined && safeDt > 0 ? limitMove(hs.x, hs.y, desired.x, desired.y, maxMove) : desired;
        boxes.push({ id: group.id, x: point.x, y: point.y, hw: hubHw, hh: hubHh, rects });
      }
      resolveHubCollisions(boxes, layoutArea, bounds, hubGap);
      for (const box of boxes) {
        const hs = hubStates.get(box.id)!, rects = box.rects ?? [{ left: -box.hw, top: -box.hh }]; let cx = box.x, cy = box.y;
        if (safeDt > 0 && hs.x !== undefined && hs.y !== undefined) {
          const ox = hs.x, oy = hs.y, dist = Math.hypot(cx - ox, cy - oy);
          if (dist > maxMove + 1e-6 || !controlsClear(cx, cy, rects)) {
            const mcx = layoutArea.width / 2, mcy = layoutArea.height / 2;
            const coreClear = (x: number, y: number) => Math.abs(x - mcx) >= box.hw + CORE || Math.abs(y - mcy) >= box.hh + CORE;
            const wasInCore = !coreClear(ox, oy), oldPen = controlPenalty(ox, oy, rects);
            const okCtrl = (x: number, y: number) => controlsClear(x, y, rects) || (oldPen > 0 && controlPenalty(x, y, rects) < oldPen - 1e-6);
            const moveTo = (x: number, y: number) => okCtrl(x, y) && (coreClear(x, y) || (wasInCore && Math.hypot(x - mcx, y - mcy) > Math.hypot(ox - mcx, oy - mcy))) && Math.hypot(x - ox, y - oy) <= maxMove + 1e-6;
            const capped = limitMove(ox, oy, cx, cy, maxMove), dx = Math.max(-maxMove, Math.min(maxMove, cx - ox)), dy = Math.max(-maxMove, Math.min(maxMove, cy - oy));
            if (moveTo(capped.x, capped.y)) { cx = capped.x; cy = capped.y; } else if (moveTo(ox + dx, oy)) { cx = ox + dx; cy = oy; } else if (moveTo(ox, oy + dy)) { cx = ox; cy = oy + dy; } else { cx = ox; cy = oy; }
          }
        }
        hs.x = cx; hs.y = cy; hubs.set(box.id, { x: cx, y: cy });
      }
      hubsLag = lagNow; hubEntries = hubEntriesFor(hubs, scale);
    } else { hubStates.clear(); hubsLag = false; }
    const targetResult = info.hubsActive ? targetsFor(info, active.compact, scale, layoutArea, ref, 0, hubs, hubOrbitRadii, hubAngles) : targetsFor(info, active.compact, scale, layoutArea, ref);
    const targets = targetResult.targets;
    if (info.hubsActive && needsTransitCheck) {
      markTransitCards(info, states, targets, hubs, drag?.id, active.compact, scale, ref, bounds, effSize, forceTransit);
      needsTransitCheck = false; forceTransit = false;
    }
    const proposed = new Map<string, OrbitPoint>(), placed: Entry[] = [], skipSolve = new Set<string>();
    const maxMove = MAX_STEP * Math.max(1, safeDt * 60);
    for (const id of info.ordered) {
      const st = states.get(id); if (!st) continue;
      const size = effSize(st, active.compact, ref), hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
      const target = targets.get(id) ?? { x: layoutArea.width / 2, y: layoutArea.height / 2 }, corr = alphaFor(0.12, safeDt);
      let point: OrbitPoint;
      if (drag?.id === id) point = clampToBounds(drag.point.x, drag.point.y, hw, hh, bounds);
      else if (st.x === undefined || st.y === undefined) point = info.hubsActive ? clampToBounds(target.x, target.y, hw, hh, bounds) : freeSpot(target.x, target.y, hw, hh, placed, GAP * scale, layoutArea, bounds);
      else if (info.hubsActive) {
        if (!st.returning && !st.transit && !hubsLag && shouldBreakStall(st, id, info, hubs, target, hw, hh, bounds, safeDt, maxMove)) {
          st.transit = true; st.prevTx = undefined; st.prevTy = undefined;
        } else if (st.returning || st.transit || hubsLag) { st.stall = 0; st.stallDist = undefined; }
        const ownHub = st.transit && !info.satellite.get(id) ? hubs.get(st.node.groupId ?? "") : undefined;
        const aim = ownHub && safeDt <= 0.25 && st.x !== undefined && st.y !== undefined
          ? steerAround({ x: st.x, y: st.y }, target, [{ minX: ownHub.x - (ORBIT_HUB_SIZE.width * scale) / 2 - hw - 1, maxX: ownHub.x + (ORBIT_HUB_SIZE.width * scale) / 2 + hw + 1, minY: ownHub.y - (ORBIT_HUB_SIZE.height * scale) / 2 - hh - 1, maxY: ownHub.y + (ORBIT_HUB_SIZE.height * scale) / 2 + hh + 1 }])
          : target;
        const res = stepHubCard(st, Boolean(info.satellite.get(id)), aim, hw, hh, bounds, safeDt, maxMove);
        point = res.point; if (res.skipSolve) skipSolve.add(id);
      } else if (st.returning) {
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
      proposed.set(id, point); if (!skipSolve.has(id)) placed.push({ id, x: point.x, y: point.y, hw, hh, fixed: false });
    }
    const fromEntries = () => new Map(entries.map((e) => [e.id, { x: e.x, y: e.y }]));
    const skip = skipSolve.size > 0 ? skipSolve : undefined;
    let entries = solveAtScale(proposed, scale, layoutArea, bounds, active.compact, ref, true, 160, hubEntries, skip);
    if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 400, hubEntries, skip);
    if (info.hubsActive) { if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 1500, hubEntries, skip); }
    else {
      if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(targets, scale, layoutArea, bounds, active.compact, ref, true, 500, hubEntries, skip);
      if (hasConflict(entries, layoutArea, bounds)) entries = solveAtScale(fromEntries(), scale, layoutArea, bounds, active.compact, ref, true, 1500, hubEntries, skip);
    }
    const points: Record<string, OrbitPoint> = {}, hasReturning = [...states.values()].some((st) => st.returning);
    for (const e of entries) {
      const st = states.get(e.id); if (!st) continue;
      const target = targets.get(e.id); let x = e.x, y = e.y;
      if ((info.hubsActive || hasReturning) && drag?.id !== e.id && !st.returning && !st.transit && st.x !== undefined && st.y !== undefined && safeDt > 0) {
        const limited = limitMove(st.x, st.y, x, y, maxMove);
        const hitsEdge = limited.x - e.hw < -0.4 || limited.x + e.hw > bounds.width + 0.4 || limited.y - e.hh < -0.4 || limited.y + e.hh > bounds.height + 0.4;
        const hitsHub = !hasReturning && hubEntries.some((h) => Math.abs(limited.x - h.x) < e.hw + h.hw - 0.4 && Math.abs(limited.y - h.y) < e.hh + h.hh - 0.4);
        if (!hitsHub && !hitsEdge) { x = limited.x; y = limited.y; }
      }
      st.x = x; st.y = y; if (target) { st.prevTx = target.x; st.prevTy = target.y; } points[e.id] = { x, y };
    }
    for (const id of skipSolve) {
      const st = states.get(id), p = proposed.get(id), target = targets.get(id); if (!st || !p) continue;
      st.x = p.x; st.y = p.y; if (target) { st.prevTx = target.x; st.prevTy = target.y; } points[id] = { x: p.x, y: p.y };
    }
    if (!info.hubsActive) hubsNeedSettle = false;
    else if (hubsNeedSettle) {
      const nextSettle = updateHubSettle(states, skipSolve, hubResidual, hubStable, safeDt);
      hubsNeedSettle = nextSettle.hubsNeedSettle; hubResidual = nextSettle.hubResidual; hubStable = nextSettle.hubStable;
    }
    let anyConflict = false;
    const conflictTol = info.hubsActive ? 0.5 : 0.01;
    for (let i = 0; i < entries.length && !anyConflict; i += 1) for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!, b = entries[j]!;
      if (a.hub && b.hub) continue;
      if (!info.hubsActive && (a.hub || b.hub)) continue;
      const pa = a.hub ? { x: a.x, y: a.y } : points[a.id], pb = b.hub ? { x: b.x, y: b.y } : points[b.id];
      if (pa && pb && Math.abs(pa.x - pb.x) < a.hw + b.hw - conflictTol && Math.abs(pa.y - pb.y) < a.hh + b.hh - conflictTol) { anyConflict = true; break; }
    }
    for (const e of entries) {
      const st = states.get(e.id); if (!st || (!st.returning && !st.transit)) continue;
      const target = targets.get(e.id), p = points[e.id];
      if (info.hubsActive) {
        const size = effSize(st, active.compact, ref), ct = target ? clampToBounds(target.x, target.y, (size.width * scale) / 2, (size.height * scale) / 2, bounds) : undefined;
        if (!anyConflict && (!ct || (p && Math.hypot(ct.x - p.x, ct.y - p.y) < 1.5))) { st.returning = false; st.transit = false; }
      } else if (!anyConflict && (!target || (p && Math.hypot(target.x - p.x, target.y - p.y) < 1.5))) st.returning = false;
    }
    if (layoutArea.width < content.width || layoutArea.height < content.height) {
      let inside = true;
      for (const e of entries) {
        const st = states.get(e.id); if (!st) continue;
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
    if ([...states.values()].some((st) => st.returning || st.transit)) return true;
    const active = fit ?? (fit = computeFit(assignLayout()));
    if (Math.abs(scale - active.scale) > 0.002 || content.width > active.content.width + 0.5 || content.height > active.content.height + 0.5) return true;
    const info = assignLayout(); if (hubsNeedSettle || hubsLag) return true;
    if (info.hubsActive) {
      const count = info.groups.length;
      for (let i = 0; i < count; i++) { const hs = hubStates.get(info.groups[i]!.id), target = (Math.PI * 2 * i) / Math.max(1, count); if (!hs || Math.abs(shortestAngle(target - hs.offset)) > 1e-3) return true; }
    }
    return false;
  }
  return { setNodes, setStage, setDrag, step, settling };
}
