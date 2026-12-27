import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { pickLiveSet } from "./spaceDetail";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { easedProgress, morphProgress } from "./spaceMorph";
import type { SpaceMotion, SpaceQuat } from "./spaceModel";
import { advanceOrbitPhase, type SpaceOrbitPhase } from "./spaceOrbit";
import { buildSpacePoses, rectsFromPoses, type SpacePoseSource } from "./spacePoses";
import type { SpaceSnapshot } from "./spaceRuntime";
import { stepReleaseGlide, type SpaceTrackballGlide } from "./spaceTrackball";
import type { SpaceRect, SpaceSize } from "./spaceTypes";
import type { SpaceCameraControls } from "./useSpaceCamera";
import { useSpaceFrame } from "./useSpaceFrame";
import type { SpaceInteractionControls } from "./useSpaceInteractions";

type Args = {
  spaceCamera: SpaceCameraControls;
  poseSource: (z: number) => SpacePoseSource;
  snapshotRef: MutableRefObject<SpaceSnapshot>;
  viewportStateRef: MutableRefObject<SpaceSize>;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  effectiveMotionRef: MutableRefObject<SpaceMotion>;
  interactionsRef: MutableRefObject<SpaceInteractionControls>;
  orientationRef: MutableRefObject<SpaceQuat>;
  phaseRef: MutableRefObject<SpaceOrbitPhase>;
  glideRef: MutableRefObject<SpaceTrackballGlide | null>;
  hoveredRef: MutableRefObject<string | null>;
  ambientRef: MutableRefObject<boolean>;
  commitOrientation: (next: SpaceQuat) => void;
  rectsRef: MutableRefObject<Record<string, SpaceRect>>;
  groupOfRef: MutableRefObject<Record<string, string>>;
  revision: string;
};

export function useSpaceControllerFrame({
  spaceCamera, poseSource, snapshotRef, viewportStateRef, groups, effectiveMotionRef, interactionsRef,
  orientationRef, phaseRef, glideRef, hoveredRef, ambientRef, commitOrientation, rectsRef, groupOfRef, revision,
}: Args): { frame: SpaceFrameSource; refresh: () => void; liveIds: string[] } {
  const previousLiveRef = useRef<ReadonlySet<string>>(new Set());
  const liveKeyRef = useRef("");
  const [liveIds, setLiveIds] = useState<string[]>([]);

  const handleFrame = useCallback((next: SpaceFrameSnapshot) => {
    const ids = [...next.live].sort();
    const key = ids.join("\u0000");
    if (key === liveKeyRef.current) return;
    liveKeyRef.current = key;
    setLiveIds(ids);
  }, []);

  const buildFrame = (): SpaceFrameSnapshot => {
    const currentDoc = snapshotRef.current.doc;
    const cam = spaceCamera.getCamera();
    const result = buildSpacePoses(poseSource(cam.z));
    rectsRef.current = rectsFromPoses(result.poses);
    groupOfRef.current = result.groupOf;
    const viewportNow = viewportStateRef.current;
    const filter = currentDoc.filter === "all" || groups.some((group) => group.id === currentDoc.filter) ? currentDoc.filter : "all";
    const candidates = Object.entries(result.poses)
      .filter(([id]) => filter === "all" || result.groupOf[id] === filter)
      .map(([id, pose]) => ({ id, rect: pose, progress: pose.progress }));
    const liveIdsNow = pickLiveSet(candidates, cam, viewportNow, previousLiveRef.current);
    previousLiveRef.current = new Set(liveIdsNow);
    const currentInteractions = interactionsRef.current;
    const paused = hoveredRef.current !== null
      || Boolean(currentInteractions.draggingSessionId)
      || Boolean(currentInteractions.resizingSessionId);
    const orbitFactor = 1 - easedProgress(morphProgress(cam.z));
    const orbitMoving = currentDoc.layout === "orbit" && effectiveMotionRef.current !== "off" && orbitFactor > 1e-6 && !paused;
    const glideMoving = currentDoc.layout === "orbit" && effectiveMotionRef.current !== "off" && Boolean(glideRef.current?.active);
    ambientRef.current = orbitMoving || glideMoving;
    const interactionMoving = Boolean(currentInteractions.panning)
      || Boolean(currentInteractions.draggingSessionId)
      || Boolean(currentInteractions.resizingSessionId);
    const cameraMoving = cam.x !== currentDoc.camera.x || cam.y !== currentDoc.camera.y || cam.z !== currentDoc.camera.z;
    return {
      layout: currentDoc.layout,
      camera: cam,
      viewport: viewportNow,
      poses: result.poses,
      live: new Set(liveIdsNow),
      rings: result.rings,
      labels: result.labels,
      moving: orbitMoving || glideMoving || interactionMoving || cameraMoving,
    };
  };

  const advanceAnimations = useCallback((_now: number, dt: number) => {
    const currentDoc = snapshotRef.current.doc;
    const motion = effectiveMotionRef.current;
    if (motion === "off" || currentDoc.layout !== "orbit") {
      if (currentDoc.layout !== "orbit" && glideRef.current) glideRef.current = null;
      return;
    }
    const cam = spaceCamera.getCamera();
    const factor = 1 - easedProgress(morphProgress(cam.z));
    const currentInteractions = interactionsRef.current;
    const paused = hoveredRef.current !== null
      || Boolean(currentInteractions.draggingSessionId)
      || Boolean(currentInteractions.resizingSessionId);
    if (factor > 1e-6 && !paused) {
      phaseRef.current = advanceOrbitPhase(phaseRef.current, motion, dt * factor);
    }
    const glide = glideRef.current;
    if (glide) {
      const next = stepReleaseGlide(glide, dt);
      orientationRef.current = next.q;
      if (!next.active) {
        glideRef.current = null;
        commitOrientation(next.q);
      }
    }
  }, [commitOrientation, effectiveMotionRef, glideRef, hoveredRef, interactionsRef, orientationRef, phaseRef, snapshotRef, spaceCamera]);

  const { frame, refresh: refreshFrame } = useSpaceFrame({
    build: buildFrame,
    subscribeFrame: spaceCamera.subscribeFrame,
    requestFrame: spaceCamera.requestFrame,
    onFrame: handleFrame,
    onTick: advanceAnimations,
    revision,
  });
  return { frame, refresh: refreshFrame, liveIds };
}
