export type OrbitStatus = "running" | "waiting" | "done" | "idle";
export type OrbitChoice = { label: string; input: string };
export type OrbitCardData = {
  id: string;
  name: string;
  role: string;
  status: OrbitStatus;
  time: string;
  task: string;
  /** Last meaningful context lines above the question, shown as the command line. */
  context?: string;
  lineCount: number;
  choices: readonly OrbitChoice[];
  parentId?: string;
  parentName?: string;
  /** Orbits its parent instead of the core. */
  satellite: boolean;
  childCount: number;
  minimized: boolean;
  groupId?: string;
};
export type OrbitSpeed = 1 | 2 | 4;
export type OrbitPrefs = { minimizedIds: readonly string[]; running: boolean; speed: OrbitSpeed };
export type OrbitPoint = { x: number; y: number };
export type OrbitSize = { width: number; height: number };
export const ORBIT_HUB_SIZE: OrbitSize = { width: 132, height: 84 };
export type OrbitNode = { id: string; parentId?: string; satellite: boolean; size: OrbitSize; groupId?: string };
export type OrbitDrag = { id: string; point: OrbitPoint } | null;
/** Pixel positions of card centres inside the stage; scale applies to every card. */
export type OrbitFrame = {
  points: Readonly<Record<string, OrbitPoint>>;
  hubs: Readonly<Record<string, OrbitPoint>>;
  scale: number;
  core: OrbitPoint;
  rings: readonly { rx: number; ry: number }[];
  hubs: Readonly<Record<string, OrbitPoint>>;
  compact: boolean;
  content: OrbitSize;
};
export interface OrbitEngine {
  setNodes(nodes: readonly OrbitNode[]): void;
  setStage(size: OrbitSize): void;
  setDrag(drag: OrbitDrag): void;
  /** Advances by dt seconds; dt 0 only recomputes. Deterministic. */
  step(dt: number, options: { moving: boolean; speed: OrbitSpeed }): OrbitFrame;
  /** True while a released card is still returning. */
  settling(): boolean;
}
