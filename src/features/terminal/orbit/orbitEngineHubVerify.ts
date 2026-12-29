import type { OrbitSize } from "./orbitTypes";
import { ORBIT_HUB_SIZE } from "./orbitTypes";
import { CORE, CTRL_H, CTRL_W, GAP, MARGIN, MIN_SCALE, SPEED } from "./orbitEngineGeom";
import type { HubGroup } from "./orbitEngineHub";
import type { LayoutInfo, NodeState } from "./orbitEngineLayout";
import {
  ClusterCache,
  computeOrbitFor,
  evaluateSettledPose,
  type EffSizeFn,
  type HubFit,
  type SettledPose,
} from "./orbitEngineHubLayout";

const VERIFY_OWN_MARGIN = 0.5;
const VERIFY_STEP_MAX = 2.95;

type CheckBox = { id: string; x: number; y: number; hw: number; hh: number; isHub: boolean; groupId?: string; isSat?: boolean };

function verifyPose(
  pose: SettledPose,
  groups: readonly HubGroup[],
  compact: boolean,
  scale: number,
  area: OrbitSize,
  ref: OrbitSize | null,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  effSize: EffSizeFn,
  ovEps: number,
): { ok: boolean; worstMargin: number } {
  const cx = area.width / 2, cy = area.height / 2;
  const hubHw = (ORBIT_HUB_SIZE.width * scale) / 2, hubHh = (ORBIT_HUB_SIZE.height * scale) / 2;
  const boxes: CheckBox[] = [];
  let worst = -Infinity;
  for (const group of groups) {
    const h = pose.hubs.get(group.id);
    if (!h) return { ok: false, worstMargin: Infinity };
    const b = Math.max(MARGIN - (h.x - hubHw), h.x + hubHw - (area.width - MARGIN), MARGIN - (h.y - hubHh), h.y + hubHh - (area.height - MARGIN));
    if (b > ovEps) return { ok: false, worstMargin: b };
    worst = Math.max(worst, b);
    const co = Math.min(hubHw + CORE - Math.abs(h.x - cx), hubHh + CORE - Math.abs(h.y - cy));
    if (co > ovEps) return { ok: false, worstMargin: co };
    worst = Math.max(worst, co);
    const ct = Math.min(CTRL_W - (h.x - hubHw), CTRL_H - (h.y - hubHh));
    if (ct > ovEps) return { ok: false, worstMargin: ct };
    worst = Math.max(worst, ct);
    boxes.push({ id: group.id, x: h.x, y: h.y, hw: hubHw, hh: hubHh, isHub: true, groupId: group.id });
  }
  for (const [id, p] of pose.points) {
    const st = states.get(id);
    if (!st) continue;
    const size = effSize(st, compact, ref);
    const hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
    const b = Math.max(-(p.x - hw), p.x + hw - area.width, -(p.y - hh), p.y + hh - area.height);
    if (b > ovEps) return { ok: false, worstMargin: b };
    worst = Math.max(worst, b);
    const co = Math.min(hw + CORE - Math.abs(p.x - cx), hh + CORE - Math.abs(p.y - cy));
    if (co > ovEps) return { ok: false, worstMargin: co };
    worst = Math.max(worst, co);
    const ct = Math.min(CTRL_W - (p.x - hw), CTRL_H - (p.y - hh));
    if (ct > ovEps) return { ok: false, worstMargin: ct };
    worst = Math.max(worst, ct);
    const isSat = Boolean(info.satellite.get(id));
    boxes.push({ id, x: p.x, y: p.y, hw, hh, isHub: false, groupId: st.node.groupId ?? "", isSat });
  }
  for (let i = 0; i < boxes.length; i += 1) {
    const a = boxes[i]!;
    for (let j = i + 1; j < boxes.length; j += 1) {
      const b = boxes[j]!;
      if (a.groupId === b.groupId) continue;
      const ov = Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y));
      if (ov > ovEps) return { ok: false, worstMargin: ov };
      worst = Math.max(worst, ov);
    }
    if (!a.isHub && !a.isSat && groups.length > 1) {
      const own = pose.hubs.get(a.groupId ?? "");
      if (!own) return { ok: false, worstMargin: Infinity };
      const ownDist = Math.hypot(a.x - own.x, a.y - own.y);
      for (const [otherId, otherHub] of pose.hubs) {
        if (otherId === a.groupId) continue;
        const diff = ownDist - Math.hypot(a.x - otherHub.x, a.y - otherHub.y);
        if (diff >= -VERIFY_OWN_MARGIN) return { ok: false, worstMargin: Infinity };
        worst = Math.max(worst, diff + VERIFY_OWN_MARGIN);
      }
    }
  }
  return { ok: true, worstMargin: worst };
}

