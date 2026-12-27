import { describe, expect, it } from "vitest";
import {
  CARD_ELLIPSIS, cardAriaLabel, cardOutputPreview, cleanCardOutputPreview, fitCardText, spaceCardState,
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
