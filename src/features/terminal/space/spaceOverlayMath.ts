import type { SpaceCamera } from "./spaceTypes";

export function fromWorldPoint(x: number, y: number, camera: SpaceCamera): { x: number; y: number } {
  return { x: (x - camera.x) * camera.z, y: (y - camera.y) * camera.z };
}
