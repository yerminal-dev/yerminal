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
  /** Null when something changed since the last build; the next reader or frame builds it again. */
  const snapshotRef = useRef<SpaceFrameSnapshot | null>(null);
  const lastRevisionRef = useRef<string | null>(null);
  buildRef.current = build;
  onFrameRef.current = onFrame;
  onTickRef.current = onTick;

  if (lastRevisionRef.current !== revision) {
    lastRevisionRef.current = revision;
    snapshotRef.current = null;
  }

  // A mouse may report many moves per frame, so a change only marks the snapshot and asks for one frame.
  const refresh = useCallback(() => {
    snapshotRef.current = null;
    requestFrame();
  }, [requestFrame]);

  useEffect(() => { refresh(); }, [revision, refresh]);

  useEffect(() => subscribeFrame((now, dt) => {
    onTickRef.current?.(now, dt);
    const next = buildRef.current();
    snapshotRef.current = next;
    for (const listener of [...listenersRef.current]) listener(next);
    onFrameRef.current?.(next);
  }), [subscribeFrame]);

  const frame = useMemo<SpaceFrameSource>(() => ({
    get: () => snapshotRef.current ??= buildRef.current(),
    subscribe: (listener) => {
      listenersRef.current.add(listener);
      return () => { listenersRef.current.delete(listener); };
    },
  }), []);
  return { frame, refresh };
}
