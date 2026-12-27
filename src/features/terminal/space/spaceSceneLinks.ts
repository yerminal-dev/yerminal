import { mixColors, type RgbColor } from "./spaceColors";
import type { SpaceFrameSnapshot } from "./spaceFrame";
import type { SpaceMotion } from "./spaceModel";
import type { SceneBody } from "./spaceSceneModel";
import { css, type ScenePalette } from "./spaceScenePalette";

const TAU = Math.PI * 2;
const BEAD_SECONDS = { calm: 4.4, lively: 2.7 } as const;
export const BREATH_SECONDS = { calm: 5.6, lively: 3.6 } as const;
export const BREATH_DEPTH = { calm: 0.1, lively: 0.16 } as const;

export type SceneMotion = {
  /** Animation clock in seconds; it only advances while the loop runs. */
  time: number;
  motion: SpaceMotion;
  /** 0..1: how far the hovered family stands out. */
  familyMix: number;
  familyRoot: string | null;
};

type Point = readonly [number, number];

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount;

/** Slow sine in -depth..depth that waiting cards and their links share. */
export function breath(motion: SceneMotion): number {
  if (motion.motion === "off") return 0;
  return BREATH_DEPTH[motion.motion] * Math.sin((motion.time * TAU) / BREATH_SECONDS[motion.motion]);
}

function linkEmphasis(motion: SceneMotion, first: SceneBody, second: SceneBody): number {
  if (motion.familyMix <= 0) return 1;
  const inside = first.card.rootId === motion.familyRoot && second.card.rootId === motion.familyRoot;
  return inside ? 1 + 0.28 * motion.familyMix : 1 - 0.5 * motion.familyMix;
}

function bezierPoint(a: number, b: number, c: number, d: number, u: number): number {
  const v = 1 - u;
  return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d;
}

/** Side-to-side curve from the parent's near edge to the child's near edge. */
function sideCurve(parent: SceneBody, child: SceneBody, bend: number) {
  const right = child.cx >= parent.cx;
  const x0 = right ? parent.cx + parent.rw : parent.cx - parent.rw;
  const x1 = right ? child.cx - child.rw : child.cx + child.rw;
  return { x0, y0: parent.cy, mx: x0 + (x1 - x0) * bend, x1, y1: child.cy };
}

/** Bowed centre-to-centre curve; the cards cover its ends, so it never jumps between card sides. */
function orbitCurve(parent: SceneBody, child: SceneBody) {
  const dx = child.cx - parent.cx;
  const dy = child.cy - parent.cy;
  return { mx: parent.cx + dx * 0.5 + dy * 0.1, my: parent.cy + dy * 0.5 - dx * 0.1 };
}

type LaneRoute = { kind: "rail"; railY: number; lastX: number } | { kind: "fork"; midY: number } | { kind: "curve" };

/** How a parent reaches its children in Lanes: a rail above them, a fork below the parent, or a plain curve. */
export function laneRoute(parent: SceneBody, kids: readonly SceneBody[], zoom: number): LaneRoute {
  const kidTop = Math.min(...kids.map((kid) => kid.cy - kid.rh));
  if (parent.card.kind === "lead") {
    const firstX = Math.min(...kids.map((kid) => kid.cx));
    const top = parent.cy - parent.rh + 5;
    if (firstX > parent.cx + parent.rw * 0.55 && kidTop > top) {
      return { kind: "rail", railY: clamp(kidTop - Math.max(6.5, 36 * zoom), top, kidTop - 5), lastX: Math.max(...kids.map((kid) => kid.cx)) };
    }
  }
  const bottom = parent.cy + parent.rh;
  return kidTop > bottom + 4 ? { kind: "fork", midY: (bottom + kidTop) / 2 } : { kind: "curve" };
}

function linkPolyline(layout: SpaceFrameSnapshot["layout"], parent: SceneBody, child: SceneBody, route: LaneRoute | undefined): Point[] {
  const points: Point[] = [];
  if (layout === "orbit") {
    const { mx, my } = orbitCurve(parent, child);
    for (let i = 0; i <= 24; i += 1) {
      const u = i / 24;
      const v = 1 - u;
      const x = v * v * parent.cx + 2 * v * u * mx + u * u * child.cx;
      const y = v * v * parent.cy + 2 * v * u * my + u * u * child.cy;
      const covered = (body: SceneBody) => Math.abs(x - body.cx) <= body.rw && Math.abs(y - body.cy) <= body.rh;
      if (!covered(parent) && !covered(child)) points.push([x, y]);
    }
    return points;
  }
  const top: Point = [child.cx, child.cy - child.rh];
  if (route?.kind === "rail") return [[parent.cx + parent.rw, route.railY], [child.cx, route.railY], top];
  if (route?.kind === "fork") return [[parent.cx, parent.cy + parent.rh], [parent.cx, route.midY], [child.cx, route.midY], top];
  const curve = sideCurve(parent, child, layout === "lanes" ? 0.5 : 0.48);
  for (let i = 0; i <= 12; i += 1) {
    const u = i / 12;
    points.push([bezierPoint(curve.x0, curve.mx, curve.mx, curve.x1, u), bezierPoint(curve.y0, curve.y0, curve.y1, curve.y1, u)]);
  }
  return points;
}

