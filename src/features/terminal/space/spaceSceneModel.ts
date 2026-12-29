import type { SpaceCardState } from "./spaceCardText";
import type { SpaceFrameSnapshot } from "./spaceFrame";
import type { SpacePose, SpaceTileKind } from "./spaceModel";
import type { SpaceSize } from "./spaceTypes";

export type SpaceSceneCard = {
  id: string;
  name: string;
  tool: string;
  path: string;
  kind: SpaceTileKind;
  state: SpaceCardState;
  parentId?: string;
  groupId: string;
  groupName: string;
  tileSize: SpaceSize;
  selected: boolean;
  hidden: boolean;
  /** An inline name box covers the title. */
  editing: boolean;
  /** Some terminal below this one waits for an answer. */
  waits: boolean;
  /** Top-most ancestor; cards with the same root form a family. */
  rootId: string;
};

export type SpaceSceneModel = {
  cards: readonly SpaceSceneCard[];
  groups: readonly { id: string; name: string; count: number }[];
  familySize: Readonly<Record<string, number>>;
};

export type SceneCardInput = Omit<SpaceSceneCard, "waits" | "rootId">;

export function buildSceneModel(input: readonly SceneCardInput[], groups: SpaceSceneModel["groups"]): SpaceSceneModel {
  const byId = new Map(input.map((card) => [card.id, card]));
  const waits = new Set<string>();
  const roots: Record<string, string> = {};
  const familySize: Record<string, number> = {};
  for (const card of input) {
    const seen = new Set([card.id]);
    let current = card;
    while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
      current = byId.get(current.parentId)!;
      seen.add(current.id);
      if (card.state === "waiting") waits.add(current.id);
    }
    roots[card.id] = current.id;
    familySize[current.id] = (familySize[current.id] ?? 0) + 1;
  }
  return {
    cards: input.map((card) => ({ ...card, waits: waits.has(card.id), rootId: roots[card.id] })),
    groups,
    familySize,
  };
}

/** One card as it stands on screen in the current frame. */
export type SceneBody = {
  card: SpaceSceneCard;
  pose: SpacePose;
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  rw: number;
  rh: number;
  parent: SceneBody | null;
  onScreen: boolean;
};

/** Screen box of a card. At 100% it sits on whole device pixels, so the terminal text stays sharp. */
export function screenBox(pose: SpacePose, camera: SpaceFrameSnapshot["camera"], dpr = 1) {
  const z = camera.z;
  let x = (pose.x - camera.x) * z;
  let y = (pose.y - camera.y) * z;
  if (Math.abs(z - 1) <= 1e-6) {
    x = Math.round(x * dpr) / dpr;
    y = Math.round(y * dpr) / dpr;
  }
  return { x, y, w: pose.width * z, h: pose.height * z };
}

/** Bodies in paint order: Orbit by depth, the flat layouts leads, waiting and selected cards last. */
export function sceneBodies(snapshot: SpaceFrameSnapshot, model: SpaceSceneModel, dpr = 1): SceneBody[] {
  const { camera, poses, viewport } = snapshot;
  const byId = new Map<string, SceneBody>();
  const bodies: SceneBody[] = [];
  model.cards.forEach((card, index) => {
    const pose = poses[card.id];
    if (!pose || card.hidden) return;
    const box = screenBox(pose, camera, dpr);
    const body: SceneBody = {
      card, pose, index, ...box,
      cx: box.x + box.w / 2,
      cy: box.y + box.h / 2,
      rw: box.w / 2,
      rh: box.h / 2,
      parent: null,
      onScreen: box.x + box.w >= -30 && box.x <= viewport.width + 30 && box.y + box.h >= -30 && box.y <= viewport.height + 30,
    };
    byId.set(card.id, body);
    bodies.push(body);
  });
  for (const body of bodies) if (body.card.parentId) body.parent = byId.get(body.card.parentId) ?? null;
  const rank = (body: SceneBody) => (body.card.selected ? 4 : 0) + (body.card.state === "waiting" ? 2 : 0) + (body.card.kind === "lead" ? 1 : 0);
  const byDepth = snapshot.layout === "orbit" && (bodies[0]?.pose.progress ?? 1) < 1;
  return bodies.sort((a, b) => (byDepth ? a.pose.order - b.pose.order : 0) || rank(a) - rank(b) || a.index - b.index);
}

