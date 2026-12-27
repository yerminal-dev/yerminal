import { describe, expect, it } from "vitest";
import { agentStateFor, waitingTerminals } from "../../../src/features/terminal/space/spaceLinks";

describe("space links and agent states", () => {
  it("derives running, waiting, reported and exited states", () => {
    expect(agentStateFor({ id: "a", parentId: "p" })).toBe("running");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "waiting" })).toBe("waiting");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "reported" })).toBe("reported");
    expect(agentStateFor({ id: "a", parentId: "p", agentStatus: "reported", exited: true })).toBe("exited");
    expect(agentStateFor({ id: "plain" })).toBeNull();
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
});