export function pointAlong(points: readonly Point[], amount: number): Point | null {
  if (points.length < 2) return null;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const length = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    lengths.push(length);
    total += length;
  }
  let left = clamp(amount, 0, 1) * total;
  for (let i = 0; i < lengths.length; i += 1) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const u = lengths[i] > 1e-4 ? clamp(left / lengths[i], 0, 1) : 1;
      return [lerp(points[i][0], points[i + 1][0], u), lerp(points[i][1], points[i + 1][1], u)];
    }
    left -= lengths[i];
  }
  return points[points.length - 1];
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

function outside(parent: SceneBody, child: SceneBody, view: { width: number; height: number }): boolean {
  return (child.cx + child.rw < -60 && parent.cx + parent.rw < -60)
    || (child.cx - child.rw > view.width + 60 && parent.cx - parent.rw > view.width + 60)
    || (child.cy + child.rh < -60 && parent.cy + parent.rh < -60)
    || (child.cy - child.rh > view.height + 60 && parent.cy - parent.rh > view.height + 60);
}

/** Stable per-card offset, so the beads of one parent do not travel in step. */
function flowSeed(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) / 4294967296;
}

export function drawSceneLinks(
  ctx: CanvasRenderingContext2D,
  snapshot: SpaceFrameSnapshot,
  bodies: readonly SceneBody[],
  palette: ScenePalette,
  motion: SceneMotion,
  alpha: number,
): void {
  if (alpha <= 0.01) return;
  const base = mixColors(palette.border, palette.text, 0.28);
  const hotColor = mixColors(base, palette.amber, 0.62);
  const swell = breath(motion) * 0.5;
  const routes = new Map<SceneBody, LaneRoute>();
  const stroke = (color: RgbColor, opacity: number, width: number) => {
    ctx.strokeStyle = css(color, opacity * alpha);
    ctx.lineWidth = width;
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (snapshot.layout === "lanes") {
    const families = new Map<SceneBody, SceneBody[]>();
    for (const body of bodies) {
      if (!body.parent) continue;
      const kids = families.get(body.parent);
      if (kids) kids.push(body);
      else families.set(body.parent, [body]);
    }
    for (const [parent, kids] of families) {
      const route = laneRoute(parent, kids, snapshot.camera.z);
      routes.set(parent, route);
      if (route.kind === "curve") continue;
      const share = linkEmphasis(motion, parent, kids[0]);
      const rail = route.kind === "rail";
      const parentHot = parent.card.waits;
      stroke(!rail && parentHot ? hotColor : base, (!rail && parentHot ? 0.78 : 0.58) * share, 1.25);
      ctx.beginPath();
      if (route.kind === "rail") {
        ctx.moveTo(parent.cx + parent.rw, route.railY);
        ctx.lineTo(route.lastX, route.railY);
      } else {
        const xs = [parent.cx, ...kids.map((kid) => kid.cx)];
        ctx.moveTo(parent.cx, parent.cy + parent.rh);
        ctx.lineTo(parent.cx, route.midY);
        ctx.moveTo(Math.min(...xs), route.midY);
        ctx.lineTo(Math.max(...xs), route.midY);
      }
      ctx.stroke();
      const y = route.kind === "rail" ? route.railY : route.midY;
      for (const kid of kids) {
        const hot = kid.card.state === "waiting" || (rail && kid.card.waits);
        stroke(hot ? hotColor : base, (hot ? 0.85 + swell : 0.58) * linkEmphasis(motion, parent, kid), hot ? 1.45 : 1.25);
        ctx.beginPath();
        if (hot && rail) ctx.moveTo(parent.cx + parent.rw, y);
        else ctx.moveTo(kid.cx, y);
        ctx.lineTo(kid.cx, y);
        ctx.lineTo(kid.cx, kid.cy - kid.rh);
        ctx.stroke();
      }
      if (rail) {
        ctx.fillStyle = css(parentHot ? hotColor : base, 0.78 * alpha);
        dot(ctx, parent.cx + parent.rw, y, 1.9);
      }
    }
  }

  for (const child of bodies) {
    const parent = child.parent;
    if (!parent || outside(parent, child, snapshot.viewport)) continue;
    const route = routes.get(parent);
    if (route && route.kind !== "curve") continue;
    const hot = child.card.state === "waiting" || child.card.waits;
    const share = linkEmphasis(motion, parent, child);
    const color = hot ? hotColor : base;
    stroke(color, (hot ? 0.84 + swell : 0.56) * share, (hot ? 1.45 : 1.25) + (share > 1 ? 0.3 * motion.familyMix : 0));
    ctx.beginPath();
    if (snapshot.layout === "orbit") {
      const { mx, my } = orbitCurve(parent, child);
      ctx.moveTo(parent.cx, parent.cy);
      ctx.quadraticCurveTo(mx, my, child.cx, child.cy);
      ctx.stroke();
      continue;
    }
    const curve = sideCurve(parent, child, snapshot.layout === "lanes" ? 0.5 : 0.48);
    ctx.moveTo(curve.x0, curve.y0);
    ctx.bezierCurveTo(curve.mx, curve.y0, curve.mx, curve.y1, curve.x1, curve.y1);
    ctx.stroke();
    if (snapshot.layout === "lanes") continue;
    ctx.fillStyle = css(color, 0.72 * alpha * share);
    dot(ctx, curve.x0, curve.y0, 1.7);
  }

  if (motion.motion === "off") return;
  const lively = motion.motion === "lively";
  const beadColor = mixColors(palette.violet, palette.text, 0.22);
  for (const child of bodies) {
    const parent = child.parent;
    if (!parent || child.card.state !== "running" || outside(parent, child, snapshot.viewport)) continue;
    const line = linkPolyline(snapshot.layout, parent, child, routes.get(parent));
    const share = Math.min(1, linkEmphasis(motion, parent, child));
    const at = (flowSeed(child.card.id) * 7.13 + motion.time / BEAD_SECONDS[motion.motion]) % 1;
    // Two fading dots trail the bead, so the direction of the work reads at a glance.
    for (const [back, radius, opacity] of [[0.048, 1.1, 0.18], [0.024, 1.5, 0.34], [0, lively ? 1.9 : 1.7, 1]]) {
      const point = at - back > 0 ? pointAlong(line, at - back) : null;
      if (!point) continue;
      ctx.fillStyle = css(beadColor, (lively ? 0.9 : 0.74) * opacity * share * alpha);
      dot(ctx, point[0], point[1], radius);
    }
  }
}

/** The shared circle and one ring per lead, in the turned plane. */
export function drawSceneRings(ctx: CanvasRenderingContext2D, snapshot: SpaceFrameSnapshot, palette: ScenePalette, alpha: number): void {
  if (alpha <= 0.01 || snapshot.rings.length === 0) return;
  const { camera } = snapshot;
  const color = mixColors(palette.border, palette.text, 0.14);
  ctx.lineWidth = 1;
  for (const ring of snapshot.rings) {
    const shared = ring.kind === "shared";
    ctx.strokeStyle = css(color, (shared ? 0.4 : 0.55) * alpha);
    ctx.beginPath();
    let sumX = 0;
    let sumY = 0;
    ring.points.forEach((point, index) => {
      const x = (point.x - camera.x) * camera.z;
      const y = (point.y - camera.y) * camera.z;
      if (index === 0) ctx.moveTo(x, y);
      else {
        ctx.lineTo(x, y);
        sumX += x;
        sumY += y;
      }
    });
    ctx.stroke();
    if (!shared || ring.points.length < 2) continue;
    ctx.fillStyle = css(color, 0.5 * alpha);
    dot(ctx, sumX / (ring.points.length - 1), sumY / (ring.points.length - 1), 2);
  }
}

/** One faint rule between neighbouring lanes, a third of the way down the gap. */
export function drawLaneRules(
  ctx: CanvasRenderingContext2D,
  snapshot: SpaceFrameSnapshot,
  groupIds: readonly { readonly ids: readonly string[] }[],
  palette: ScenePalette,
  alpha: number,
): void {
  if (snapshot.layout !== "lanes" || alpha <= 0.02) return;
  const { camera } = snapshot;
  const rects = snapshot.overview().rects;
  const spans = groupIds.map(({ ids }) => {
    let top = Infinity;
    let bottom = -Infinity;
    for (const id of ids) {
      const rect = rects[id];
      if (!rect) continue;
      top = Math.min(top, rect.y);
      bottom = Math.max(bottom, rect.y + rect.height);
    }
    return { top, bottom };
  }).filter((span) => Number.isFinite(span.top));
  let left = Infinity;
  let right = -Infinity;
  for (const rect of Object.values(rects)) {
    left = Math.min(left, rect.x);
    right = Math.max(right, rect.x + rect.width);
  }
  ctx.strokeStyle = css(mixColors(palette.border, palette.text, 0.12), 0.26 * alpha);
  ctx.lineWidth = 1;
  for (let i = 1; i < spans.length; i += 1) {
    const world = spans[i - 1].bottom + (spans[i].top - spans[i - 1].bottom) * 0.34;
    const y = Math.round((world - camera.y) * camera.z) + 0.5;
    ctx.beginPath();
    ctx.moveTo((left - camera.x) * camera.z, y);
    ctx.lineTo((right - camera.x) * camera.z, y);
    ctx.stroke();
  }
}
