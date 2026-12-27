import { useCallback, useEffect, useMemo, useRef } from "react";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";

type FrameArgs = {
  build: () => SpaceFrameSnapshot;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
  requestFrame: () => void;
  onFrame?: (snapshot: SpaceFrameSnapshot) => void;
  onTick?: (now: number, dt: number) => void;
  revision: string;
};

export type UseSpaceFrameResult = {
  frame: SpaceFrameSource;
  refresh: () => void;
};

/** Builds frame snapshots on the existing camera animation frame loop; it never starts a second rAF loop. */
export function useSpaceFrame({ build, subscribeFrame, requestFrame, onFrame, onTick, revision }: FrameArgs): UseSpaceFrameResult {
  const buildRef = useRef(build);
  const onFrameRef = useRef(onFrame);
  const onTickRef = useRef(onTick);
  const listenersRef = useRef(new Set<(snapshot: SpaceFrameSnapshot) => void>());
  const snapshotRef = useRef<SpaceFrameSnapshot | null>(null);
  const lastRevisionRef = useRef<string | null>(null);
  buildRef.current = build;
  onFrameRef.current = onFrame;
  onTickRef.current = onTick;

  if (snapshotRef.current === null || lastRevisionRef.current !== revision) {
    lastRevisionRef.current = revision;
    snapshotRef.current = build();
  }

  const rebuild = useCallback((notify: boolean) => {
    const next = buildRef.current();
    snapshotRef.current = next;
    if (!notify) return;
    for (const listener of [...listenersRef.current]) listener(next);
    onFrameRef.current?.(next);
  }, []);

  useEffect(() => {
    rebuild(false);
    requestFrame();
  }, [revision, rebuild, requestFrame]);

  useEffect(() => subscribeFrame((now, dt) => {
    onTickRef.current?.(now, dt);
    rebuild(true);
  }), [subscribeFrame, rebuild]);

  const source = useMemo<SpaceFrameSource>(() => ({
    get: () => snapshotRef.current ?? buildRef.current(),
    subscribe: (listener) => {
      listenersRef.current.add(listener);
      return () => { listenersRef.current.delete(listener); };
    },
  }), []);

  const refresh = useCallback(() => {
    rebuild(false);
    requestFrame();
  }, [rebuild, requestFrame]);
  return { frame: source, refresh };
}
