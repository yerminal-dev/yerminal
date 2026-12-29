import type { OrbitDrag, OrbitFrame, OrbitPoint, OrbitSize, OrbitSpeed } from "./orbitTypes";
import { alphaFor, clampToBounds, MAX_STEP, SPEED } from "./orbitEngineGeom";
import { nearestGapAngle, shortestAngle } from "./orbitEngineHub";
import type { LayoutInfo, NodeState } from "./orbitEngineLayout";
import { buildChildrenMap, ClusterCache, clusterRectsAtScale, evaluateSettledPose, placeHubSmooth, stepAroundHub, type EffSizeFn, type HubFit, type SettledPose } from "./orbitEngineHubLayout";
import { computeHubFit } from "./orbitEngineHubVerify";

export type LiveHub = { x: number; y: number; angle: number; framesLeft: number };

const MAX_TRANSIT_FRAMES = 155, MAX_SCALE_FRAMES = 45, TRANSIT_FAST_SPEED = 7.9, SNAP_EPS = 0.5, ANGLE_EPS = 1e-4;

export type HubRuntime = {
  hubs: Map<string, LiveHub>;
  cache: ClusterCache;
  fit: HubFit | null;
  lastCore: OrbitPoint | null;
  scaleFrames: number;
  pendingTransition: boolean;
  changedGroups: Set<string>;
  allTransition: boolean;
  prevCompact: boolean;
};

export function createHubRuntime(): HubRuntime {
  return { hubs: new Map(), cache: new ClusterCache(), fit: null, lastCore: null, scaleFrames: 0, pendingTransition: false, changedGroups: new Set(), allTransition: false, prevCompact: false };
}

function clampNoJump(oldX: number, oldY: number, x: number, y: number, hw: number, hh: number, bounds: OrbitSize): OrbitPoint {
  const minX = Math.min(oldX, hw), maxX = Math.max(oldX, bounds.width - hw);
  const minY = Math.min(oldY, hh), maxY = Math.max(oldY, bounds.height - hh);
  return { x: Math.max(minX, Math.min(maxX, x)), y: Math.max(minY, Math.min(maxY, y)) };
}

function advanceToward(cur: OrbitPoint, target: OrbitPoint, maxDist: number): OrbitPoint {
  const dx = target.x - cur.x, dy = target.y - cur.y, dist = Math.hypot(dx, dy);
  return dist <= maxDist || dist < 1e-6 ? { x: target.x, y: target.y } : { x: cur.x + (dx / dist) * maxDist, y: cur.y + (dy / dist) * maxDist };
}

function hubTargetPose(info: LayoutInfo, fit: HubFit, scale: number, orbitPhase: number, states: Map<string, NodeState>, childrenByParent: Map<string, string[]>, ref: OrbitSize | null, effSize: EffSizeFn, cache: ClusterCache): SettledPose {
  return evaluateSettledPose(info.groups, fit.orbit, fit.compact, scale, fit.content, ref, orbitPhase, states, childrenByParent, effSize, cache);
}

