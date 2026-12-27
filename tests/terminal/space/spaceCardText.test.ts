import { describe, expect, it } from "vitest";
import {
  CARD_ELLIPSIS, cardAriaLabel, cardOutputPreview, cleanCardOutputPreview, fitCardText, layoutCardHeaderText, spaceCardState,
  stripGroupPrefix,
} from "../../../src/features/terminal/space/spaceCardText";

const byLength = (charWidth: number) => (text: string) => text.length * charWidth;

describe("space card text", () => {
  it("strips a leading group prefix only on a word boundary", () => {
    expect(stripGroupPrefix("api tests", "api")).toBe("tests");
    expect(stripGroupPrefix("API-tests", "api")).toBe("tests");
    expect(stripGroupPrefix("api / tests", "api")).toBe("tests");
    expect(stripGroupPrefix("apis", "api")).toBe("apis");
    expect(stripGroupPrefix("api", "api")).toBe("api");
    expect(stripGroupPrefix("web tests", "api")).toBe("web tests");
    expect(stripGroupPrefix("api tests", undefined)).toBe("api tests");
  });

  it("fits text with an ellipsis only when it does not fit", () => {
    const measure = byLength(7);
    expect(fitCardText("tests", 35, measure)).toBe("tests");
    expect(fitCardText("tests", 35.4, measure)).toBe("tests");
    expect(fitCardText("tests", 25, measure)).toBe("te" + CARD_ELLIPSIS);
    expect(fitCardText("tests", 4, measure)).toBe("");
    expect(fitCardText("tests", 7, measure)).toBe("");
    expect(fitCardText("", 50, measure)).toBe("");
  });

  it("hides the tool pill first, then drops the group prefix, then ellipsizes", () => {
    const measureName = byLength(7);
    const measureTool = byLength(6);
    const input = { name: "api tests", tool: "claude", groupName: "api", measureName, measureTool };
    const wide = layoutCardHeaderText({ ...input, availableWidth: 120 });
    expect(wide.showTool).toBe(true);
    expect(wide.name).toBe("api tests");
    expect(wide.droppedGroupPrefix).toBe(false);
    expect(wide.ellipsized).toBe(false);
    expect(wide.pillWidth).toBe(45);
    expect(wide.totalWidth).toBe(116);

    const toolHidden = layoutCardHeaderText({ ...input, availableWidth: 70 });
    expect(toolHidden.showTool).toBe(false);
    expect(toolHidden.name).toBe("api tests");
    expect(toolHidden.droppedGroupPrefix).toBe(false);
    expect(toolHidden.ellipsized).toBe(false);
    expect(toolHidden.tool).toBe("");

    const prefixDropped = layoutCardHeaderText({ ...input, availableWidth: 60 });
    expect(prefixDropped.showTool).toBe(false);
    expect(prefixDropped.name).toBe("tests");
    expect(prefixDropped.droppedGroupPrefix).toBe(true);
    expect(prefixDropped.ellipsized).toBe(false);

    const ellipsized = layoutCardHeaderText({ ...input, availableWidth: 25 });
    expect(ellipsized.showTool).toBe(false);
    expect(ellipsized.droppedGroupPrefix).toBe(true);
    expect(ellipsized.ellipsized).toBe(true);
    expect(ellipsized.name).toBe("te" + CARD_ELLIPSIS);

    const noPrefix = layoutCardHeaderText({ ...input, groupName: "web", availableWidth: 60 });
    expect(noPrefix.droppedGroupPrefix).toBe(false);
    expect(noPrefix.ellipsized).toBe(true);
    expect(noPrefix.name.endsWith(CARD_ELLIPSIS)).toBe(true);

    const noTool = layoutCardHeaderText({ ...input, availableWidth: 500, allowTool: false });
    expect(noTool.showTool).toBe(false);
    expect(noTool.name).toBe("api tests");
  });

  it("cleans output previews and uses the last non-empty line", () => {
    expect(cleanCardOutputPreview("  \u25cf done: 3 tests passed  ")).toBe("done: 3 tests passed");
    expect(cleanCardOutputPreview("\u2713 reported")).toBe("reported");
    expect(cardOutputPreview(["first", "\u203a running build", "   "])).toBe("running build");
    expect(cardOutputPreview([])).toBe("");
  });

  it("derives card state, aria label and tool-independent names", () => {
    expect(spaceCardState({ exited: true }, "agent")).toBe("exited");
    expect(spaceCardState({ agentStatus: "waiting" }, "agent")).toBe("waiting");
    expect(spaceCardState({ agentStatus: "reported" }, "grand")).toBe("reported");
    expect(spaceCardState({ agentStatus: "running" }, "agent")).toBe("running");
    expect(spaceCardState({}, "lead")).toBe("parent");
    expect(spaceCardState({}, "shell")).toBe("shell");
    expect(cardAriaLabel("api tests", "waiting")).toBe("api tests, waiting");
  });
});
