import { afterEach, describe, expect, it, vi } from "vitest";
import { navigateSpaceToGroup, navigateSpaceToTerminal, setSpaceNavigation, spaceNavigationFor } from "../../../src/features/terminal/space/spaceNavigation";

afterEach(() => setSpaceNavigation(null));

describe("space navigation bridge", () => {
  it("targets the registered workspace only", () => {
    const flyToTerminal = vi.fn();
    const fitGroup = vi.fn();
    setSpaceNavigation({ workspaceId: "w1", flyToTerminal, fitGroup });
    expect(spaceNavigationFor("w2")).toBeNull();
    expect(navigateSpaceToTerminal("w2", "a")).toBe(false);
    expect(navigateSpaceToGroup("w2", "g")).toBe(false);
    expect(navigateSpaceToTerminal("w1", "a")).toBe(true);
    expect(navigateSpaceToGroup("w1", "g")).toBe(true);
    expect(flyToTerminal).toHaveBeenCalledWith("a");
    expect(fitGroup).toHaveBeenCalledWith("g");
  });

  it("unregisters cleanly", () => {
    setSpaceNavigation({ workspaceId: "w1", flyToTerminal: vi.fn(), fitGroup: vi.fn() });
    setSpaceNavigation(null);
    expect(spaceNavigationFor("w1")).toBeNull();
  });
});