export function stepHubScene(params: {
  dt: number;
  options: { moving: boolean; speed: OrbitSpeed };
  stage: OrbitSize;
  states: Map<string, NodeState>;
  info: LayoutInfo;
  drag: OrbitDrag;
  scale: number;
  content: OrbitSize;
  orbitPhase: number;
  ref: OrbitSize | null;
  baseScale: (compact: boolean, ref: OrbitSize | null, area: OrbitSize) => number;
  effSize: EffSizeFn;
  runtime: HubRuntime;
}): { frame: OrbitFrame; scale: number; content: OrbitSize; orbitPhase: number } {
  const { dt, options, stage, states, info, drag, ref, baseScale, effSize, runtime } = params;
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const framesScale = safeDt > 0 ? Math.max(1, safeDt * 60) : 0;
  const childrenByParent = buildChildrenMap(info);

  if (!runtime.fit) {
    runtime.fit = computeHubFit(stage, baseScale(false, ref, stage), states, info, ref, childrenByParent, effSize, runtime.cache);
  }
  const active = runtime.fit;
  const isFresh = runtime.hubs.size === 0 && [...states.values()].every((st) => st.x === undefined || st.y === undefined);

  let scale = params.scale;
  if (isFresh || scale > active.scale) {
    scale = active.scale;
    runtime.scaleFrames = 0;
  } else if (Math.abs(active.scale - scale) <= 0.002) {
    scale = active.scale;
    runtime.scaleFrames = 0;
  } else if (safeDt > 0) {
    if (runtime.scaleFrames <= 0) runtime.scaleFrames = MAX_SCALE_FRAMES;
    const hubWait = runtime.pendingTransition ? MAX_TRANSIT_FRAMES : [...runtime.hubs.values()].reduce((m, h) => Math.max(m, h.framesLeft), 0);
    const rem = Math.max(1, runtime.scaleFrames, hubWait);
    const eased = hubWait > 0 ? scale + (active.scale - scale) * Math.min(1, framesScale / rem) : scale + (active.scale - scale) * alphaFor(0.12, safeDt);
    const minStep = (active.scale - scale) * Math.min(1, framesScale / rem);
    scale = Math.min(active.scale, Math.max(eased, scale + minStep));
    runtime.scaleFrames = Math.max(0, runtime.scaleFrames - framesScale);
    if (Math.abs(active.scale - scale) < 0.002 || (runtime.scaleFrames <= 0 && hubWait <= 0)) {
      scale = active.scale;
      runtime.scaleFrames = 0;
    }
  }

  let content = params.content;
  const layoutArea = active.content;
  if (isFresh || content.width < layoutArea.width || content.height < layoutArea.height) {
    content = { ...layoutArea };
  }

  let orbitPhase = params.orbitPhase;
  if (options.moving && !drag && safeDt > 0) {
    orbitPhase += SPEED * options.speed * safeDt;
  }

  // Remove stale hubs.
  const activeIds = new Set(info.groups.map((g) => g.id));
  for (const id of [...runtime.hubs.keys()]) {
    if (!activeIds.has(id)) runtime.hubs.delete(id);
  }

  const count = Math.max(1, info.groups.length);
  const center = { x: layoutArea.width / 2, y: layoutArea.height / 2 };
  if (!isFresh && runtime.lastCore) {
    const shiftX = center.x - runtime.lastCore.x, shiftY = center.y - runtime.lastCore.y;
    if (Math.abs(shiftX) > 1e-6 || Math.abs(shiftY) > 1e-6) {
      for (const h of runtime.hubs.values()) { h.x += shiftX; h.y += shiftY; }
      for (const [id, st] of states) {
        if (drag?.id === id || st.x === undefined || st.y === undefined) continue;
        st.x += shiftX; st.y += shiftY;
        if (st.prevTx !== undefined) st.prevTx += shiftX;
        if (st.prevTy !== undefined) st.prevTy += shiftY;
      }
    }
  }
  runtime.lastCore = { x: center.x, y: center.y };
  const rx = active.orbit.rx, ry = active.orbit.ry;
  const settledNow = hubTargetPose(info, active, scale, orbitPhase, states, childrenByParent, ref, effSize, runtime.cache);

  // Initialize or trigger hub transitions.
  const liveHubs = new Map<string, OrbitPoint>();
  const hubDeltas = new Map<string, OrbitPoint>();
  const liveCardTargets = new Map<string, OrbitPoint>();

  const hadExistingHubs = runtime.hubs.size > 0;
  for (let i = 0; i < info.groups.length; i += 1) {
    const group = info.groups[i]!;
    const targetAngle = orbitPhase + (Math.PI * 2 * i) / count;
    const targetPos = settledNow.hubs.get(group.id)!;
    let hs = runtime.hubs.get(group.id);
    if (!hs) {
      const existingAngles = [...runtime.hubs.values()].map((h) => h.angle);
      const startAngle = hadExistingHubs && existingAngles.length > 0 ? nearestGapAngle(existingAngles, targetAngle) : targetAngle;
      const startCluster = runtime.cache.get(group, startAngle, active.compact, ref, states, childrenByParent, effSize);
      const startPos = placeHubSmooth(startAngle, rx, ry, center, clusterRectsAtScale(startCluster, scale));
      const needsMove = Math.abs(shortestAngle(targetAngle - startAngle)) > ANGLE_EPS || Math.hypot(targetPos.x - startPos.x, targetPos.y - startPos.y) > SNAP_EPS;
      hs = { x: startPos.x, y: startPos.y, angle: startAngle, framesLeft: needsMove ? MAX_TRANSIT_FRAMES : 0 };
      runtime.hubs.set(group.id, hs);
      hubDeltas.set(group.id, { x: 0, y: 0 });
    } else {
      const oldX = hs.x, oldY = hs.y;
      if (options.moving && !drag && safeDt > 0) {
        hs.angle += SPEED * options.speed * safeDt;
      }
      const dAngle = shortestAngle(targetAngle - hs.angle);
      const distToTarget = Math.hypot(targetPos.x - hs.x, targetPos.y - hs.y);
      if (runtime.pendingTransition && (Math.abs(dAngle) > ANGLE_EPS || distToTarget > SNAP_EPS)) {
        const est = Math.abs(dAngle) > ANGLE_EPS
          ? MAX_TRANSIT_FRAMES
          : Math.min(MAX_TRANSIT_FRAMES, Math.max(1, Math.ceil(distToTarget / 2.4)));
        hs.framesLeft = est;
      }
      if (hs.framesLeft > 0 && safeDt > 0) {
        const oldAngle = hs.angle;
        const rem = Math.max(1, hs.framesLeft);
        const tangentR = Math.max(1, Math.hypot(rx * Math.sin(hs.angle), ry * Math.cos(hs.angle)));
        const outerR = tangentR + 140 * scale;
        const hubCap = options.moving ? MAX_STEP - 0.45 : MAX_STEP - 0.08;
        const capAtMaxStep = distToTarget <= (hubCap - 0.1) * rem;
        let angStep = 0;
        if (Math.abs(dAngle) > ANGLE_EPS) {
          const maxAngPerFrame = capAtMaxStep ? (hubCap * 0.96) / tangentR : Math.max(hubCap / tangentR, Math.abs(dAngle) / rem);
          angStep = Math.min(Math.abs(dAngle), maxAngPerFrame * framesScale);
          hs.angle = oldAngle + Math.sign(dAngle) * angStep;
        } else {
          hs.angle = targetAngle;
        }
        let liveCluster = runtime.cache.get(group, hs.angle, active.compact, ref, states, childrenByParent, effSize);
        let desiredPos = placeHubSmooth(hs.angle, rx, ry, center, clusterRectsAtScale(liveCluster, scale));
        const dPos = Math.hypot(desiredPos.x - hs.x, desiredPos.y - hs.y);
        const maxPosPerFrame = capAtMaxStep ? Math.max(hubCap, dPos / rem) : Math.max(hubCap, dPos / rem);
        let moved = advanceToward(hs, desiredPos, (capAtMaxStep ? hubCap : maxPosPerFrame) * framesScale);
        if (capAtMaxStep && angStep > 1e-6 && Math.abs(dAngle) * outerR <= (hubCap - 0.25) * rem) {
          const prevCluster = runtime.cache.get(group, oldAngle, active.compact, ref, states, childrenByParent, effSize);
          let curAngStep = angStep;
          const limit = hubCap * framesScale;
          for (let k = 0; k < 2; k += 1) {
            let maxCardMove = Math.hypot(moved.x - oldX, moved.y - oldY);
            for (const [cid, off] of liveCluster.offsets) {
              const pOff = prevCluster.offsets.get(cid);
              if (pOff) maxCardMove = Math.max(maxCardMove, Math.hypot((moved.x + off.x * scale) - (oldX + pOff.x * scale), (moved.y + off.y * scale) - (oldY + pOff.y * scale)));
            }
            if (maxCardMove <= limit) break;
            const t = (limit / maxCardMove) * 0.95;
            curAngStep *= t;
            hs.angle = oldAngle + Math.sign(dAngle) * curAngStep;
            liveCluster = runtime.cache.get(group, hs.angle, active.compact, ref, states, childrenByParent, effSize);
            desiredPos = placeHubSmooth(hs.angle, rx, ry, center, clusterRectsAtScale(liveCluster, scale));
            moved = advanceToward(hs, desiredPos, Math.hypot(moved.x - oldX, moved.y - oldY) * t);
          }
        }
        hs.x = moved.x; hs.y = moved.y;
        hs.framesLeft = Math.max(0, hs.framesLeft - framesScale);
        const finalDist = Math.hypot(targetPos.x - hs.x, targetPos.y - hs.y);
        const finalAng = Math.abs(shortestAngle(targetAngle - hs.angle));
        const canSnap = Math.hypot(targetPos.x - oldX, targetPos.y - oldY) <= (capAtMaxStep ? hubCap : maxPosPerFrame) * framesScale + 1e-6;
        if (hs.framesLeft <= 0 || (finalDist <= SNAP_EPS && finalAng <= ANGLE_EPS && canSnap)) {
          hs.angle = targetAngle; hs.x = targetPos.x; hs.y = targetPos.y; hs.framesLeft = 0;
        }
      } else if (hs.framesLeft <= 0) { hs.angle = targetAngle; hs.x = targetPos.x; hs.y = targetPos.y; }
      hubDeltas.set(group.id, { x: hs.x - oldX, y: hs.y - oldY });
    }
    liveHubs.set(group.id, { x: hs.x, y: hs.y });
    const cluster = runtime.cache.get(group, hs.angle, active.compact, ref, states, childrenByParent, effSize);
    for (const [id, off] of cluster.offsets) {
      liveCardTargets.set(id, { x: hs.x + off.x * scale, y: hs.y + off.y * scale });
    }
  }

  // Trigger bounded transitions for cards whose position actually differs from their live target.
  if (runtime.pendingTransition) {
    for (const id of info.ordered) {
      const st = states.get(id);
      if (!st || drag?.id === id || st.returning || st.x === undefined || st.y === undefined) continue;
      const target = liveCardTargets.get(id);
      if (!target) continue;
      const gId = st.node.groupId ?? "";
      const dist = Math.hypot(target.x - st.x, target.y - st.y);
      const isTouched = runtime.allTransition || Boolean(st.regrouped) || runtime.changedGroups.has(gId);
      const enterThresh = isTouched ? SNAP_EPS : MAX_STEP - 0.05;
      if (dist > enterThresh) {
        st.transitFrames = MAX_TRANSIT_FRAMES;
        st.transitFast = isTouched || Boolean(st.transitFast);
      } else {
        st.transitFrames = 0;
        st.transitFast = false;
      }
    }
    runtime.pendingTransition = false;
    runtime.changedGroups.clear();
    runtime.allTransition = false;
  }
  runtime.prevCompact = active.compact;

  const points: Record<string, OrbitPoint> = {};
  const bounds = layoutArea;

  for (const id of info.ordered) {
    const st = states.get(id);
    if (!st) continue;
    const size = effSize(st, active.compact, ref);
    const hw = (size.width * scale) / 2, hh = (size.height * scale) / 2;
    const target = liveCardTargets.get(id) ?? settledNow.points.get(id) ?? center;
    let point: OrbitPoint;

    if (drag?.id === id) {
      point = clampToBounds(drag.point.x, drag.point.y, hw, hh, content);
      st.returning = false;
      st.transitFrames = 0;
      st.transitFast = false;
    } else if (st.x === undefined || st.y === undefined) {
      point = { x: target.x, y: target.y };
      st.returning = false;
      st.transitFrames = 0;
      st.transitFast = false;
    } else if (st.returning) {
      if (safeDt <= 0) {
        point = { x: st.x, y: st.y };
      } else {
        if (!st.retOffset || !st.retDur) {
          const dx = st.x - target.x, dy = st.y - target.y;
          st.retOffset = { x: dx, y: dy };
          st.retElapsed = 0;
          st.retDur = Math.max(12, Math.min(48, Math.round(Math.hypot(dx, dy) / 18) + 12)) / 60;
        }
        st.retElapsed = (st.retElapsed ?? 0) + safeDt;
        const u = Math.min(1, st.retElapsed / st.retDur);
        const ease = 0.14 * u + 0.86 * (3 * u * u - 2 * u * u * u);
        const nx = target.x + st.retOffset.x * (1 - ease);
        const ny = target.y + st.retOffset.y * (1 - ease);
        const close = u >= 1 || Math.hypot(target.x - nx, target.y - ny) < 0.75;
        point = close ? { x: target.x, y: target.y } : clampNoJump(st.x, st.y, nx, ny, hw, hh, content);
        if (close) { st.returning = false; st.retOffset = undefined; st.retElapsed = undefined; st.retDur = undefined; }
      }
    } else if ((st.transitFrames ?? 0) > 0) {
      if (safeDt <= 0) {
        point = { x: st.x, y: st.y };
      } else {
        const rem = Math.max(1, st.transitFrames!);
        const gId = st.node.groupId ?? "";
        const hd = st.transitFast && !st.regrouped ? hubDeltas.get(gId) : undefined;
        const baseX = st.x + (hd?.x ?? 0), baseY = st.y + (hd?.y ?? 0);
        const dist = Math.hypot(target.x - baseX, target.y - baseY);
        const minSpeed = dist / rem;
        const capSpeed = st.transitFast ? Math.max(5.5, Math.min(TRANSIT_FAST_SPEED, dist / 10)) : MAX_STEP;
        const speedPerFrame = Math.max(capSpeed, minSpeed);
        const hdMag = hd ? Math.hypot(hd.x, hd.y) : 0;
        const stepCap = Math.max(1, speedPerFrame * framesScale - hdMag);
        const ownHub = !st.regrouped && !info.satellite.get(id) ? liveHubs.get(gId) : undefined;
        const moved = ownHub
          ? stepAroundHub({ x: baseX, y: baseY }, target, ownHub, hw, hh, scale, stepCap, bounds)
          : advanceToward({ x: baseX, y: baseY }, target, stepCap);
        st.transitFrames = Math.max(0, st.transitFrames! - framesScale);
        const remDist = Math.hypot(target.x - moved.x, target.y - moved.y);
        if (st.transitFrames <= 0 || remDist <= 1e-6 || (remDist <= SNAP_EPS && Math.hypot(target.x - st.x, target.y - st.y) <= stepCap + 1e-6)) {
          point = { x: target.x, y: target.y };
          st.transitFrames = 0;
          st.transitFast = false;
          st.regrouped = false;
        } else {
          point = clampNoJump(st.x, st.y, moved.x, moved.y, hw, hh, content);
        }
      }
    } else {
      point = { x: target.x, y: target.y };
    }

    st.x = point.x;
    st.y = point.y;
    st.prevTx = target.x;
    st.prevTy = target.y;
    points[id] = { x: point.x, y: point.y };
  }

  // Shrink content back to layoutArea once every card and hub fits inside it.
  if (layoutArea.width < content.width || layoutArea.height < content.height) {
    let inside = true;
    for (const id of info.ordered) {
      const st = states.get(id), p = points[id];
      if (!st || !p) continue;
      const sz = effSize(st, active.compact, ref);
      const hw = (sz.width * scale) / 2, hh = (sz.height * scale) / 2;
      if (p.x - hw < -0.5 || p.x + hw > layoutArea.width + 0.5 || p.y - hh < -0.5 || p.y + hh > layoutArea.height + 0.5) {
        inside = false;
        break;
      }
    }
    if (inside) content = { ...layoutArea };
  }

  const hubOut: Record<string, OrbitPoint> = {};
  for (const [id, p] of liveHubs) hubOut[id] = { x: p.x, y: p.y };

  return {
    frame: {
      points,
      hubs: hubOut,
      scale,
      core: { x: bounds.width / 2, y: bounds.height / 2 },
      rings: [{ rx: active.orbit.rx, ry: active.orbit.ry }],
      compact: active.compact,
      content: { ...content },
    },
    scale,
    content,
    orbitPhase,
  };
}

export function isHubSettling(
  states: Map<string, NodeState>,
  info: LayoutInfo,
  scale: number,
  content: OrbitSize,
  runtime: HubRuntime,
  stage: OrbitSize,
  ref: OrbitSize | null,
  baseScale: (compact: boolean, ref: OrbitSize | null, area: OrbitSize) => number,
  effSize: EffSizeFn,
): boolean {
  if (runtime.pendingTransition) return true;
  if (!runtime.fit) {
    runtime.fit = computeHubFit(stage, baseScale(false, ref, stage), states, info, ref, buildChildrenMap(info), effSize, runtime.cache);
  }
  const active = runtime.fit;
  if (Math.abs(scale - active.scale) > 0.002) return true;
  if (content.width > active.content.width + 0.5 || content.height > active.content.height + 0.5) return true;
  for (const st of states.values()) {
    if (st.returning || (st.transitFrames ?? 0) > 0) return true;
  }
  for (const group of info.groups) {
    const hs = runtime.hubs.get(group.id);
    if (!hs || hs.framesLeft > 0) return true;
  }
  return false;
}
