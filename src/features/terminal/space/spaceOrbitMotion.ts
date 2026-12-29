import type { SpaceMotion } from "./spaceModel";
import { orbitPhaseSpeeds, type SpaceOrbitPhase } from "./spaceOrbit";

/** Rates (per second) at which a wheel eases to rest under the pointer and back up afterwards. */
const REST_RATE = 5;
const START_RATE = 1.8;

/** Where the wheels stand and how fast each turns, as a share (0..1) of its full speed. */
export type SpaceOrbitDrive = {
  phase: SpaceOrbitPhase;
  shared: number;
  groups: Readonly<Record<string, number>>;
};

export type SpaceOrbitHold = {
  /** A camera move, a drag or a readable terminal: everything stands still at once. */
  all: boolean;
  /** The group under the pointer; it and the shared circle ease to rest. */
  groupId: string | null;
};

export function restingOrbitDrive(phase: SpaceOrbitPhase = { shared: 0, group: 0 }): SpaceOrbitDrive {
  return { phase, shared: 0, groups: {} };
}

function ease(speed: number, wanted: number, dt: number): number {
  const next = speed + (wanted - speed) * (1 - Math.exp(-dt * (wanted > 0 ? START_RATE : REST_RATE)));
  return Math.abs(wanted - next) < 0.012 ? wanted : next;
}

/** Advances every wheel by dt seconds; the result only depends on elapsed time, not on the frame rate. */
export function stepOrbitDrive(
  drive: SpaceOrbitDrive,
  groupIds: readonly string[],
  motion: SpaceMotion,
  dt: number,
  hold: SpaceOrbitHold,
): SpaceOrbitDrive {
  if (motion === "off" || hold.all || !(dt > 0)) return { phase: drive.phase, shared: 0, groups: {} };
  const speeds = orbitPhaseSpeeds(motion);
  const shared = ease(drive.shared, hold.groupId === null ? 1 : 0, dt);
  const groups: Record<string, number> = {};
  const turned: Record<string, number> = {};
  for (const id of groupIds) {
    groups[id] = ease(drive.groups[id] ?? 0, hold.groupId === id ? 0 : 1, dt);
    turned[id] = (drive.phase.groups?.[id] ?? drive.phase.group) + speeds.group * groups[id] * dt;
  }
  return {
    phase: { shared: drive.phase.shared + speeds.shared * shared * dt, group: drive.phase.group, groups: turned },
    shared,
    groups,
  };
}
