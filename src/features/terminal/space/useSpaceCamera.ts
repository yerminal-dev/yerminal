import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { clampZoom, interpolateCamera, wheelZoomFactor, zoomAtScreen } from "./spaceCamera";
import type { SpaceCamera } from "./spaceTypes";
import type { SpaceViewportBox } from "./spaceInteraction";

export type SpaceCameraControls = {
  cameraRef: MutableRefObject<SpaceCamera>;
  applyCamera: (next: SpaceCamera) => void;
  animateTo: (target: SpaceCamera, duration?: number) => void;
  cancelFlight: () => void;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
  zoomAtPointer: (clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => void;
};

type Flight = { from: SpaceCamera; to: SpaceCamera; start: number; duration: number };

type Args = {
  mode: "tiled" | "floating";
  camera: SpaceCamera;
  onCamera: (next: SpaceCamera) => void;
  animationOn: boolean;
  viewportVisible: boolean;
  pageVisible: boolean;
};

export function useSpaceCamera({ mode, camera, onCamera, animationOn, viewportVisible, pageVisible }: Args): SpaceCameraControls {
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const flightRef = useRef<Flight | null>(null);
  const frameListenersRef = useRef(new Set<(now: number, dt: number) => void>());
  const motionRef = useRef(animationOn);
  motionRef.current = animationOn;

  const applyCamera = useCallback((next: SpaceCamera) => {
    cameraRef.current = next;
    onCamera(next);
  }, [onCamera]);

  const animateTo = useCallback((target: SpaceCamera, duration = 460) => {
    if (!motionRef.current) {
      flightRef.current = null;
      applyCamera(target);
      return;
    }
    flightRef.current = { from: cameraRef.current, to: target, start: performance.now(), duration };
  }, [applyCamera]);

  const cancelFlight = useCallback(() => {
    flightRef.current = null;
  }, []);

  const subscribeFrame = useCallback((listener: (now: number, dt: number) => void) => {
    frameListenersRef.current.add(listener);
    return () => { frameListenersRef.current.delete(listener); };
  }, []);

  const zoomAtPointer = useCallback((clientX: number, clientY: number, deltaY: number, deltaMode: number, box: SpaceViewportBox) => {
    const factor = wheelZoomFactor(deltaY, deltaMode, box.height);
    const targetZoom = clampZoom(cameraRef.current.z * factor);
    const screen = { x: clientX - box.left, y: clientY - box.top };
    flightRef.current = null;
    applyCamera(zoomAtScreen(cameraRef.current, screen, targetZoom));
  }, [applyCamera]);

  useEffect(() => {
    if (mode !== "floating" || !animationOn || !viewportVisible || !pageVisible) return;
    let rafId = 0;
    let last = performance.now();
    let stopped = false;
    const tick = (now: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (document.hidden) return;
      const flight = flightRef.current;
      const fullRate = Boolean(flight);
      if (!fullRate && now - last < 1000 / 30 - 0.6) return;
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      if (flight) {
        const progress = Math.min(1, (now - flight.start) / Math.max(1, flight.duration));
        applyCamera(interpolateCamera(flight.from, flight.to, progress));
        if (progress >= 1) flightRef.current = null;
      }
      for (const listener of frameListenersRef.current) listener(now, dt);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
    };
  }, [mode, animationOn, viewportVisible, pageVisible, applyCamera]);

  return useMemo(() => ({ cameraRef, applyCamera, animateTo, cancelFlight, subscribeFrame, zoomAtPointer }), [applyCamera, animateTo, cancelFlight, subscribeFrame, zoomAtPointer]);
}
