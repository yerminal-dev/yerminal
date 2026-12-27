import type { SpaceOrbitLabel, SpaceOrbitRing } from "./spaceOrbit";
import type { SpaceCamera, SpaceLayoutKind, SpacePoint, SpaceRect } from "./spaceTypes";
import type { SpaceMotion, SpacePose } from "./spaceModel";

/** The arrangement as it looks fully zoomed out; it does not change while zooming. */
export type SpaceOverviewFrame = {
  rects: Readonly<Record<string, SpaceRect>>;
  /** The visible part of the space, mapped back into this arrangement. */
  view: SpaceRect;
  /** Maps a point of this arrangement to the world at the current zoom. */
  toWorld(point: SpacePoint): SpacePoint;
};

/** One consistent picture of the space, rebuilt by the single frame loop. */
export type SpaceFrameSnapshot = {
  layout: SpaceLayoutKind;
  camera: SpaceCamera;
  viewport: { width: number; height: number };
  /** World-space poses; screen position comes from the camera. */
  poses: Readonly<Record<string, SpacePose>>;
  /** Cards that may show a real terminal right now (at most 8). */
  live: ReadonlySet<string>;
  /** Orbit only; empty in the other layouts. World-space. */
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
  /** How much the Orbit disc faces the viewer: 1 from above, 0 from the side. */
  facing: number;
  moving: boolean;
  /** The Orbit disk turns by itself or runs out after a turn. */
  drifting: boolean;
  /** The zoom level is changing; real terminals stay out of the way until it settles. */
  zooming: boolean;
  /** 0..1 while cards travel from the previous layout, 1 otherwise. */
  arrival: number;
  hovered: string | null;
  motion: SpaceMotion;
  /** Animation clock in seconds; it stands still while the loop sleeps. */
  time: number;
  overview(): SpaceOverviewFrame;
};
export type SpaceFrameSource = {
  get(): SpaceFrameSnapshot;
  /** Called at most once per animation frame, outside React rendering. */
  subscribe(listener: (snapshot: SpaceFrameSnapshot) => void): () => void;
};
