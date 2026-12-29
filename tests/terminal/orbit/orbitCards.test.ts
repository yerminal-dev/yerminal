import { describe, expect, it } from "vitest";
import { buildOrbitCards, minimizeIdle } from "../../../src/features/terminal/orbit/orbitCards";
import type { TerminalSession } from "../../../src/features/terminal/terminalTypes";

const NOW = 1_700_000_000_000;

function terminal(overrides: Partial<TerminalSession> & { id: string }): TerminalSession {
  return {
    name: overrides.id,
    shell: "bash",
    shellLabel: "Bash",
    workingDirectory: null,
    exited: false,
    ...overrides,
  };
}

function build(
  terminals: readonly TerminalSession[],
  options: {
    attentionIds?: readonly string[];
    minimizedIds?: readonly string[];
    lines?: Record<string, readonly string[]>;
    now?: number;
    lineCountOf?: (id: string) => number;
    isActive?: (id: string) => boolean;
    groups?: readonly { id: string; name?: string; terminalIds: readonly string[] }[];
  } = {},
) {
  const lines = options.lines ?? {};
  return buildOrbitCards({
    terminals,
    attentionIds: new Set(options.attentionIds ?? []),
    minimizedIds: options.minimizedIds ?? [],
    linesOf: (id) => lines[id] ?? [],
    now: options.now ?? NOW,
    ...(options.lineCountOf ? { lineCountOf: options.lineCountOf } : {}),
    ...(options.isActive ? { isActive: options.isActive } : {}),
    ...(options.groups ? { groups: options.groups } : {}),
  });
}

