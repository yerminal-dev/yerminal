import { useEffect, useMemo, useRef } from "react";
import { morphPhaseAlphas, morphProgress, easedProgress } from "./spaceMorph";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { drawSceneCards } from "./spaceSceneCards";
import { drawSceneLabels, layoutSceneLabels, type SceneLabel } from "./spaceSceneLabels";
import { drawLaneRules, drawSceneLinks, drawSceneRings, type SceneMotion } from "./spaceSceneLinks";
import { sceneBodies, type SpaceSceneModel } from "./spaceSceneModel";
import { readScenePalette, type ScenePalette } from "./spaceScenePalette";
import { clearSceneTextCache } from "./spaceSceneText";
import { subscribeTerminalPreview } from "./spacePreviewStore";
import { beginScreenReads, invalidateTerminalScreens, screenReadsPostponed, subscribeTerminalScreens } from "./terminalScreens";
import { smoothstep } from "./spaceCamera";
import { scenePixelRatio, SpaceBackdrop } from "./SpaceBackdrop";

type Props = {
  frame: SpaceFrameSource;
  model: SpaceSceneModel;
  requestFrame: () => void;
  onSelectGroup: (groupId: string) => void;
};

const FAMILY_MS = 350;
const ENTER_STAGGER_MS = 26;
const ENTER_MS = 480;
/** A real terminal has fully covered the painted text by then. */
const COVER_MS = 260;
const CONTENT_REFRESH_MS = 250;

/** Paint state that outlives one frame but never causes a React render. */
type SceneMemory = {
  enteredAt: number;
  familyRoot: string | null;
  familyOn: boolean;
  familyAt: number;
  liveSince: Map<string, number>;
};

function familyMix(memory: SceneMemory, snapshot: SpaceFrameSnapshot, model: SpaceSceneModel, now: number): number {
  const card = snapshot.hovered ? model.cards.find((item) => item.id === snapshot.hovered) : undefined;
  const root = card && model.familySize[card.rootId] > 1 ? card.rootId : null;
  if (Boolean(root) !== memory.familyOn || (root && root !== memory.familyRoot)) {
    memory.familyOn = Boolean(root);
    memory.familyAt = now;
    if (root) memory.familyRoot = root;
  }
  if (!memory.familyRoot) return 0;
  const u = snapshot.motion === "off" ? 1 : smoothstep((now - memory.familyAt) / FAMILY_MS);
  return memory.familyOn ? u : 1 - u;
}

export function paintSpaceScene(
  ctx: CanvasRenderingContext2D,
  snapshot: SpaceFrameSnapshot,
  model: SpaceSceneModel,
  palette: ScenePalette,
  memory: SceneMemory,
  now: number,
  dpr: number,
): { labels: SceneLabel[]; settling: boolean } {
  const { viewport, camera } = snapshot;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, viewport.width, viewport.height);
  const bodies = sceneBodies(snapshot, model, dpr);
  const mix = familyMix(memory, snapshot, model, now);
  const motion: SceneMotion = { time: snapshot.time, motion: snapshot.motion, familyMix: mix, familyRoot: memory.familyRoot };
  const age = snapshot.motion === "off" ? Infinity : now - memory.enteredAt;
  const entrance = (index: number) => smoothstep((age - index * ENTER_STAGGER_MS) / ENTER_MS);
  const entered = age >= model.cards.length * ENTER_STAGGER_MS + ENTER_MS;
  const enterAll = Math.min(1, age / Math.max(1, model.cards.length * ENTER_STAGGER_MS));
  const progress = morphProgress(camera.z);
  const lineAlpha = morphPhaseAlphas(progress).links * enterAll * snapshot.arrival;

  const covered = new Set<string>();
  for (const id of [...memory.liveSince.keys()]) if (snapshot.zooming || !snapshot.live.has(id)) memory.liveSince.delete(id);
  if (!snapshot.zooming) {
    for (const id of snapshot.live) {
      const since = memory.liveSince.get(id) ?? now;
      memory.liveSince.set(id, since);
      if (now - since > COVER_MS) covered.add(id);
    }
  }

  drawLaneRules(ctx, snapshot, model.groups.map((group) => ({ ids: model.cards.filter((card) => card.groupId === group.id && !card.hidden).map((card) => card.id) })), palette, (1 - easedProgress(progress)) * snapshot.arrival);
  drawSceneRings(ctx, snapshot, palette, lineAlpha);
  drawSceneLinks(ctx, snapshot, bodies, palette, motion, lineAlpha);
  const labels = layoutSceneLabels(ctx, snapshot, model, bodies, palette);
  const hiddenLabels = new Set(labels.filter((label) => label.alpha < 0.5).map((label) => label.id));
  beginScreenReads();
  drawSceneCards({ ctx, snapshot, bodies, palette, motion, hiddenLabels, entrance, covered });
  drawSceneLabels(ctx, labels, palette, enterAll * snapshot.arrival);
  // One more look is needed when a terminal has just faded in, so its painted copy underneath goes away.
  const covering = covered.size < memory.liveSince.size;
  return { labels, settling: !entered || covering || screenReadsPostponed() || (memory.familyRoot !== null && snapshot.motion !== "off" && now - memory.familyAt < FAMILY_MS) };
}

