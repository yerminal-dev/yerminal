import type { SpaceRect, SpaceTerminalGroup, SpaceTerminalRef } from "./spaceTypes";

export type SpaceTileKind = "lead" | "agent" | "grand" | "shell";
export type SpaceTileTerminal = SpaceTerminalRef & { isAgent: boolean };
export type SpaceTileInput = {
  groups: readonly SpaceTerminalGroup[];
  terminals: readonly SpaceTileTerminal[];
};
export type SpaceTile = {
  id: string;
  groupId: string;
  parentId?: string;
  depth: number;
  kind: SpaceTileKind;
  rect: SpaceRect;
};
export type SpaceTileLayout = {
  tiles: Readonly<Record<string, SpaceTile>>;
  order: readonly string[];
  groupBounds: Readonly<Record<string, SpaceRect>>;
  bounds: SpaceRect;
};
export type SpaceQuat = { x: number; y: number; z: number; w: number };
export type SpaceMotion = "off" | "calm" | "lively";
/** World-space rect of a card plus depth: scale 1 and fade 0 mean no depth effect. */
export type SpacePose = SpaceRect & {
  scale: number;
  fade: number;
  order: number;
  progress: number;
};
