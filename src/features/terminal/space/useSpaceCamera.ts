import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { clampZoom, interpolateCamera, wheelZoomFactor, zoomAtScreen } from "./spaceCamera";
import type { SpaceCamera } from "./spaceTypes";
import type { SpaceViewportBox } from "./spaceInteraction";

export type SpaceCameraControls = {
  cameraRef: MutableRefObject<SpaceCamera>;
  getCamera: () => SpaceCamera;
  setLiveCamera: (next: SpaceCamera, options?: { commit?: boolean; commitLater?: number }) => void;
  commitCamera: () => void;
  animateTo: (target: SpaceCamera, duration?: number) => void;
  cancelFlight: () => void;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
  subscribeCamera: (listener: (camera: SpaceCamera) => void) => () => void;
  requestFrame: () => void;
  zoomAtPointer: (clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => void;
};

type Flight = { from: SpaceCamera; to: SpaceCamera; start: number; duration: number };

type Args = {
  mode: "tiled" | "floating";
  camera: SpaceCamera;
  onCameraCommit: (next: SpaceCamera) => void;
  animationOn: boolean;
  viewportVisible: boolean;
  pageVisible: boolean;
  onTickRef?: MutableRefObject<(() => void) | null>;
};

function sameCamera(first: SpaceCamera, second: SpaceCamera): boolean {
  return first.x === second.x && first.y === second.y && first.z === second.z;
}

export function useSpaceCamera({ mode, camera, onCameraCommit, animationOn, viewportVisible, pageVisible, onTickRef }: Args): SpaceCameraControls {
  const cameraRef = useRef(camera);
  const flightRef = useRef<Flight | null>(null);
  const frameListenersRef = useRef(new Set<(now: number, dt: number) => void>());
  const cameraListenersRef = useRef(new Set<(camera: SpaceCamera) => void>());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const cameraDirtyRef = useRef(true);
  const frameRequestedRef = useRef(false);
  const commitTimerRef = useRef<number | null>(null);
  const canRunRef = useRef(false);
  const animationOnRef = useRef(animationOn);
  const motionRef = useRef(animationOn);
  const onCameraCommitRef = useRef(onCameraCommit);
  const tickRef = useRef<(now: number) => void>(() => {});
  const ensureScheduledRef = useRef<() => void>(() => {});
  onCameraCommitRef.current = onCameraCommit;
  animationOnRef.current = animationOn;
  motionRef.current = animationOn;
  canRunRef.current = mode === "floating" && viewportVisible && pageVisible;

  const notifyCamera = () => {
    const current = cameraRef.current;
    for (const listener of [...cameraListenersRef.current]) listener(current);
  };

  const ensureScheduled = useCallback(() => {
    if (rafIdRef.current !== null || !canRunRef.current) return;
    if (!animationOnRef.current && !flightRef.current && !frameRequestedRef.current && !cameraDirtyRef.current) return;
    rafIdRef.current = requestAnimationFrame((now) => tickRef.current(now));
  }, []);
  ensureScheduledRef.current = ensureScheduled;

  tickRef.current = (now: number) => {
    rafIdRef.current = null;
    if (!canRunRef.current) return;
    const flight = flightRef.current;
    const fullRate = Boolean(flight) || frameRequestedRef.current || cameraDirtyRef.current;
    if (!animationOnRef.current && !fullRate) return;
    if (animationOnRef.current && !fullRate && now - lastFrameRef.current < 1000 / 30 - 0.6) {
      ensureScheduledRef.current();
      return;
    }
    const dt = Math.min(0.1, Math.max(0, (now - lastFrameRef.current) / 1000));
    lastFrameRef.current = now;
    let settled = false;
    if (flight) {
      const progress = Math.min(1, (now - flight.start) / Math.max(1, flight.duration));
      if (progress >= 1) {
        cameraRef.current = flight.to;
        flightRef.current = null;
        settled = true;
      } else {
        cameraRef.current = interpolateCamera(flight.from, flight.to, progress);
      }
      cameraDirtyRef.current = true;
    }
    if (frameRequestedRef.current) frameRequestedRef.current = false;
    if (cameraDirtyRef.current) {
      cameraDirtyRef.current = false;
      notifyCamera();
    }
    onTickRef?.current?.();
    for (const listener of [...frameListenersRef.current]) listener(now, dt);
    if (settled) onCameraCommitRef.current(cameraRef.current);
    if (animationOnRef.current || flightRef.current || frameRequestedRef.current || cameraDirtyRef.current) ensureScheduledRef.current();
  };

  const requestFrame = useCallback(() => {
    frameRequestedRef.current = true;
    ensureScheduledRef.current();
  }, []);

  const clearCommitTimer = () => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  };

  const commitCamera = useCallback(() => {
    clearCommitTimer();
    onCameraCommitRef.current(cameraRef.current);
  }, []);

  const setLiveCamera = useCallback((next: SpaceCamera, options?: { commit?: boolean; commitLater?: number }) => {
    cameraRef.current = next;
    cameraDirtyRef.current = true;
    if (options?.commit) {
      clearCommitTimer();
      onCameraCommitRef.current(next);
    } else if (options?.commitLater && options.commitLater > 0) {
      clearCommitTimer();
      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        onCameraCommitRef.current(cameraRef.current);
      }, options.commitLater);
    }
    requestFrame();
  }, [requestFrame]);

  const animateTo = useCallback((target: SpaceCamera, duration = 460) => {
    clearCommitTimer();
    if (!motionRef.current || duration <= 0) {
      flightRef.current = null;
      cameraRef.current = target;
      cameraDirtyRef.current = true;
      requestFrame();
      onCameraCommitRef.current(target);
      return;
    }
    flightRef.current = { from: cameraRef.current, to: target, start: performance.now(), duration };
    requestFrame();
  }, [requestFrame]);

  const cancelFlight = useCallback(() => {
    clearCommitTimer();
    flightRef.current = null;
  }, []);

  const subscribeFrame = useCallback((listener: (now: number, dt: number) => void) => {
    frameListenersRef.current.add(listener);
    return () => { frameListenersRef.current.delete(listener); };
  }, []);

  const subscribeCamera = useCallback((listener: (camera: SpaceCamera) => void) => {
    cameraListenersRef.current.add(listener);
    return () => { cameraListenersRef.current.delete(listener); };
  }, []);

  const zoomAtPointer = useCallback((clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => {
    cancelFlight();
    const factor = wheelZoomFactor(deltaY, deltaMode, box.height);
    const targetZoom = clampZoom(cameraRef.current.z * factor);
    const screen = { x: clientX - box.left, y: clientY - box.top };
    setLiveCamera(zoomAtScreen(cameraRef.current, screen, targetZoom), { commitLater: 140 });
  }, [cancelFlight, setLiveCamera]);

  useEffect(() => {
    if (sameCamera(camera, cameraRef.current)) return;
    cameraRef.current = camera;
    cameraDirtyRef.current = true;
    frameRequestedRef.current = true;
    ensureScheduledRef.current();
  }, [camera]);

  useEffect(() => {
    if (!canRunRef.current) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      return;
    }
    if (animationOn || flightRef.current || frameRequestedRef.current || cameraDirtyRef.current) ensureScheduledRef.current();
    else if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, [mode, viewportVisible, pageVisible, animationOn, ensureScheduled]);

  useEffect(() => () => {
    if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    rafIdRef.current = null;
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = null;
    flightRef.current = null;
  }, []);

  return useMemo(() => ({
    cameraRef,
    getCamera: () => cameraRef.current,
    setLiveCamera,
    commitCamera,
    animateTo,
    cancelFlight,
    subscribeFrame,
    subscribeCamera,
    requestFrame,
    zoomAtPointer,
  }), [setLiveCamera, commitCamera, animateTo, cancelFlight, subscribeFrame, subscribeCamera, requestFrame, zoomAtPointer]);
}
