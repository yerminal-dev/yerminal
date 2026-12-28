import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearTerminalPreview, getTerminalPreviewLines, previewPublishInterval, publishTerminalLines, resetTerminalPreviews,
  subscribeTerminalPreview, terminalTailLines, type PreviewBuffer,
} from "../../../src/features/terminal/space/spacePreviewStore";

function buffer(lines: string[]): PreviewBuffer {
  return {
    length: lines.length,
    getLine: (index: number) => index >= 0 && index < lines.length ? { translateToString: () => lines[index] } : undefined,
  };
}

afterEach(resetTerminalPreviews);

describe("terminal preview store", () => {
  it("reads up to thirty-two non-empty lines in display order and throttles offscreen previews slower", () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line-${index + 1}`);
    lines.push("", "  ");
    expect(terminalTailLines(buffer(lines))).toEqual(Array.from({ length: 32 }, (_, index) => `line-${index + 9}`));
    expect(terminalTailLines(null)).toEqual([]);
    expect(terminalTailLines(buffer(["only"]))).toEqual(["only"]);
    expect(terminalTailLines(buffer(["old output", "", "Bash command", "rm -rf build", "", "question?", "", "  "]))).toEqual(["old output", "", "Bash command", "rm -rf build", "", "question?"]);
    expect(previewPublishInterval(true)).toBe(250);
    expect(previewPublishInterval(false)).toBe(1000);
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
