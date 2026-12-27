export type TerminalLayoutMode = "tiled" | "floating";
export type TerminalDockEdge = "left" | "right" | "top" | "bottom";
export type SpaceLayoutKind = "constellations" | "lanes" | "orbit";
export type SpaceDetail = "near" | "mid" | "far";
export type SpaceFilter = "all" | string;

export type SpacePoint = { x: number; y: number };
export type SpaceSize = { width: number; height: number };
export type SpaceRect = { x: number; y: number; width: number; height: number };
export type SpaceCamera = { x: number; y: number; z: number };

export type SpaceTerminalGroup = { id: string; terminalIds: readonly string[] };
export type SpaceTerminalRef = { id: string; parentId?: string };
export type SpaceDockEdge = TerminalDockEdge;
