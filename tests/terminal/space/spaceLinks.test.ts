import { describe, expect, it } from "vitest";
import { agentStateFor, buildSpaceLinks, LINK_OPACITY, spaceLinkFade, spaceLinkPath, waitingTerminals } from "../../../src/features/terminal/space/spaceLinks";

describe("space links and agent states", () => {
  it("derives running, waiting, reported and exited states", () => {
    expect(agentStateFor({ id: "a", parentId: "p" })).toBe("running");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "waiting" })).toBe("waiting");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "reported" })).toBe("reported");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "reported", exited: true })).toBe("exited");
    expect(agentStateFor({ id: "plain" })).toBeNull();
  });

  it("links real parent-child pairs and skips missing or self parents", () => {
    const links = buildSpaceLinks([
      { id: "root" },
      { id: "child", parentId: "root", agentStatus: "waiting" },
      { id: "orphan", parentId: "missing" },
      { id: "self", parentId: "self" },
    ]);
    expect(links).toEqual([{ id: "root->child", parentId: "root", childId: "child", state: "waiting" }]);
  });

  it("lists waiting terminals from agent status and attention marks", () => {
    const list = waitingTerminals([
      { id: "a", agentStatus: "waiting" as const },
      { id: "b", agentStatus: "running" as const },
      { id: "c" },
      { id: "d", agentStatus: "waiting" as const, exited: true },
    ], new Set(["c"]));
    expect(list.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("builds curved paths and lane corridor paths", () => {
    const parent = { x: 0, y: 0, width: 200, height: 100 };
    const child = { x: 500, y: 0, width: 200, height: 100 };
    expect(spaceLinkPath(parent, child, "constellations")).toMatch(/^M .* C .*$/);
    expect(spaceLinkPath(parent, child, "lanes", -40)).toContain("-40.0");
  });

  it("fades links out as the card grows to the terminal", () => {
    expect(spaceLinkFade(0)).toBe(1);
    expect(spaceLinkFade(0.225)).toBeCloseTo(0.5);
    expect(spaceLinkFade(0.45)).toBe(0);
    expect(spaceLinkFade(1)).toBe(0);
    expect(spaceLinkFade(Number.NaN)).toBe(1);
    expect(LINK_OPACITY).toEqual({ running: 0.75, waiting: 1, reported: 0.9, exited: 0.45 });
  });
});
