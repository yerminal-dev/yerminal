import type { SpaceOrbitLabel, SpaceOrbitRing } from "./spaceOrbit";
import type { SpaceCamera, SpaceLayoutKind } from "./spaceTypes";
import type { SpacePose } from "./spaceModel";

/** One consistent picture of the space, rebuilt by the single frame loop. */
export type SpaceFrameSnapshot = {
  layout: SpaceLayoutKind;
  camera: SpaceCamera;
  viewport: { width: number; height: number };
  /** World-space poses; screen position comes from the camera. */
  poses: Readonly<Record<string, SpacePose>>;
  /** Cards that show a real terminal right now (at most 8). */
  live: ReadonlySet<string>;
  /** Orbit only; empty in the other layouts. World-space. */
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
  moving: boolean;
};
export type SpaceFrameSource = {
  get(): SpaceFrameSnapshot;
  /** Called at most once per animation frame, outside React rendering. */
  subscribe(listener: (snapshot: SpaceFrameSnapshot) => void): () => void;
};