function maxMoveBetween(a: SettledPose, b: SettledPose): number {
  let m = 0;
  for (const [id, pa] of a.points) {
    const pb = b.points.get(id);
    if (pb) m = Math.max(m, Math.hypot(pb.x - pa.x, pb.y - pa.y));
  }
  for (const [id, ha] of a.hubs) {
    const hb = b.hubs.get(id);
    if (hb) m = Math.max(m, Math.hypot(hb.x - ha.x, hb.y - ha.y));
  }
  return m;
}

function checkOrbitCandidate(
  orbit: { rx: number; ry: number },
  groups: readonly HubGroup[],
  compact: boolean,
  scale: number,
  area: OrbitSize,
  ref: OrbitSize | null,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): boolean {
  const large = states.size > 16;
  const phases = large ? 36 : 72;
  const maxDepth = large ? 2 : 6;
  const ovEps = 0.05;
  const dPhase = (Math.PI * 2) / phases;
  const evalAt = (phase: number) => evaluateSettledPose(groups, orbit, compact, scale, area, ref, phase, states, childrenByParent, effSize, cache);
  const checkSegment = (pA: number, poseA: SettledPose, mA: number, pB: number, poseB: SettledPose, mB: number, depth: number): boolean => {
    const move = maxMoveBetween(poseA, poseB);
    const stepEst = move * ((SPEED / 60) / Math.max(1e-9, pB - pA));
    if (stepEst > VERIFY_STEP_MAX) return false;
    if (depth >= maxDepth || move < 0.25) return true;
    const near = Math.max(mA, mB) > -move * 2.1 || stepEst > VERIFY_STEP_MAX * 0.8;
    if (!near) return true;
    const pMid = (pA + pB) / 2;
    const poseMid = evalAt(pMid);
    const vMid = verifyPose(poseMid, groups, compact, scale, area, ref, states, info, effSize, ovEps);
    if (!vMid.ok) return false;
    return (
      checkSegment(pA, poseA, mA, pMid, poseMid, vMid.worstMargin, depth + 1) &&
      checkSegment(pMid, poseMid, vMid.worstMargin, pB, poseB, mB, depth + 1)
    );
  };
  const poses: { phase: number; pose: SettledPose; margin: number }[] = [];
  for (let k = 0; k < phases; k += 1) {
    const phase = k * dPhase;
    const pose = evalAt(phase);
    const v = verifyPose(pose, groups, compact, scale, area, ref, states, info, effSize, ovEps);
    if (!v.ok) return false;
    poses.push({ phase, pose, margin: v.worstMargin });
  }
  for (let k = 0; k < phases; k += 1) {
    const a = poses[k]!;
    const b = poses[(k + 1) % phases]!;
    const pB = k + 1 < phases ? b.phase : Math.PI * 2;
    if (!checkSegment(a.phase, a.pose, a.margin, pB, b.pose, b.margin, 0)) return false;
  }
  return true;
}

export function verifyHubRevolution(
  groups: readonly HubGroup[],
  compact: boolean,
  scale: number,
  area: OrbitSize,
  ref: OrbitSize | null,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): { rx: number; ry: number } | null {
  if (area.width <= 0 || area.height <= 0) return null;
  const base = computeOrbitFor(area, groups, compact, scale, ref, states, childrenByParent, effSize, cache);
  const candidates: { rx: number; ry: number }[] = [{ rx: base.rx, ry: base.ry }];
  const gapThresh = states.size > 16 ? 20 : 1;
  if (base.rxMax - base.rx > gapThresh || base.ryMax - base.ry > gapThresh) {
    if (states.size <= 16) candidates.push({ rx: (base.rx + base.rxMax) / 2, ry: (base.ry + base.ryMax) / 2 });
    candidates.push({ rx: base.rxMax, ry: base.ryMax });
  } else if (states.size <= 16 && (base.rx > 2 || base.ry > 2)) {
    candidates.push({ rx: Math.max(0, base.rx - 2), ry: Math.max(0, base.ry - 2) });
  }
  for (const cand of candidates) {
    if (checkOrbitCandidate(cand, groups, compact, scale, area, ref, states, info, childrenByParent, effSize, cache)) {
      return cand;
    }
  }
  return null;
}