/** Paints every card, link, ring and group name on one canvas; the cards' DOM boxes above it only take input. */
export function SpaceScene({ frame, model, requestFrame, onSelectGroup }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRefs = useRef(new Map<string, HTMLButtonElement>());
  const memoryRef = useRef<SceneMemory>({ enteredAt: performance.now(), familyRoot: null, familyOn: false, familyAt: 0, liveSince: new Map() });
  const paletteRef = useRef<ScenePalette | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const shell = canvas.closest(".app-shell");
    paletteRef.current = readScenePalette(shell);
    const paint = (snapshot: SpaceFrameSnapshot) => {
      const palette = paletteRef.current;
      if (!ctx || !palette || snapshot.viewport.width <= 0) return;
      const dpr = scenePixelRatio();
      const width = Math.max(1, Math.round(snapshot.viewport.width * dpr));
      const height = Math.max(1, Math.round(snapshot.viewport.height * dpr));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const { labels, settling } = paintSpaceScene(ctx, snapshot, modelRef.current, palette, memoryRef.current, performance.now(), dpr);
      const placed = new Map(labels.map((label) => [label.id, label]));
      for (const [id, button] of labelRefs.current) {
        const label = placed.get(id);
        const shown = Boolean(label && label.alpha > 0.5);
        const display = shown ? "" : "none";
        if (button.style.display !== display) button.style.display = display;
        if (label && shown) {
          button.style.transform = `translate(${label.x.toFixed(1)}px, ${label.y.toFixed(1)}px)`;
          button.style.width = `${label.w.toFixed(1)}px`;
        }
      }
      if (settling) requestFrame();
    };
    paint(frame.get());
    const unsubscribe = frame.subscribe(paint);

    let refreshTimer: number | null = null;
    const contentChanged = () => {
      if (refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        requestFrame();
      }, CONTENT_REFRESH_MS);
    };
    const stopPreview = subscribeTerminalPreview(contentChanged);
    const stopScreens = subscribeTerminalScreens(contentChanged);
    const restyle = () => {
      paletteRef.current = readScenePalette(shell);
      clearSceneTextCache();
      invalidateTerminalScreens();
      requestFrame();
    };
    const observer = shell && typeof MutationObserver !== "undefined" ? new MutationObserver(restyle) : null;
    if (shell) observer?.observe(shell, { attributes: true, attributeFilter: ["style", "data-theme"] });
    let mounted = true;
    void document.fonts?.ready.then(() => { if (mounted) restyle(); });
    return () => {
      mounted = false;
      unsubscribe();
      stopPreview();
      stopScreens();
      observer?.disconnect();
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [frame, requestFrame]);

  // A changed name, state or selection shows on the next frame.
  useEffect(() => { requestFrame(); }, [model, requestFrame]);

  const groups = useMemo(() => model.groups.map(({ id, name }) => ({ id, name })), [model.groups]);
  return <>
    <SpaceBackdrop />
    <canvas ref={canvasRef} className="space-scene" aria-hidden="true" />
    <div className="space-scene-labels">
      {groups.map((group) => <button
        key={group.id}
        type="button"
        ref={(element) => {
          if (element) labelRefs.current.set(group.id, element);
          else labelRefs.current.delete(group.id);
        }}
        className="space-group-label"
        data-group={group.id}
        style={{ display: "none" }}
        aria-label={`Fly to group ${group.name}`}
        title={`Fly to group ${group.name}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onSelectGroup(group.id);
        }}
      />)}
    </div>
  </>;
}
