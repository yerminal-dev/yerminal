import { useCallback, useEffect, useRef, useState } from "react";
import { pickSpaceDetail, type DetailResult, type DetailWindow } from "./spaceDetail";
import type { SpaceCamera, SpaceDetail, SpaceSize } from "./spaceTypes";

function levelsSignature(result: DetailResult): string {
  return Object.entries(result.levels).map(([id, level]) => `${id}:${level}`).join("|");
}

function fullSignature(result: DetailResult): string {
  const tiers = Object.entries(result.farTiers).map(([id, tier]) => `${id}:${tier}`).join(",");
  const lines = Object.entries(result.midLines).map(([id, count]) => `${id}:${count}`).join(",");
  return `${levelsSignature(result)}|${result.nearIds.join(",")}|${tiers}|${lines}`;
}

export type SpaceDetailState = {
  detail: DetailResult;
  tick: () => void;
  refresh: () => void;
};

/** Keeps LOD state in React only when levels change or the camera settles; live camera reads stay in refs. */
export function useSpaceDetailState(
  detailWindows: readonly DetailWindow[],
  viewport: SpaceSize,
  getCamera: () => SpaceCamera,
): SpaceDetailState {
  const previousRef = useRef<Map<string, SpaceDetail>>(new Map());
  const firstRef = useRef<DetailResult | null>(null);
  if (firstRef.current === null) firstRef.current = pickSpaceDetail(detailWindows, getCamera(), viewport, previousRef.current);
  const initial = firstRef.current;
  previousRef.current = new Map(Object.entries(initial.levels));
  const [detail, setDetail] = useState<DetailResult>(initial);
  const signatureRef = useRef(levelsSignature(initial));
  const fullSignatureRef = useRef(fullSignature(initial));
  const detailWindowsRef = useRef(detailWindows);
  detailWindowsRef.current = detailWindows;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const getCameraRef = useRef(getCamera);
  getCameraRef.current = getCamera;

  const compute = useCallback((force: boolean) => {
    const next = pickSpaceDetail(detailWindowsRef.current, getCameraRef.current(), viewportRef.current, previousRef.current);
    previousRef.current = new Map(Object.entries(next.levels));
    const signature = levelsSignature(next);
    const full = fullSignature(next);
    if (force ? full === fullSignatureRef.current : signature === signatureRef.current) return;
    signatureRef.current = signature;
    fullSignatureRef.current = full;
    setDetail(next);
  }, []);
  const tick = useCallback(() => compute(false), [compute]);
  const refresh = useCallback(() => compute(true), [compute]);

  useEffect(() => {
    compute(true);
  }, [detailWindows, viewport.width, viewport.height, compute]);

  return { detail, tick, refresh };
}
