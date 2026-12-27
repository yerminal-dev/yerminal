import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import {
  anchoredCameraAt, clampZoom, interpolateCamera, isZoomSettled, screenToWorld, snapCameraTranslation, smoothstep, SPACE_FLIGHT_MS,
  SPACE_FLIGHT_SCALE, stepPanFling, stepZoomToward, wheelZoomFactor, type SpaceAnchorResolver, type SpaceRectAtZoom,
  type SpaceZoomAnchor,
} from "./spaceCamera";
import type { SpaceMotion } from "./spaceModel";
import type { SpaceCamera, SpacePoint } from "./spaceTypes";
import type { SpaceViewportBox } from "./spaceInteraction";

export type SpaceCameraTarget = SpaceCamera | (() => SpaceCamera);
/** How often frames are due without a camera move: never, 30 times a second, or every screen refresh. */
export type SpacePace = "rest" | "ambient" | "full";

export type SpaceCameraControls = {
  cameraRef: MutableRefObject<SpaceCamera>;
  getCamera: () => SpaceCamera;
  setLiveCamera: (next: SpaceCamera, options?: { commit?: boolean; commitLater?: number }) => void;
  commitCamera: () => void;
  animateTo: (target: SpaceCameraTarget, duration?: number) => void;
  cancelFlight: () => void;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
  requestFrame: () => void;
  /** Eased zoom to `targetZ` that keeps the given spot of the view in place. */
  zoomTo: (screen: SpacePoint, targetZ: number) => void;
  /** Lets a released pan run out; speeds are screen pixels per second. */
  fling: (vx: number, vy: number) => void;
  /** The zoom level at the end of the running move, or the current one. */
  getTargetZoom: () => number;
  /** A flight or an eased zoom is running. */
  isZooming: () => boolean;
  /** A released pan is still running out. */
  isFlinging: () => boolean;
  zoomAtPointer: (clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => void;
};

/** The card a flight keeps on a straight screen path while the cards around it grow and spread. */
type Follow = { rectAt: SpaceRectAtZoom; x: number; y: number };
type Flight = { from: SpaceCamera; to: SpaceCameraTarget; start: number; duration: number; follow: Follow | null };
type ZoomSmooth = { screen: SpacePoint; world: SpacePoint; anchor: SpaceZoomAnchor | null; targetZ: number };

type Args = {
  mode: "tiled" | "floating";
  camera: SpaceCamera;
  onCameraCommit: (next: SpaceCamera) => void;
  animationOn?: boolean;
  motion?: SpaceMotion;
  resolveAnchor?: SpaceAnchorResolver;
  /** Picks the card a flight should follow. */
  resolveFollow?: (from: SpaceCamera, to: SpaceCamera) => SpaceRectAtZoom | null;
  /** At "rest" the loop sleeps until a frame is requested. */
  paceRef?: MutableRefObject<SpacePace>;
  viewportVisible: boolean;
  pageVisible: boolean;
  onTickRef?: MutableRefObject<(() => void) | null>;
};

function sameCamera(first: SpaceCamera, second: SpaceCamera): boolean {
  return first.x === second.x && first.y === second.y && first.z === second.z;
}

function flightCamera(flight: Flight, target: SpaceCamera, progress: number): SpaceCamera {
  const plain = interpolateCamera(flight.from, target, progress);
  if (!flight.follow) return plain;
  const { rectAt, x, y } = flight.follow;
  const here = rectAt(plain.z);
  const end = rectAt(target.z);
  if (!here || !end) return plain;
  const eased = smoothstep(progress);
  const endX = (end.x + end.width / 2 - target.x) * target.z;
  const endY = (end.y + end.height / 2 - target.y) * target.z;
  return {
    x: here.x + here.width / 2 - (x + (endX - x) * eased) / plain.z,
    y: here.y + here.height / 2 - (y + (endY - y) * eased) / plain.z,
    z: plain.z,
  };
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
  mode, camera, onCameraCommit, animationOn, motion, resolveAnchor, resolveFollow, paceRef, viewportVisible, pageVisible, onTickRef,
}: Args): SpaceCameraControls {
  const cameraRef = useRef(camera);
  const flightRef = useRef<Flight | null>(null);
  const zoomSmoothRef = useRef<ZoomSmooth | null>(null);
  const flingRef = useRef<{ vx: number; vy: number } | null>(null);
  const frameListenersRef = useRef(new Set<(now: number, dt: number) => void>());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const cameraDirtyRef = useRef(true);
  const frameRequestedRef = useRef(false);
  const commitTimerRef = useRef<number | null>(null);
  const canRunRef = useRef(false);
  const motionOn = motion !== undefined ? motion !== "off" : animationOn !== false;
  const motionOnRef = useRef(motionOn);
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const onCameraCommitRef = useRef(onCameraCommit);
  const resolveAnchorRef = useRef(resolveAnchor);
  const resolveFollowRef = useRef(resolveFollow);
  resolveFollowRef.current = resolveFollow;
  const tickRef = useRef<(now: number) => void>(() => {});
  const ensureScheduledRef = useRef<() => void>(() => {});
  onCameraCommitRef.current = onCameraCommit;
  resolveAnchorRef.current = resolveAnchor;
  motionOnRef.current = motionOn;
  canRunRef.current = mode === "floating" && viewportVisible && pageVisible;

  const pace = (): SpacePace => (motionOnRef.current ? paceRef?.current ?? "ambient" : "rest");
  const cameraMoving = () => Boolean(flightRef.current || zoomSmoothRef.current || flingRef.current);

  const ensureScheduled = useCallback(() => {
    if (rafIdRef.current !== null || !canRunRef.current) return;
    if (pace() === "rest" && !cameraMoving() && !frameRequestedRef.current && !cameraDirtyRef.current) return;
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
    const fullRate = cameraMoving() || pace() === "full" || frameRequestedRef.current || cameraDirtyRef.current;
    if (pace() === "rest" && !fullRate) {
      lastFrameRef.current = 0;
      return;
    }
    if (!fullRate && now - lastFrameRef.current < 1000 / 30 - 2) {
      ensureScheduledRef.current();
      return;
    }
    const dt = Math.min(0.1, Math.max(0, (now - lastFrameRef.current) / 1000));
    lastFrameRef.current = now;
    let settled = false;
    if (flight) {
      const progress = Math.min(1, Math.max(0, now - flight.start) / Math.max(1, flight.duration));
      const target = typeof flight.to === "function" ? flight.to() : flight.to;
      if (progress >= 1) {
        cameraRef.current = snapCamera(target);
        flightRef.current = null;
        settled = true;
      } else {
        cameraRef.current = flightCamera(flight, target, progress);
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
    } else if (flingRef.current) {
      const step = stepPanFling(flingRef.current, motionRef.current === "calm" ? "calm" : "lively", dt);
      const { x, y, z } = cameraRef.current;
      cameraRef.current = { x: x - step.dx / z, y: y - step.dy / z, z };
      flingRef.current = step.next;
      if (!step.next) {
        cameraRef.current = snapCamera(cameraRef.current);
        settled = true;
      }
      cameraDirtyRef.current = true;
    }
    if (frameRequestedRef.current) frameRequestedRef.current = false;
    cameraDirtyRef.current = false;
    onTickRef?.current?.();
    for (const listener of [...frameListenersRef.current]) listener(now, dt);
    if (settled) onCameraCommitRef.current(cameraRef.current);
    if (pace() !== "rest" || cameraMoving() || frameRequestedRef.current || cameraDirtyRef.current) ensureScheduledRef.current();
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
        }
        onCameraCommitRef.current(snapped);
      }, options.commitLater);
    }
    requestFrame();
  }, [requestFrame]);

  const animateTo = useCallback((target: SpaceCameraTarget, duration = SPACE_FLIGHT_MS) => {
    clearCommitTimer();
    zoomSmoothRef.current = null;
    flingRef.current = null;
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
    const from = cameraRef.current;
    const rectAt = resolveFollowRef.current?.(from, typeof target === "function" ? target() : target) ?? null;
    const rect = rectAt?.(from.z);
    flightRef.current = {
      from,
      to: target,
      start: performance.now(),
      duration: duration * SPACE_FLIGHT_SCALE,
      follow: rectAt && rect
        ? { rectAt, x: (rect.x + rect.width / 2 - from.x) * from.z, y: (rect.y + rect.height / 2 - from.y) * from.z }
        : null,
    };
    requestFrame();
  }, [requestFrame]);

  const cancelFlight = useCallback(() => {
    clearCommitTimer();
    flightRef.current = null;
    zoomSmoothRef.current = null;
    flingRef.current = null;
  }, []);

  const fling = useCallback((vx: number, vy: number) => {
    if (!motionOnRef.current) return;
    flingRef.current = { vx, vy };
    requestFrame();
  }, [requestFrame]);

  const isZooming = useCallback(() => Boolean(flightRef.current || zoomSmoothRef.current), []);

  const isFlinging = useCallback(() => flingRef.current !== null, []);

  const getTargetZoom = useCallback(() => {
    if (zoomSmoothRef.current) return zoomSmoothRef.current.targetZ;
    const target = flightRef.current?.to;
    if (!target) return cameraRef.current.z;
    return (typeof target === "function" ? target() : target).z;
  }, []);

  const subscribeFrame = useCallback((listener: (now: number, dt: number) => void) => {
    frameListenersRef.current.add(listener);
    return () => { frameListenersRef.current.delete(listener); };
  }, []);

  const zoomTo = useCallback((screen: SpacePoint, wantedZ: number) => {
    cancelFlight();
    const targetZ = clampZoom(wantedZ);
    const world = screenToWorld(cameraRef.current, screen);
    const anchor = resolveAnchorRef.current ? resolveAnchorRef.current(screen, cameraRef.current) : null;
    if (!motionOnRef.current) {
      setLiveCamera(anchoredCameraAt(screen, world, anchor, targetZ), { commit: true });
      return;
    }
    zoomSmoothRef.current = { screen, world, anchor, targetZ };
    requestFrame();
  }, [cancelFlight, setLiveCamera, requestFrame]);

  const zoomAtPointer = useCallback((clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => {
    zoomTo({ x: clientX - box.left, y: clientY - box.top }, getTargetZoom() * wheelZoomFactor(deltaY, deltaMode, box.height));
  }, [getTargetZoom, zoomTo]);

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
    if (motionOn || cameraMoving() || frameRequestedRef.current || cameraDirtyRef.current) ensureScheduledRef.current();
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
    requestFrame,
    zoomTo,
    fling,
    getTargetZoom,
    isZooming,
    isFlinging,
    zoomAtPointer,
  }), [setLiveCamera, commitCamera, animateTo, cancelFlight, subscribeFrame, requestFrame, zoomTo, fling, getTargetZoom, isZooming, isFlinging, zoomAtPointer]);
}
