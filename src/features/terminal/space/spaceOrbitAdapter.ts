import { DEFAULT_WINDOW_SIZE, easedProgress, morphProgress } from "./spaceMorph";
import { orbitFitZoom, orbitPoses as legacyOrbitPoses, type SpaceOrbitPhase, type SpaceOrbitPlan, type SpaceOrbitPoseResult } from "./spaceOrbit";
import type { SpacePose, SpaceQuat } from "./spaceModel";
import type { SpacePoint, SpaceSize } from "./spaceTypes";

export type SpaceOrbitPoseOptions = {
  phase: SpaceOrbitPhase;
  orientation: SpaceQuat;
  z: number;
  windowSizes?: Readonly<Record<string, SpaceSize>>;
  tileOffsets?: Readonly<Record<string, SpacePoint>>;
};

/** Temporary bridge to the merged orbit math until the wave-2 orbit poses land. */
export function orbitPoses(plan: SpaceOrbitPlan, options: SpaceOrbitPoseOptions): SpaceOrbitPoseResult {
  const progress = morphProgress(options.z);
  const ease = easedProgress(progress);
  const legacy = legacyOrbitPoses(plan, options.phase, options.orientation, options.z, progress);
  const poses: Record<string, SpacePose> = {};
  for (const [id, pose] of Object.entries(legacy.poses)) {
    const size = options.windowSizes?.[id] ?? DEFAULT_WINDOW_SIZE;
    const oldWidth = pose.width;
    const oldHeight = pose.height;
    const width = oldWidth + (size.width - oldWidth) * ease;
    const height = oldHeight + (size.height - oldHeight) * ease;
    const offset = options.tileOffsets?.[id];
    const centreX = pose.x + oldWidth / 2 + (offset?.x ?? 0);
    const centreY = pose.y + oldHeight / 2 + (offset?.y ?? 0);
    poses[id] = {
      ...pose,
      x: centreX - width / 2,
      y: centreY - height / 2,
      width,
      height,
      progress,
    };
  }
  const labels = plan.groups.flatMap((group) => {
    const lead = poses[group.leadId];
    if (!lead) return [];
    return [{ groupId: group.id, x: lead.x + lead.width / 2, y: lead.y, count: group.tileIds.length }];
  });
  return { poses, rings: legacy.rings, labels };
}

export function orbitFitCamera(
  plan: SpaceOrbitPlan,
  viewport: { width: number; height: number },
  orientation: SpaceQuat,
): { x: number; y: number; z: number } {
  void orientation;
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const z = orbitFitZoom(plan, { width, height });
  return {
    x: plan.fit.x - width / (2 * z),
    y: plan.fit.y - height / (2 * z),
    z,
  };
}
