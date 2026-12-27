import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { computeOrbitPlan } from "../../../src/features/terminal/space/spaceOrbit";
import { defaultSpaceDoc, readSpaceDoc, spaceStorageKey, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { openingOrientation } from "../../../src/features/terminal/space/spaceTrackball";
import { buildSpacePoses, makeSpaceTileLayout, spaceTileInput } from "../../../src/features/terminal/space/spacePoses";
import { useTerminalSpace, type UseTerminalSpaceArgs } from "../../../src/features/terminal/space/useTerminalSpace";

const session = (id: string, parentId?: string) => ({
  id,
  name: id,
  shell: "bash" as const,
  shellLabel: "bash",
  workingDirectory: null,
  exited: false,
  ...(parentId ? { parentId } : {}),
});

function hooksArgs(count = 10): UseTerminalSpaceArgs {
  const ids = Array.from({ length: count }, (_, index) => `t${index}`);
  return {
    workspaceId: "w-controller",
    groups: [{ id: "g1", terminalIds: ids }],
    terminals: ids.map((id, index) => session(id, index === 0 ? undefined : "t0")),
    activeGroupId: "g1",
    activeTerminalId: ids[0],
    restoring: false,
  };
}

function storedDoc(workspaceId = "w-controller") {
  return JSON.parse(localStorage.getItem(spaceStorageKey(workspaceId)) ?? "{}");
}

beforeEach(() => {
  localStorage.clear();
});

describe("useTerminalSpace controller", () => {
  it("exposes a frame snapshot with frames, poses and a bounded live set", () => {
    const args = hooksArgs(10);
    const doc = { ...defaultSpaceDoc(), mode: "floating" as const, motion: "off" as const, cameraSet: true };
    writeSpaceDoc(args.workspaceId, doc);
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: args });
    const frame = hook.result.current.frame.get();
    expect(frame.layout).toBe("constellations");
    expect(Object.keys(frame.poses).sort()).toEqual(args.terminals.map((terminal) => terminal.id).sort());
    expect(frame.live.size).toBeLessThanOrEqual(8);
    expect(frame.camera).toEqual(hook.result.current.getCamera());

    const input = spaceTileInput(args.groups, args.terminals);
    const tiles = makeSpaceTileLayout(input, "constellations");
    const pose = buildSpacePoses({ layout: "constellations", tiles, orbitPlan: null, z: 0.8 }).poses.t0;
    const camera = { x: pose.x + pose.width / 2 - 512, y: pose.y + pose.height / 2 - 384, z: 0.8 };
    writeSpaceDoc(args.workspaceId, { ...doc, camera });
    const liveHook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: args });
    const liveFrame = liveHook.result.current.frame.get();
    expect(liveFrame.live.size).toBeLessThanOrEqual(8);
    expect(liveFrame.live.has("t0")).toBe(true);
    for (const id of liveFrame.live) {
      expect(liveFrame.poses[id].progress).toBeGreaterThan(0.37);
    }
  });

  it("stores motion, resizes only at 100% into windowSizes and moves into tileOffsets", () => {
    const args = hooksArgs(3);
    const doc = { ...defaultSpaceDoc(), mode: "floating" as const, motion: "calm" as const, cameraSet: true, camera: { x: 0, y: 0, z: 0.5 } };
    writeSpaceDoc(args.workspaceId, doc);
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: args });
    expect(hook.result.current.motion).toBe("calm");
    act(() => { hook.result.current.setMotion("off"); });
    expect(hook.result.current.motion).toBe("off");
    const beforeWidth = hook.result.current.frame.get().poses.t1.width;
    let handled = false;
    act(() => { handled = hook.result.current.nudgeResize("t1", "right", "ArrowRight"); });
    expect(handled).toBe(false);
    expect(hook.result.current.frame.get().poses.t1.width).toBe(beforeWidth);

    act(() => { hook.result.current.setMotion("lively"); });
    hook.unmount();
    expect(storedDoc().motion).toBe("lively");

    localStorage.clear();
    const input = spaceTileInput(args.groups, args.terminals);
    const tiles = makeSpaceTileLayout(input, "constellations");
    const camera = {
      x: tiles.bounds.x + tiles.bounds.width / 2 - 512,
      y: tiles.bounds.y + tiles.bounds.height / 2 - 384,
      z: 1,
    };
    writeSpaceDoc(args.workspaceId, { ...doc, camera });
    const fullHook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: args });
    const fullBeforeWidth = fullHook.result.current.frame.get().poses.t1.width;
    act(() => { expect(fullHook.result.current.nudgeResize("t1", "right", "ArrowRight")).toBe(true); });
    expect(fullHook.result.current.frame.get().poses.t1.width).toBeCloseTo(fullBeforeWidth + 24, 5);
    fullHook.unmount();
    expect(storedDoc().windowSizes.t1.width).toBeCloseTo(960 + 24, 5);
  });

  it("turns the orbit scene and saves the orientation in the doc", () => {
    const args = hooksArgs(4);
    const doc = { ...defaultSpaceDoc(), layout: "orbit" as const, mode: "floating" as const, motion: "off" as const, cameraSet: true, camera: { x: 0, y: 0, z: 0.2 } };
    writeSpaceDoc(args.workspaceId, doc);
    const hook = renderHook((props: UseTerminalSpaceArgs) => useTerminalSpace(props), { initialProps: args });
    const opening = openingOrientation();
    expect(hook.result.current.layout).toBe("orbit");
    expect(hook.result.current.frame.get().labels.length).toBeGreaterThan(0);
    const before = hook.result.current.frame.get().poses.t1;
    act(() => { hook.result.current.turnScene(60, 25); });
    const after = hook.result.current.frame.get().poses.t1;
    expect(after.x !== before.x || after.y !== before.y || after.width !== before.width).toBe(true);
    act(() => { hook.result.current.endTurn(60, 25, 0.02); });
    act(() => { hook.result.current.resetView(); });
    const reset = hook.result.current.frame.get().poses.t1;
    const expectedReset = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan: computeOrbitPlan(spaceTileInput(args.groups, args.terminals)),
      z: hook.result.current.getCamera().z,
      orbit: opening,
    }).poses.t1;
    expect(reset.x).toBeCloseTo(expectedReset.x, 4);
    expect(reset.y).toBeCloseTo(expectedReset.y, 4);
    act(() => { hook.result.current.turnScene(30, 10); });
    act(() => { hook.result.current.endTurn(30, 10, 0.02); });
    hook.unmount();
    const saved = readSpaceDoc(args.workspaceId, args.groups, args.activeGroupId);
    expect(saved.orbit.x === opening.x && saved.orbit.y === opening.y && saved.orbit.z === opening.z && saved.orbit.w === opening.w).toBe(false);
  });
});
