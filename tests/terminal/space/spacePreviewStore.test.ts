import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearTerminalPreview, getTerminalPreviewLines, publishTerminalLines, resetTerminalPreviews, subscribeTerminalPreview,
  terminalTailLines, type PreviewBuffer,
} from "../../../src/features/terminal/space/spacePreviewStore";

function buffer(lines: string[]): PreviewBuffer {
  return {
    length: lines.length,
    getLine: (index: number) => index >= 0 && index < lines.length ? { translateToString: () => lines[index] } : undefined,
  };
}

afterEach(resetTerminalPreviews);

describe("terminal preview store", () => {
  it("reads the last eight non-empty lines in display order", () => {
    const lines = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "", "  "];
    expect(terminalTailLines(buffer(lines))).toEqual(["three", "four", "five", "six", "seven", "eight", "nine", "ten"]);
    expect(terminalTailLines(null)).toEqual([]);
    expect(terminalTailLines(buffer(["only"]))).toEqual(["only"]);
  });

  it("publishes only changed lines and notifies subscribers", () => {
    const listener = vi.fn();
    const stop = subscribeTerminalPreview(listener);
    expect(publishTerminalLines("a", ["one", "two"], 10)).toBe(true);
    expect(publishTerminalLines("a", ["one", "two"], 20)).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getTerminalPreviewLines("a")).toEqual(["one", "two"]);
    expect(publishTerminalLines("b", ["other"], 30)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    clearTerminalPreview("a");
    expect(getTerminalPreviewLines("a")).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(3);
    clearTerminalPreview("missing");
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    publishTerminalLines("c", ["x"], 40);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
