import { describe, expect, it } from "vitest";
import { focusViewForNewTerminal } from "../../src/features/terminal/terminalWorkspaceActions";

describe("focusViewForNewTerminal", () => {
  it("moves Focus mode to a terminal the user opens", () => {
    expect(focusViewForNewTerminal({ "w/g": "old" }, "w/g", "new", false)).toEqual({ "w/g": "new" });
  });

  it("leaves Focus mode on the current terminal when the new one opens in the background", () => {
    const views = { "w/g": "old" };
    expect(focusViewForNewTerminal(views, "w/g", "agent", true)).toBe(views);
  });

  it("does not turn Focus mode on when the group shows every terminal", () => {
    const views = { "w/g": null };
    expect(focusViewForNewTerminal(views, "w/g", "new", false)).toBe(views);
    expect(focusViewForNewTerminal({}, "w/g", "new", false)).toEqual({});
  });

  it("changes only the group that opened the terminal", () => {
    expect(focusViewForNewTerminal({ "w/g1": "a", "w/g2": "b" }, "w/g2", "c", false)).toEqual({ "w/g1": "a", "w/g2": "c" });
  });
});
