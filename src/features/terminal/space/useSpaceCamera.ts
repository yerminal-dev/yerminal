import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import {
  anchoredCameraAt, clampZoom, interpolateCamera, isZoomSettled, screenToWorld, snapCameraTranslation, SPACE_FLIGHT_MS,
  SPACE_FLIGHT_SCALE, stepZoomToward, wheelZoomFactor, type SpaceAnchorResolver, type SpaceZoomAnchor,
} from "./spaceCamera";
import type { SpaceMotion } from "./spaceModel";
import type { SpaceCamera, SpacePoint } from "./spaceTypes";
import type { SpaceViewportBox } from "./spaceInteraction";

export type SpaceCameraTarget = SpaceCamera | (() => SpaceCamera);

export type SpaceCameraControls = {
  cameraRef: MutableRefObject<SpaceCamera>;
  getCamera: () => SpaceCamera;
  setLiveCamera: (next: SpaceCamera, options?: { commit?: boolean; commitLater?: number }) => void;
  commitCamera: () => void;
  animateTo: (target: SpaceCameraTarget, duration?: number) => void;
  cancelFlight: () => void;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
  subscribeCamera: (listener: (camera: SpaceCamera) => void) => () => void;
  requestFrame: () => void;
  zoomAtPointer: (clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => void;
};

type Flight = { from: SpaceCamera; to: SpaceCameraTarget; start: number; duration: number };
type ZoomSmooth = { screen: SpacePoint; world: SpacePoint; anchor: SpaceZoomAnchor | null; targetZ: number };

type Args = {
  mode: "tiled" | "floating";
  camera: SpaceCamera;
  onCameraCommit: (next: SpaceCamera) => void;
  animationOn?: boolean;
  motion?: SpaceMotion;
  resolveAnchor?: SpaceAnchorResolver;
  /** False while nothing animates by itself; the loop then sleeps until a frame is requested. */
  ambientRef?: MutableRefObject<boolean>;
  viewportVisible: boolean;
  pageVisible: boolean;
  onTickRef?: MutableRefObject<(() => void) | null>;
};

function sameCamera(first: SpaceCamera, second: SpaceCamera): boolean {
  return first.x === second.x && first.y === second.y && first.z === second.z;
}

function currentDevicePixelRatio(): number {
  if (typeof window === "undefined") return 1;
  const value = window.devicePixelRatio;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

function snapCamera(camera: SpaceCamera): SpaceCamera {
  return snapCameraTranslation(camera, currentDevicePixelRatio());
}

export function useSpaceCamera({
  mode, camera, onCameraCommit, animationOn, motion, resolveAnchor, ambientRef, viewportVisible, pageVisible, onTickRef,
}: Args): SpaceCameraControls {
  const cameraRef = useRef(camera);
  const flightRef = useRef<Flight | null>(null);
  const zoomSmoothRef = useRef<ZoomSmooth | null>(null);
  const frameListenersRef = useRef(new Set<(now: number, dt: number) => void>());
  const cameraListenersRef = useRef(new Set<(camera: SpaceCamera) => void>());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const cameraDirtyRef = useRef(true);
  const frameRequestedRef = useRef(false);
  const commitTimerRef = useRef<number | null>(null);
  const canRunRef = useRef(false);
  const motionOn = motion !== undefined ? motion !== "off" : animationOn !== false;
  const motionOnRef = useRef(motionOn);
  const onCameraCommitRef = useRef(onCameraCommit);
  const resolveAnchorRef = useRef(resolveAnchor);
  const tickRef = useRef<(now: number) => void>(() => {});
  const ensureScheduledRef = useRef<() => void>(() => {});
  onCameraCommitRef.current = onCameraCommit;
  resolveAnchorRef.current = resolveAnchor;
  motionOnRef.current = motionOn;
  canRunRef.current = mode === "floating" && viewportVisible && pageVisible;

  const ambientOn = () => motionOnRef.current && ambientRef?.current !== false;

  const notifyCamera = () => {
    const current = cameraRef.current;
    for (const listener of [...cameraListenersRef.current]) listener(current);
  };

  const ensureScheduled = useCallback(() => {
    if (rafIdRef.current !== null || !canRunRef.current) return;
    if (!ambientOn() && !flightRef.current && !zoomSmoothRef.current && !frameRequestedRef.current && !cameraDirtyRef.current) return;
    if (lastFrameRef.current === 0) lastFrameRef.current = performance.now();
    rafIdRef.current = requestAnimationFrame((now) => tickRef.current(now));
  }, []);
  ensureScheduledRef.current = ensureScheduled;

  tickRef.current = (now: number) => {
    rafIdRef.current = null;
    if (!canRunRef.current) {
      lastFrameRef.current = 0;
      return;
    }
    const flight = flightRef.current;
    const smoothing = zoomSmoothRef.current;
    const fullRate = Boolean(flight) || Boolean(smoothing) || frameRequestedRef.current || cameraDirtyRef.current;
    if (!ambientOn() && !fullRate) {
      lastFrameRef.current = 0;
      return;
    }
    if (motionOnRef.current && !fullRate && now - lastFrameRef.current < 1000 / 30 - 0.6) {
      ensureScheduledRef.current();
      return;
    }
    const dt = Math.min(0.1, Math.max(0, (now - lastFrameRef.current) / 1000));
    lastFrameRef.current = now;
    let settled = false;
    if (flight) {
      const progress = Math.min(1, (now - flight.start) / Math.max(1, flight.duration));
      const target = typeof flight.to === "function" ? flight.to() : flight.to;
      if (progress >= 1) {
        cameraRef.current = snapCamera(target);
        flightRef.current = null;
        settled = true;
      } else {
        cameraRef.current = interpolateCamera(flight.from, target, progress);
      }
      cameraDirtyRef.current = true;
    } else if (smoothing) {
      const targetZ = smoothing.targetZ;
      if (isZoomSettled(cameraRef.current.z, targetZ)) {
        cameraRef.current = snapCamera(anchoredCameraAt(smoothing.screen, smoothing.world, smoothing.anchor, targetZ));
        zoomSmoothRef.current = null;
        settled = true;
      } else {
        const nextZ = stepZoomToward(cameraRef.current.z, targetZ, dt);
        cameraRef.current = anchoredCameraAt(smoothing.screen, smoothing.world, smoothing.anchor, nextZ);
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
    const keepGoing = Boolean(flightRef.current || zoomSmoothRef.current || frameRequestedRef.current || cameraDirtyRef.current);
    if (ambientOn() || keepGoing) ensureScheduledRef.current();
    else lastFrameRef.current = 0;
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
    const snapped = snapCamera(cameraRef.current);
    if (!sameCamera(snapped, cameraRef.current)) {
      cameraRef.current = snapped;
      cameraDirtyRef.current = true;
      notifyCamera();
    }
    onCameraCommitRef.current(snapped);
  }, []);

  const setLiveCamera = useCallback((next: SpaceCamera, options?: { commit?: boolean; commitLater?: number }) => {
    const value = options?.commit ? snapCamera(next) : next;
    cameraRef.current = value;
    cameraDirtyRef.current = true;
    if (options?.commit) {
      clearCommitTimer();
      onCameraCommitRef.current(value);
    } else if (options?.commitLater && options.commitLater > 0) {
      clearCommitTimer();
      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        const snapped = snapCamera(cameraRef.current);
        if (!sameCamera(snapped, cameraRef.current)) {
          cameraRef.current = snapped;
          cameraDirtyRef.current = true;
          notifyCamera();
        }
        onCameraCommitRef.current(snapped);
      }, options.commitLater);
    }
    requestFrame();
  }, [requestFrame]);

  const animateTo = useCallback((target: SpaceCameraTarget, duration = SPACE_FLIGHT_MS) => {
    clearCommitTimer();
    zoomSmoothRef.current = null;
    if (!motionOnRef.current || duration <= 0) {
      flightRef.current = null;
      const resolved = typeof target === "function" ? target() : target;
      const snapped = snapCamera(resolved);
      cameraRef.current = snapped;
      cameraDirtyRef.current = true;
      requestFrame();
      onCameraCommitRef.current(snapped);
      return;
    }
    flightRef.current = {
      from: cameraRef.current,
      to: target,
      start: performance.now(),
      duration: duration * SPACE_FLIGHT_SCALE,
    };
    requestFrame();
  }, [requestFrame]);

  const cancelFlight = useCallback(() => {
    clearCommitTimer();
    flightRef.current = null;
    zoomSmoothRef.current = null;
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
    const base = zoomSmoothRef.current ? zoomSmoothRef.current.targetZ : cameraRef.current.z;
    cancelFlight();
    const factor = wheelZoomFactor(deltaY, deltaMode, box.height);
    const targetZ = clampZoom(base * factor);
    const screen = { x: clientX - box.left, y: clientY - box.top };
    const world = screenToWorld(cameraRef.current, screen);
    const anchor = resolveAnchorRef.current ? resolveAnchorRef.current(screen, cameraRef.current) : null;
    if (!motionOnRef.current) {
      zoomSmoothRef.current = null;
      setLiveCamera(anchoredCameraAt(screen, world, anchor, targetZ), { commit: true });
      return;
    }
    zoomSmoothRef.current = { screen, world, anchor, targetZ };
    requestFrame();
  }, [cancelFlight, setLiveCamera, requestFrame]);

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
    if (motionOn || flightRef.current || zoomSmoothRef.current || frameRequestedRef.current || cameraDirtyRef.current) ensureScheduledRef.current();
    else if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, [mode, viewportVisible, pageVisible, motionOn, ensureScheduled]);

  useEffect(() => () => {
    if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
    rafIdRef.current = null;
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = null;
    flightRef.current = null;
    zoomSmoothRef.current = null;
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
