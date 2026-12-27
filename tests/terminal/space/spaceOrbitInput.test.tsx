import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSpaceDoc, readSpaceDoc, writeSpaceDoc } from "../../../src/features/terminal/space/spaceStorage";
import { buildSpacePoses, spaceTileInput } from "../../../src/features/terminal/space/spacePoses";
import { computeOrbitPlan } from "../../../src/features/terminal/space/spaceOrbit";
import { openingOrientation } from "../../../src/features/terminal/space/spaceTrackball";
import type { TerminalSpaceController, UseTerminalSpaceArgs } from "../../../src/features/terminal/space/spaceController";
import { useSpaceViewportHandlers } from "../../../src/features/terminal/space/useSpaceViewportHandlers";
import { useTerminalSpace } from "../../../src/features/terminal/space/useTerminalSpace";

const session = (id: string) => ({
  id, name: id, shell: "bash" as const, shellLabel: "bash", workingDirectory: null, exited: false,
});

function argsFor(workspaceId: string, count = 4): UseTerminalSpaceArgs {
  const ids = Array.from({ length: count }, (_, index) => `t${index}`);
  return {
    workspaceId,
    groups: [{ id: "g1", terminalIds: ids }],
    terminals: ids.map(session),
    activeGroupId: "g1",
    activeTerminalId: ids[0],
    restoring: false,
  };
}

function Harness({ args, onSpace }: { args: UseTerminalSpaceArgs; onSpace: (space: TerminalSpaceController) => void }) {
  const space = useTerminalSpace(args);
  onSpace(space);
  const handlers = useSpaceViewportHandlers(space, true, args.workspaceId);
  return <div
    data-testid="viewport"
    className="terminal-layout-scrollport is-space"
    ref={(element) => { space.viewportRef.current = element; }}
    onPointerDown={handlers.onPointerDown}
    onPointerMove={space.movePan}
    onPointerUp={space.endPan}
    onPointerCancel={space.endPan}
  />;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function poseChanged(first: { x: number; y: number; width: number; height: number }, second: { x: number; y: number; width: number; height: number }) {
  return Math.abs(first.x - second.x) > 1e-6 || Math.abs(first.y - second.y) > 1e-6
    || Math.abs(first.width - second.width) > 1e-6 || Math.abs(first.height - second.height) > 1e-6;
}

describe("space orbit pointer input and motion", () => {
  it("turns on left drag, pans on right drag and resets on empty double click", () => {
    const args = argsFor("w-orbit");
    writeSpaceDoc(args.workspaceId, {
      ...defaultSpaceDoc(),
      mode: "floating",
      layout: "orbit",
      motion: "off",
      cameraSet: true,
      camera: { x: 0, y: 0, z: 0.2 },
    });
    let latest: TerminalSpaceController | null = null;
    const { getByTestId, unmount } = render(<Harness args={args} onSpace={(space) => { latest = space; }} />);
    const viewport = getByTestId("viewport");
    const space = () => latest as TerminalSpaceController;
    const beforeTurn = { ...space().frame.get().poses.t1 };

    fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 460, clientY: 325 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 460, clientY: 325 });
    const afterTurn = { ...space().frame.get().poses.t1 };
    expect(poseChanged(beforeTurn, afterTurn)).toBe(true);

    const cameraBeforePan = { ...space().getCamera() };
    const poseBeforePan = { ...space().frame.get().poses.t1 };
    fireEvent.pointerDown(viewport, { button: 2, pointerId: 2, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(viewport, { pointerId: 2, clientX: 450, clientY: 320 });
    fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 450, clientY: 320 });
    expect(space().getCamera().x).not.toBeCloseTo(cameraBeforePan.x, 4);
    expect(space().getCamera().y).not.toBeCloseTo(cameraBeforePan.y, 4);
    expect(poseChanged(poseBeforePan, space().frame.get().poses.t1)).toBe(false);

    fireEvent.dblClick(viewport);
    const expected = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan: computeOrbitPlan(spaceTileInput(args.groups, args.terminals)),
      z: space().getCamera().z,
      orbit: openingOrientation(),
    }).poses.t1;
    expect(space().frame.get().poses.t1.x).toBeCloseTo(expected.x, 4);
    expect(space().frame.get().poses.t1.y).toBeCloseTo(expected.y, 4);
    unmount();
    const savedOrbit = readSpaceDoc(args.workspaceId, args.groups, args.activeGroupId).orbit;
    const opening = openingOrientation();
    expect(savedOrbit.x).toBeCloseTo(opening.x, 8);
    expect(savedOrbit.y).toBeCloseTo(opening.y, 8);
    expect(savedOrbit.z).toBeCloseTo(opening.z, 8);
    expect(savedOrbit.w).toBeCloseTo(opening.w, 8);
  });

  it("applies flights and fits instantly when motion is Off", () => {
    const args = argsFor("w-motion-off", 3);
    writeSpaceDoc(args.workspaceId, {
      ...defaultSpaceDoc(),
      mode: "floating",
      layout: "constellations",
      motion: "off",
      cameraSet: true,
      camera: { x: 0, y: 0, z: 0.3 },
    });
    let latest: TerminalSpaceController | null = null;
    render(<Harness args={args} onSpace={(space) => { latest = space; }} />);
    const space = () => latest as TerminalSpaceController;
    act(() => { space().zoom100(); });
    expect(space().getCamera().z).toBe(1);
    act(() => { space().fitAll(); });
    expect(space().getCamera().z).toBeLessThan(0.4);
  });

  it("lands an Orbit flight centred on its card after the disk has turned", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(768);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768, toJSON: () => ({}),
    } as DOMRect);
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const args = argsFor("w-orbit-fly", 6);
    writeSpaceDoc(args.workspaceId, {
      ...defaultSpaceDoc(),
      mode: "floating",
      layout: "orbit",
      motion: "lively",
      cameraSet: true,
      camera: { x: 0, y: 0, z: 0.2 },
    });
    let latest: TerminalSpaceController | null = null;
    render(<Harness args={args} onSpace={(space) => { latest = space; }} />);
    const space = () => latest as TerminalSpaceController;
    await waitFor(() => expect(space().frame.get().poses.t1).toBeTruthy());
    const startPose = buildSpacePoses({
      layout: "orbit",
      tiles: null,
      orbitPlan: computeOrbitPlan(spaceTileInput(args.groups, args.terminals)),
      z: 1,
      orbit: openingOrientation(),
      phase: { shared: 0, group: 0 },
    }).poses.t1;
    const run = (count: number, step: number) => {
      for (let frame = 0; frame < count && frames.length > 0; frame += 1) {
        now += step;
        const callbacks = frames.splice(0);
        act(() => { for (const callback of callbacks) callback(now); });
      }
    };
    run(60, 50);
    act(() => { space().flyToTerminal("t1"); });
    run(80, 16);
    act(() => {});
    const camera = space().getCamera();
    expect(camera.z).toBe(1);
    const pose = space().frame.get().poses.t1;
    const movedX = (pose.x + pose.width / 2) - (startPose.x + startPose.width / 2);
    const movedY = (pose.y + pose.height / 2) - (startPose.y + startPose.height / 2);
    expect(Math.hypot(movedX, movedY)).toBeGreaterThan(1);
    const screenX = (pose.x + pose.width / 2 - camera.x) * camera.z;
    const screenY = (pose.y + pose.height / 2 - camera.y) * camera.z;
    expect(Math.abs(screenX - space().viewport.width / 2)).toBeLessThan(1);
    expect(Math.abs(screenY - space().viewport.height / 2)).toBeLessThan(1);
  });
});
