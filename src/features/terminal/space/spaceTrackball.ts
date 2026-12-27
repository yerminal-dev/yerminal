import type { SpaceQuat } from "./spaceModel";

export type SpaceVec3 = { x: number; y: number; z: number };
export type SpaceTrackballViewport = { width: number; height: number };

/** Shortest-path release glide state. */
export type SpaceTrackballGlide = {
  q: SpaceQuat;
  axis: SpaceVec3;
  omega: number;
  active: boolean;
};

export const ORBIT_VIEW_DEGREES = 35;
export const OPENING_TILT_DEGREES = -(90 - ORBIT_VIEW_DEGREES);
export const RELEASE_GLIDE_DECAY = 7;
export const RELEASE_GLIDE_MIN_SPEED = 0.3;
export const RELEASE_GLIDE_MAX_SPEED = 8;
export const RELEASE_GLIDE_STOP_SPEED = 0.15;

const DEG = Math.PI / 180;

export function quatIdentity(): SpaceQuat {
  return { x: 0, y: 0, z: 0, w: 1 };
}

export function quatNormalize(q: SpaceQuat): SpaceQuat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(n) || n < 1e-12) return quatIdentity();
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
}

/** Hamilton product a * b (apply b, then a). */
export function quatMultiply(a: SpaceQuat, b: SpaceQuat): SpaceQuat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export function quatAxisAngle(axis: SpaceVec3, angle: number): SpaceQuat {
  const len = Math.hypot(axis.x, axis.y, axis.z);
  if (!Number.isFinite(len) || len < 1e-12 || !Number.isFinite(angle)) return quatIdentity();
  const s = Math.sin(angle / 2) / len;
  return quatNormalize({ x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2) });
}

/** Rotate a 3D point by a unit quaternion. */
export function quatRotatePoint(q: SpaceQuat, point: SpaceVec3): SpaceVec3 {
  const u = quatNormalize(q);
  const vx = point.x;
  const vy = point.y;
  const vz = point.z;
  // t = 2 * (u.xyz x v), v' = v + u.w * t + (u.xyz x t)
  const tx = 2 * (u.y * vz - u.z * vy);
  const ty = 2 * (u.z * vx - u.x * vz);
  const tz = 2 * (u.x * vy - u.y * vx);
  return {
    x: vx + u.w * tx + (u.y * tz - u.z * ty),
    y: vy + u.w * ty + (u.z * tx - u.x * tz),
    z: vz + u.w * tz + (u.x * ty - u.y * tx),
  };
}

export function quatSlerp(a: SpaceQuat, b: SpaceQuat, t: number): SpaceQuat {
  const qa = quatNormalize(a);
  let qb = quatNormalize(b);
  const u = Math.min(1, Math.max(0, t));
  let dot = qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w;
  if (dot < 0) {
    qb = { x: -qb.x, y: -qb.y, z: -qb.z, w: -qb.w };
    dot = -dot;
  }
  if (dot > 0.9995) {
    return quatNormalize({
      x: qa.x + (qb.x - qa.x) * u,
      y: qa.y + (qb.y - qa.y) * u,
      z: qa.z + (qb.z - qa.z) * u,
      w: qa.w + (qb.w - qa.w) * u,
    });
  }
  const theta = Math.acos(Math.min(1, dot));
  const sinTheta = Math.sin(theta);
  const wa = Math.sin((1 - u) * theta) / sinTheta;
  const wb = Math.sin(u * theta) / sinTheta;
  return quatNormalize({
    x: qa.x * wa + qb.x * wb,
    y: qa.y * wa + qb.y * wb,
    z: qa.z * wa + qb.z * wb,
    w: qa.w * wa + qb.w * wb,
  });
}

/** Opening orientation: the disk is tilted back 55 degrees, a 35 degree view. */
export function openingOrientation(): SpaceQuat {
  return quatAxisAngle({ x: 1, y: 0, z: 0 }, OPENING_TILT_DEGREES * DEG);
}

/** Smoothly return from q to the opening orientation with a shortest-path slerp. */
export function returnToOpening(q: SpaceQuat, t: number): SpaceQuat {
  return quatSlerp(q, openingOrientation(), t);
}

function radiansPerPixel(viewport: SpaceTrackballViewport): number {
  const minSide = Math.max(1, Math.min(viewport.width || 1, viewport.height || 1));
  return Math.PI / minSide;
}

/**
 * Free trackball turn: the disk follows the pointer in every direction.
 * dx/dy are pointer pixels; no angle limit and no snapping.
 */
export function turnByDrag(
  q: SpaceQuat,
  dx: number,
  dy: number,
  viewport: SpaceTrackballViewport,
): SpaceQuat {
  const base = quatNormalize(q);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return base;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return base;
  const angle = length * radiansPerPixel(viewport);
  // Right-handed coordinates (x right, y up, z towards viewer): the axis is
  // perpendicular to the drag in the screen plane.
  const axis = { x: dy / length, y: dx / length, z: 0 };
  return quatNormalize(quatMultiply(quatAxisAngle(axis, angle), base));
}

/**
 * Start a short coast from the last drag segment (dx, dy in pixels over dt seconds).
 * Returns null when the release is too slow to glide.
 */
export function startReleaseGlide(
  q: SpaceQuat,
  dx: number,
  dy: number,
  dt: number,
  viewport: SpaceTrackballViewport,
): SpaceTrackballGlide | null {
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || !Number.isFinite(dt) || length < 1e-9 || dt <= 0) return null;
  const angle = length * radiansPerPixel(viewport);
  const omega = Math.min(RELEASE_GLIDE_MAX_SPEED, angle / dt);
  if (!Number.isFinite(omega) || omega <= RELEASE_GLIDE_MIN_SPEED) return null;
  return {
    q: quatNormalize(q),
    axis: { x: dy / length, y: dx / length, z: 0 },
    omega,
    active: true,
  };
}

/** Advance a release glide by dt seconds with exponential decay. */
export function stepReleaseGlide(glide: SpaceTrackballGlide, dt: number): SpaceTrackballGlide {
  const q = quatNormalize(glide.q);
  if (!glide.active || !Number.isFinite(dt) || dt <= 0) {
    return { q, axis: glide.axis, omega: glide.omega, active: glide.active };
  }
  const decayed = glide.omega * Math.exp(-RELEASE_GLIDE_DECAY * dt);
  // Exact angle travelled while omega decays exponentially.
  const angle = (glide.omega - decayed) / RELEASE_GLIDE_DECAY;
  const nextQ = angle > 1e-9 ? quatNormalize(quatMultiply(quatAxisAngle(glide.axis, angle), q)) : q;
  const active = decayed >= RELEASE_GLIDE_STOP_SPEED;
  return { q: nextQ, axis: glide.axis, omega: decayed, active };
}
