import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { rendererQueue } from "../rendererQueue";
import { pickLiveSet } from "./spaceDetail";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { MORPH_START_ZOOM, morphProgress } from "./spaceMorph";
import { glidePose, layoutGlideProgress, stepLayoutGlide, stepOrientation, type SpaceMoves } from "./spaceMoves";
import type { SpaceMotion, SpaceQuat } from "./spaceModel";
import { stepOrbitDrive, type SpaceOrbitDrive } from "./spaceOrbitMotion";
import { buildSpacePoses, fitCameraForSource, overviewForSource, rectsFromPoses, type SpacePoseSource } from "./spacePoses";
import type { SpaceSnapshot } from "./spaceRuntime";
import type { SpaceRect, SpaceSize } from "./spaceTypes";
import type { SpaceCameraControls, SpacePace } from "./useSpaceCamera";
import { useSpaceFrame } from "./useSpaceFrame";
import type { SpaceInteractionControls } from "./useSpaceInteractions";

/** The wheels stand still once the user has zoomed in this far past the overview. */
const HOLD_ZOOM_FACTOR = 1.15;

type Args = {
  spaceCamera: SpaceCameraControls;
  poseSource: (z: number) => SpacePoseSource;
  snapshotRef: MutableRefObject<SpaceSnapshot>;
  viewportStateRef: MutableRefObject<SpaceSize>;
  topReserveRef: MutableRefObject<number>;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  effectiveMotionRef: MutableRefObject<SpaceMotion>;
  interactionsRef: MutableRefObject<SpaceInteractionControls>;
  orientationRef: MutableRefObject<SpaceQuat>;
  driveRef: MutableRefObject<SpaceOrbitDrive>;
  movesRef: MutableRefObject<SpaceMoves>;
  hoveredRef: MutableRefObject<string | null>;
  paceRef: MutableRefObject<SpacePace>;
  /** Some terminal works or waits, so its mark and link are animated. */
  busyRef: MutableRefObject<boolean>;
  commitOrientation: (next: SpaceQuat) => void;
  rectsRef: MutableRefObject<Record<string, SpaceRect>>;
  groupOfRef: MutableRefObject<Record<string, string>>;
  revision: string;
};

export function useSpaceControllerFrame({
  spaceCamera, poseSource, snapshotRef, viewportStateRef, topReserveRef, groups, effectiveMotionRef, interactionsRef,
  orientationRef, driveRef, movesRef, hoveredRef, paceRef, busyRef, commitOrientation, rectsRef, groupOfRef, revision,
}: Args): { frame: SpaceFrameSource; refresh: () => void; liveIds: string[] } {
  const previousLiveRef = useRef<ReadonlySet<string>>(new Set());
  const liveKeyRef = useRef("");
  const timeRef = useRef(0);
  const [liveIds, setLiveIds] = useState<string[]>([]);

  const orbitHeld = () => {
    const { z } = spaceCamera.getCamera();
    return spaceCamera.isZooming() || interactionsRef.current.isHolding() || z >= MORPH_START_ZOOM
      || z > fitCameraForSource(poseSource(z), viewportStateRef.current, topReserveRef.current).z * HOLD_ZOOM_FACTOR;
  };

  /** Decides how often the loop has to run while the camera itself stands still. */
  const updatePace = () => {
    const moves = movesRef.current;
    const { doc } = snapshotRef.current;
    if (effectiveMotionRef.current === "off") paceRef.current = "rest";
    else if (moves.coast || moves.turnBack || moves.layoutGlide) paceRef.current = "full";
    else {
      const marksMove = busyRef.current && morphProgress(spaceCamera.getCamera().z) < 1;
      paceRef.current = marksMove || (doc.layout === "orbit" && !orbitHeld()) ? "ambient" : "rest";
    }
  };

  const handleFrame = useCallback((next: SpaceFrameSnapshot) => {
    rendererQueue.setPaused(next.moving);
    // Handing cards over to real terminals re-renders them, so it waits until the view stands still.
    if (next.moving) return;
    const ids = [...next.live].sort();
    const key = ids.join("\u0000");
    if (key === liveKeyRef.current) return;
    liveKeyRef.current = key;
    setLiveIds(ids);
  }, []);

  const buildFrame = (): SpaceFrameSnapshot => {
    const currentDoc = snapshotRef.current.doc;
    const cam = spaceCamera.getCamera();
    const source = poseSource(cam.z);
    const result = buildSpacePoses(source);
    const moves = movesRef.current;
    if (moves.layoutGlide) {
      for (const id of Object.keys(result.poses)) {
        result.poses[id] = glidePose(result.poses[id], moves.layoutGlide.from[id], moves.layoutGlide.elapsed, cam);
      }
    }
    rectsRef.current = rectsFromPoses(result.poses);
    groupOfRef.current = result.groupOf;
    const viewport = viewportStateRef.current;
    const filter = currentDoc.filter === "all" || groups.some((group) => group.id === currentDoc.filter) ? currentDoc.filter : "all";
    const candidates = Object.entries(result.poses)
      .filter(([id]) => filter === "all" || result.groupOf[id] === filter)
      .map(([id, pose]) => ({ id, rect: pose, progress: pose.progress }));
    const live = new Set(pickLiveSet(candidates, cam, viewport, previousLiveRef.current));
    previousLiveRef.current = live;
    updatePace();
    const zooming = spaceCamera.isZooming() || moves.layoutGlide !== null;
    let overview: ReturnType<typeof overviewForSource> | null = null;
    return {
      layout: currentDoc.layout,
      camera: cam,
      viewport,
      poses: result.poses,
      live,
      rings: result.rings,
      labels: result.labels,
      facing: result.facing,
      moving: zooming || spaceCamera.isFlinging() || interactionsRef.current.isHolding(),
      drifting: currentDoc.layout === "orbit" && (paceRef.current === "full" || (paceRef.current === "ambient" && !orbitHeld())),
      zooming,
      arrival: layoutGlideProgress(moves),
      hovered: hoveredRef.current,
      motion: effectiveMotionRef.current,
      time: timeRef.current,
      overview: () => overview ??= overviewForSource(source, cam, viewport),
    };
  };

  const advanceAnimations = (_now: number, dt: number) => {
    const motion = effectiveMotionRef.current;
    if (motion === "off") return;
    timeRef.current += dt;
    const moves = movesRef.current;
    stepLayoutGlide(moves, dt);
    if (snapshotRef.current.doc.layout !== "orbit") return;
    const source = poseSource(spaceCamera.getCamera().z);
    const hovered = hoveredRef.current;
    driveRef.current = stepOrbitDrive(driveRef.current, source.orbitPlan?.groups.map((group) => group.id) ?? [], motion, dt, {
      all: orbitHeld(),
      groupId: hovered ? source.orbitPlan?.tiles[hovered]?.groupId ?? null : null,
    });
    const turned = stepOrientation(moves, dt);
    if (!turned) return;
    orientationRef.current = turned.q;
    if (turned.done) commitOrientation(turned.q);
  };

  useEffect(() => () => rendererQueue.setPaused(false), []);

  const { frame, refresh } = useSpaceFrame({
    build: buildFrame,
    subscribeFrame: spaceCamera.subscribeFrame,
    requestFrame: spaceCamera.requestFrame,
    onFrame: handleFrame,
    onTick: advanceAnimations,
    revision,
  });
  return { frame, refresh, liveIds };
}