describe("buildOrbitCards", () => {
  it("maps real session data, roles, times, tasks and line counts", () => {
    const cards = build([
      terminal({
        id: "a", name: "api lead", profileId: "claude", openedAt: NOW - 21 * 60_000,
      }),
    ], {
      lines: {
        a: ["✓ tests passed", "──────────────", "", "$ "],
      },
    });
    expect(cards).toEqual([{
      id: "a",
      name: "api lead",
      role: "claude",
      status: "running",
      time: "21m",
      task: "tests passed",
      lineCount: 4,
      choices: [],
      satellite: false,
      childCount: 0,
      minimized: false,
    }]);
  });

  it("formats running elapsed time as seconds, minutes and hours", () => {
    expect(build([terminal({ id: "s", profileId: "p", openedAt: NOW - 45_000 }),], {})[0].time).toBe("45s");
    expect(build([terminal({ id: "m", profileId: "p", openedAt: NOW - 21 * 60_000 })], {})[0].time).toBe("21m");
    expect(build([terminal({ id: "h", profileId: "p", openedAt: NOW - 2 * 3_600_000 })], {})[0].time).toBe("2h");
    expect(build([terminal({ id: "none", profileId: "p" })], {})[0].time).toBe("");
    expect(build([terminal({ id: "future", profileId: "p", openedAt: NOW + 5_000 })], {})[0].time).toBe("0s");
  });

  it("derives status, badge text and task from attention and agent state", () => {
    const terminals = [
      terminal({ id: "wait", profileId: "p", agentStatus: "waiting" }),
      terminal({ id: "attention", profileId: "p" }),
      terminal({ id: "exit", profileId: "p", exited: true }),
      terminal({ id: "reported", profileId: "p", agentStatus: "reported", agentReport: "  short result  " }),
      terminal({ id: "agentExit", profileId: "p", agentStatus: "exited" }),
      terminal({ id: "shell" }),
      terminal({ id: "running", profileId: "p", agentStatus: "running", agentReport: "ignored" }),
    ];
    const cards = build(terminals, {
      attentionIds: ["attention"],
      lines: { running: ["running task"], reported: ["fallback line"] },
    });
    expect(cards.map((card) => [card.id, card.status, card.time, card.task])).toEqual([
      ["wait", "waiting", "Waiting", ""],
      ["attention", "waiting", "Waiting", ""],
      ["exit", "done", "Done", ""],
      ["reported", "done", "Done", "short result"],
      ["agentExit", "done", "Done", ""],
      ["shell", "idle", "Idle", ""],
      ["running", "running", "", "running task"],
    ]);
    expect(cards[0].role).toBe("p");
    expect(cards[5].role).toBe("Bash");
  });

  it("offers parsed choices only while waiting", () => {
    const lines = {
      w: ["Do you want to proceed?", "❯ 1. Yes", "  2. No"],
      r: ["Do you want to proceed?", "❯ 1. Yes", "  2. No"],
      d: ["Do you want to proceed?", "❯ 1. Yes", "  2. No"],
    };
    const cards = build([
      terminal({ id: "w", profileId: "p", agentStatus: "waiting" }),
      terminal({ id: "r", profileId: "p" }),
      terminal({ id: "d", profileId: "p", agentStatus: "reported" }),
    ], { lines });
    expect(cards[0].choices).toEqual([{ label: "Yes", input: "1" }, { label: "No", input: "2" }]);
    expect(cards[1].choices).toEqual([]);
    expect(cards[2].choices).toEqual([]);
  });

  it("shows the question as the task of a waiting card, never an option line", () => {
    const cards = build([
      terminal({ id: "prompt", profileId: "p", agentStatus: "waiting" }),
      terminal({ id: "orphan", profileId: "p", agentStatus: "waiting" }),
      terminal({ id: "bare", profileId: "p", agentStatus: "waiting" }),
    ], {
      lines: {
        prompt: [
          "Working...",
          "Approve changes to src/routes.ts?",
          "❯ 1. Yes",
          "  2. No",
          "Esc to cancel · Tab to amend",
        ],
        orphan: ["Running checks", "❯ 1. Yes", "  2. No"],
        bare: ["❯ 1. Yes", "  2. No"],
      },
    });
    expect(cards[0].task).toBe("Approve changes to src/routes.ts?");
    expect(cards[0].context).toBe("Working...");
    expect(cards[0].choices).toEqual([{ label: "Yes", input: "1" }, { label: "No", input: "2" }]);
    expect(cards[1].task).toBe("Running checks");
    expect(cards[1].choices).toEqual([]);
    expect(cards[2].task).toBe("");
    expect(cards[2].choices).toEqual([]);
  });

  it("takes the real buffer line count when a reader is supplied", () => {
    const cards = build([terminal({ id: "a", profileId: "p" })], {
      lines: { a: ["one", "two"] },
      lineCountOf: () => 412,
    });
    expect(cards[0].lineCount).toBe(412);
    const fallback = build([terminal({ id: "a", profileId: "p" })], {
      lines: { a: ["one", "two"] },
      lineCountOf: () => Number.NaN,
    });
    expect(fallback[0].lineCount).toBe(0);
  });

  it("marks direct children as linked and deeper agents as satellites", () => {
    const cards = build([
      terminal({ id: "root", name: "api lead", profileId: "p" }),
      terminal({ id: "child", name: "api tests", profileId: "p", parentId: "root" }),
      terminal({ id: "grand", name: "api build", profileId: "p", parentId: "child" }),
      terminal({ id: "great", profileId: "p", parentId: "grand" }),
    ]);
    expect(cards.map((card) => ({
      id: card.id, satellite: card.satellite, parentId: card.parentId,
      parentName: card.parentName, childCount: card.childCount,
    }))).toEqual([
      { id: "root", satellite: false, parentId: undefined, parentName: undefined, childCount: 0 },
      { id: "child", satellite: false, parentId: "root", parentName: "api lead", childCount: 1 },
      { id: "grand", satellite: true, parentId: "child", parentName: "api tests", childCount: 1 },
      { id: "great", satellite: true, parentId: "grand", parentName: "api build", childCount: 0 },
    ]);
  });

  it("returns satellites to the ring when their parent is minimised or missing", () => {
    const base = [
      terminal({ id: "root", name: "root", profileId: "p" }),
      terminal({ id: "child", name: "child", profileId: "p", parentId: "root" }),
      terminal({ id: "grand", name: "grand", profileId: "p", parentId: "child" }),
      terminal({ id: "great", name: "great", profileId: "p", parentId: "grand" }),
    ];
    const minimizedParent = build(base, { minimizedIds: ["child"] });
    expect(minimizedParent.map((card) => [card.id, card.satellite, card.minimized])).toEqual([
      ["root", false, false],
      ["child", false, true],
      ["grand", false, false],
      ["great", true, false],
    ]);
    expect(minimizedParent[1].childCount).toBe(0);

    const missingParent = build([
      base[0],
      base[2],
      base[3],
    ]);
    expect(missingParent.map((card) => [card.id, card.satellite])).toEqual([
      ["root", false],
      ["grand", false],
      ["great", true],
    ]);
    expect(missingParent[1].parentId).toBe("child");
    expect(missingParent[1].parentName).toBeUndefined();

    const fallbackName = build([
      terminal({ id: "orphan", profileId: "p", parentId: "gone", parentName: "closed parent" }),
    ]);
    expect(fallbackName[0].parentName).toBe("closed parent");
    expect(fallbackName[0].satellite).toBe(false);
  });


  it("returns no cards for no terminals", () => {
    expect(build([])).toEqual([]);
  });

  it("treats a plain shell as running only from a live descendant", () => {
    const root = terminal({ id: "root", openedAt: NOW - 180_000 });
    const child = terminal({ id: "child", parentId: "root", agentStatus: "running" });
    expect(build([root])[0].status).toBe("idle");
    expect(build([root, child])[0].status).toBe("running");
    expect(build([root, child])[0].time).toBe("3m");
    expect(build([terminal({ id: "root", parentId: "root" })])[0].status).toBe("idle");
    expect(build([terminal({ id: "plain", parentId: "root" }), root])[0].status).toBe("idle");
    expect(build([root, terminal({ id: "waits", parentId: "root", agentStatus: "waiting" }), ])[0].status).toBe("running");
    expect(build([root, terminal({ id: "plain", parentId: "root" })])[0].status).toBe("running");
    expect(build([root, terminal({ id: "exited", parentId: "root", exited: true, agentStatus: "running" })])[0].status).toBe("idle");
    expect(build([root, terminal({ id: "reported", parentId: "root", agentStatus: "reported" })])[0].status).toBe("idle");
    expect(build([root, terminal({ id: "waiting", parentId: "root", agentStatus: "waiting" })])[0].status).toBe("running");
  });

  it("counts a running grandchild even when its parent is reported and counts minimised children", () => {
    const root = terminal({ id: "root", openedAt: NOW - 60_000 });
    const child = terminal({ id: "child", parentId: "root", agentStatus: "reported" });
    const grandchild = terminal({ id: "grand", parentId: "child", agentStatus: "running" });
    expect(build([root, child, grandchild])[0].status).toBe("running");
    expect(build([root, child, grandchild], { minimizedIds: ["child", "grand"] })[0].status).toBe("running");
    expect(build([root, terminal({ id: "minimised", parentId: "root", agentStatus: "running" })], { minimizedIds: ["minimised"] })[0].status).toBe("running");
    expect(build([root, terminal({ id: "exited", parentId: "root", exited: true }), terminal({ id: "grand", parentId: "exited", agentStatus: "running" })])[0].status).toBe("running");
  });

  it("does not hang on a parent cycle", () => {
    const cards = build([
      terminal({ id: "a", parentId: "b" }),
      terminal({ id: "b", parentId: "a" }),
    ]);
    expect(cards.map((card) => [card.id, card.status])).toEqual([["a", "running"], ["b", "running"]]);
  });

  it("uses output activity for plain shells and keeps profile agents unchanged", () => {
    const shell = terminal({ id: "shell", openedAt: NOW - 120_000 });
    expect(build([shell])[0]).toMatchObject({ status: "idle", time: "Idle" });
    expect(build([shell], { lines: { shell: ["user@host:~$ "] } })[0]).toMatchObject({ status: "idle", time: "Idle" });
    expect(build([shell], { isActive: () => true })[0]).toMatchObject({ status: "running", time: "2m" });
    expect(build([terminal({ id: "shell" })], { isActive: () => true })[0].time).toBe("");
    expect(build([terminal({ id: "agent", profileId: "p", agentStatus: "running" })], { isActive: () => false })[0].status).toBe("running");
    expect(build([terminal({ id: "wait", profileId: "p", agentStatus: "waiting" })], { isActive: () => true })[0].status).toBe("waiting");
    expect(build([terminal({ id: "done", profileId: "p", agentStatus: "reported" })], { isActive: () => true })[0].status).toBe("done");
  });

  it("lets attention win over activity and keeps running shells out of minimise idle", () => {
    const cards = build([
      terminal({ id: "busy", openedAt: NOW - 60_000 }),
      terminal({ id: "asked", openedAt: NOW - 60_000 }),
      terminal({ id: "idle", openedAt: NOW - 60_000 }),
    ], { attentionIds: ["asked"], isActive: (id) => id === "busy" || id === "asked" });
    expect(cards.map((card) => [card.id, card.status])).toEqual([["busy", "running"], ["asked", "waiting"], ["idle", "idle"]]);
    expect(minimizeIdle(cards)).toEqual(["idle"]);
  });

  it("assigns groupId only when at least two groups contain a terminal and groups ungrouped terminals", () => {
    const t1 = terminal({ id: "t1" });
    const t2 = terminal({ id: "t2" });
    const t3 = terminal({ id: "t3" });

    // One group with terminals (even if an empty second group exists) -> no groupId.
    const oneActive = build([t1, t2], {
      groups: [
        { id: "g1", name: "Terminal 1", terminalIds: ["t1", "t2"] },
        { id: "g2", name: "Empty", terminalIds: [] },
      ],
    });
    expect(oneActive.map((card) => card.groupId)).toEqual([undefined, undefined]);

    // Two groups with terminals -> groupId set on every card.
    const twoActive = build([t1, t2, t3], {
      groups: [
        { id: "g1", name: "Terminal 1", terminalIds: ["t1", "t2"] },
        { id: "g2", name: "Terminal 2", terminalIds: ["t3"] },
      ],
    });
    expect(twoActive.map((card) => card.groupId)).toEqual(["g1", "g1", "g2"]);

    // One group plus an ungrouped terminal -> ungrouped forms its own group.
    const withUngrouped = build([t1, t2], {
      groups: [{ id: "g1", name: "Terminal 1", terminalIds: ["t1"] }],
    });
    expect(withUngrouped.map((card) => card.groupId)).toEqual(["g1", "__ungrouped__"]);

    // Collision with an existing group id "__ungrouped__" is avoided.
    const collided = build([t1, t2], {
      groups: [{ id: "__ungrouped__", name: "Custom", terminalIds: ["t1"] }],
    });
    expect(collided.map((card) => card.groupId)).toEqual(["__ungrouped__", "__ungrouped__-1"]);
  });

  it("re-exports the idle toggle for callers of the card module", () => {
    expect(minimizeIdle([
      {
        id: "a", name: "a", role: "", status: "idle", time: "Idle", task: "", lineCount: 0,
        choices: [], satellite: false, childCount: 0, minimized: false,
      },
      {
        id: "b", name: "b", role: "", status: "running", time: "", task: "", lineCount: 0,
        choices: [], satellite: false, childCount: 0, minimized: false,
      },
    ])).toEqual(["a"]);
  });
});
