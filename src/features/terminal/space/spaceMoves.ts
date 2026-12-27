import type { SpacePose, SpaceQuat } from "./spaceModel";
import { quatSlerp, stepReleaseGlide, type SpaceTrackballGlide } from "./spaceTrackball";
import type { SpaceCamera, SpacePoint } from "./spaceTypes";

const TURN_BACK_SECONDS = 0.6;
const LAYOUT_GLIDE_SECONDS = 0.75;

type ScreenCard = { cx: number; cy: number; w: number; h: number; scale: number; fade: number };

/** Movements the frame loop carries out itself; they never pass through React state. */
export type SpaceMoves = {
  /** Orbit disk running out after a turn. */
  coast: SpaceTrackballGlide | null;
  /** Orbit disk returning to its opening angle. */
  turnBack: { from: SpaceQuat; to: SpaceQuat; elapsed: number } | null;
  /** Cards on their way from the previous layout. */
  layoutGlide: { from: Readonly<Record<string, ScreenCard>>; elapsed: number } | null;
  /** Card positions while a card is being dragged. */
  offsets: Record<string, SpacePoint> | null;
};

export function noSpaceMoves(): SpaceMoves {
  return { coast: null, turnBack: null, layoutGlide: null, offsets: null };
}

function easeInOutCubic(value: number): number {
  const u = Math.min(1, Math.max(0, value));
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
}

/** Advances the disk by dt seconds. Returns its new angle, and whether it has come to rest; null when it stood still. */
export function stepOrientation(moves: SpaceMoves, dt: number): { q: SpaceQuat; done: boolean } | null {
  if (moves.turnBack) {
    const { from, to } = moves.turnBack;
    const elapsed = moves.turnBack.elapsed + dt;
    const done = elapsed >= TURN_BACK_SECONDS;
    moves.turnBack = done ? null : { from, to, elapsed };
    return { q: done ? to : quatSlerp(from, to, easeInOutCubic(elapsed / TURN_BACK_SECONDS)), done };
  }
  if (!moves.coast) return null;
  const next = stepReleaseGlide(moves.coast, dt);
  moves.coast = next.active ? next : null;
  return { q: next.q, done: !next.active };
}

export function stepLayoutGlide(moves: SpaceMoves, dt: number): void {
  if (!moves.layoutGlide) return;
  const elapsed = moves.layoutGlide.elapsed + dt;
  moves.layoutGlide = elapsed >= LAYOUT_GLIDE_SECONDS ? null : { ...moves.layoutGlide, elapsed };
}

export function captureScreenCards(poses: Readonly<Record<string, SpacePose>>, camera: SpaceCamera): Record<string, ScreenCard> {
  const cards: Record<string, ScreenCard> = {};
  for (const [id, pose] of Object.entries(poses)) {
    cards[id] = {
      cx: (pose.x + pose.width / 2 - camera.x) * camera.z,
      cy: (pose.y + pose.height / 2 - camera.y) * camera.z,
      w: pose.width * camera.z,
      h: pose.height * camera.z,
      scale: pose.scale,
      fade: pose.fade,
    };
  }
  return cards;
}

/** Where a card is on its way from the previous layout; the way is straight on screen, whatever the camera does. */
export function glidePose(pose: SpacePose, from: ScreenCard | undefined, elapsed: number, camera: SpaceCamera): SpacePose {
  if (!from) return pose;
  const u = easeInOutCubic(elapsed / LAYOUT_GLIDE_SECONDS);
  const mix = (start: number, end: number) => start + (end - start) * u;
  const width = mix(from.w / camera.z, pose.width);
  const height = mix(from.h / camera.z, pose.height);
  const cx = mix(from.cx / camera.z + camera.x, pose.x + pose.width / 2);
  const cy = mix(from.cy / camera.z + camera.y, pose.y + pose.height / 2);
  return { ...pose, x: cx - width / 2, y: cy - height / 2, width, height, scale: mix(from.scale, pose.scale), fade: mix(from.fade, pose.fade) };
}

/** Links belong to the new layout, so they fade in while the cards arrive. */
export function layoutGlideProgress(moves: SpaceMoves): number {
  return moves.layoutGlide ? easeInOutCubic(moves.layoutGlide.elapsed / LAYOUT_GLIDE_SECONDS) : 1;
}