function growHubFit(
  stage: OrbitSize,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  ref: OrbitSize | null,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): HubFit {
  const fitW = stage.width > 0 ? stage.width : 1200;
  const fitH = stage.height > 0 ? stage.height : 760;
  const zeroStage = stage.width <= 0 || stage.height <= 0;
  let total = 0;
  for (const st of states.values()) {
    const sz = effSize(st, true, ref);
    total += (sz.width * MIN_SCALE + GAP) * (sz.height * MIN_SCALE + GAP);
  }
  let k = zeroStage ? 1 : Math.max(1.04, Math.sqrt((total + 4 * CORE * CORE) / 0.5 / Math.max(1, fitW * fitH)));
  let prevFail = zeroStage ? 0.5 : 1;
  let foundK = -1;
  let foundOrbit: { rx: number; ry: number } | null = null;
  const stepMul = states.size > 16 ? 1.1 : 1.07;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const area = { width: fitW * k, height: fitH * k };
    const orbit = verifyHubRevolution(info.groups, true, MIN_SCALE, area, ref, states, info, childrenByParent, effSize, cache);
    if (orbit) { foundK = k; foundOrbit = orbit; break; }
    prevFail = k;
    k *= stepMul;
  }
  if (foundK > 0 && foundOrbit) {
    let lo = prevFail, hi = foundK, bestOrbit = foundOrbit;
    const refineSteps = states.size > 16 ? 2 : 4;
    for (let i = 0; i < refineSteps; i += 1) {
      const mid = (lo + hi) / 2;
      const area = { width: fitW * mid, height: fitH * mid };
      const orbit = verifyHubRevolution(info.groups, true, MIN_SCALE, area, ref, states, info, childrenByParent, effSize, cache);
      if (orbit) { hi = mid; bestOrbit = orbit; } else lo = mid;
    }
    return { compact: true, scale: MIN_SCALE, content: { width: fitW * hi, height: fitH * hi }, orbit: bestOrbit };
  }
  const fallback = { width: fitW * k, height: fitH * k };
  const orbit = computeOrbitFor(fallback, info.groups, true, MIN_SCALE, ref, states, childrenByParent, effSize, cache);
  return { compact: true, scale: MIN_SCALE, content: fallback, orbit };
}

function refineScale(
  lo: number,
  hi: number,
  bestOrbit: { rx: number; ry: number },
  compact: boolean,
  stage: OrbitSize,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  ref: OrbitSize | null,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): { scale: number; orbit: { rx: number; ry: number } } {
  if (states.size > 16 || hi - lo < 0.005) return { scale: lo, orbit: bestOrbit };
  let a = lo, b = hi, orbit = bestOrbit;
  for (let i = 0; i < 3; i += 1) {
    const mid = (a + b) / 2;
    const hit = verifyHubRevolution(info.groups, compact, mid, stage, ref, states, info, childrenByParent, effSize, cache);
    if (hit) { a = mid; orbit = hit; } else b = mid;
  }
  return { scale: a, orbit };
}

export function computeHubFit(
  stage: OrbitSize,
  baseScaleValue: number,
  states: Map<string, NodeState>,
  info: LayoutInfo,
  ref: OrbitSize | null,
  childrenByParent: Map<string, string[]>,
  effSize: EffSizeFn,
  cache: ClusterCache,
): HubFit {
  if (stage.width > 0 && stage.height > 0) {
    let fullFit: HubFit | null = null;
    let s = baseScaleValue, prevFail = -1;
    while (s >= 0.72 - 1e-6) {
      const clamped = Math.max(0.72, s);
      const orbit = verifyHubRevolution(info.groups, false, clamped, stage, ref, states, info, childrenByParent, effSize, cache);
      if (orbit) {
        const refined = prevFail > clamped ? refineScale(clamped, prevFail, orbit, false, stage, states, info, ref, childrenByParent, effSize, cache) : { scale: clamped, orbit };
        fullFit = { compact: false, scale: refined.scale, content: { ...stage }, orbit: refined.orbit };
        break;
      }
      prevFail = clamped;
      const next = Math.max(0.72, s * 0.96);
      if (Math.abs(next - s) < 1e-6) break;
      s = next;
    }
    if (fullFit && (fullFit.scale >= 0.8 - 1e-6 || states.size <= 8)) return fullFit;
    const minOrbit = verifyHubRevolution(info.groups, true, MIN_SCALE, stage, ref, states, info, childrenByParent, effSize, cache);
    if (minOrbit) {
      let c = 1, cFail = -1;
      while (c >= MIN_SCALE - 1e-6) {
        const clamped = Math.max(MIN_SCALE, c);
        const orbit = clamped <= MIN_SCALE + 1e-6 ? minOrbit : verifyHubRevolution(info.groups, true, clamped, stage, ref, states, info, childrenByParent, effSize, cache);
        if (orbit) {
          const refined = cFail > clamped ? refineScale(clamped, cFail, orbit, true, stage, states, info, ref, childrenByParent, effSize, cache) : { scale: clamped, orbit };
          if (fullFit && (refined.scale < 0.8 - 1e-6 || refined.scale * 164 < fullFit.scale * 224 * 0.91)) return fullFit;
          return { compact: true, scale: refined.scale, content: { ...stage }, orbit: refined.orbit };
        }
        cFail = clamped;
        let next = Math.max(MIN_SCALE, c * 0.96);
        if (c > 0.8 + 1e-6 && next < 0.8 - 1e-6) next = 0.8;
        if (Math.abs(next - c) < 1e-6) break;
        c = next;
      }
    }
    if (fullFit) return fullFit;
  }
  return growHubFit(stage, states, info, ref, childrenByParent, effSize, cache);
}
