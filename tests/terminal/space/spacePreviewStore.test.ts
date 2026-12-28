import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearTerminalPreview, getTerminalPreviewLines, isTerminalActive, previewPublishInterval, publishTerminalLines, resetTerminalPreviews,
  subscribeTerminalPreview, terminalActivityExpiresAt, terminalTailLines, type PreviewBuffer,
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


  it("marks a terminal active only after two changes at least two seconds apart in the last ten seconds", () => {
    const t = 100_000;
    expect(isTerminalActive("one", t)).toBe(false);
    expect(terminalActivityExpiresAt("one")).toBeNull();
    publishTerminalLines("one", ["prompt"], t);
    expect(isTerminalActive("one", t)).toBe(false);
    publishTerminalLines("one", ["changed"], t + 1_000);
    expect(isTerminalActive("one", t + 1_000)).toBe(false);
    expect(terminalActivityExpiresAt("one")).toBeNull();
    publishTerminalLines("two", ["first"], t);
    publishTerminalLines("two", ["second"], t + 3_000);
    expect(isTerminalActive("two", t + 3_000)).toBe(true);
    expect(isTerminalActive("two", t + 9_999)).toBe(true);
    expect(isTerminalActive("two", t + 10_000)).toBe(false);
    expect(terminalActivityExpiresAt("two")).toBe(t + 10_000);
    publishTerminalLines("extended", ["a"], t);
    publishTerminalLines("extended", ["b"], t + 2_100);
    publishTerminalLines("extended", ["c"], t + 4_200);
    expect(isTerminalActive("extended", t + 12_000)).toBe(true);
    expect(terminalActivityExpiresAt("extended")).toBe(t + 12_100);
  });

  it("does not count identical lines published again as a change", () => {
    const t = 200_000;
    publishTerminalLines("same", ["one"], t);
    publishTerminalLines("same", ["one"], t + 5_000);
    expect(isTerminalActive("same", t + 5_000)).toBe(false);
    expect(terminalActivityExpiresAt("same")).toBeNull();
    publishTerminalLines("same", ["two"], t + 6_000);
    expect(isTerminalActive("same", t + 6_000)).toBe(true);
    expect(terminalActivityExpiresAt("same")).toBe(t + 10_000);
  });

  it("drops activity history on clear and reset and bounds per-terminal history", () => {
    const t = 300_000;
    publishTerminalLines("cleared", ["a"], t);
    publishTerminalLines("cleared", ["b"], t + 3_000);
    expect(isTerminalActive("cleared", t + 3_000)).toBe(true);
    clearTerminalPreview("cleared");
    expect(isTerminalActive("cleared", t + 3_000)).toBe(false);
    expect(terminalActivityExpiresAt("cleared")).toBeNull();

    publishTerminalLines("reset", ["a"], t);
    publishTerminalLines("reset", ["b"], t + 3_000);
    expect(isTerminalActive("reset", t + 3_000)).toBe(true);
    resetTerminalPreviews();
    expect(isTerminalActive("reset", t + 3_000)).toBe(false);
    expect(terminalActivityExpiresAt("reset")).toBeNull();

    const base = 400_000;
    publishTerminalLines("bounded", ["start"], base);
    for (let i = 1; i <= 40; i += 1) publishTerminalLines("bounded", [`change ${i}`], base + 3_000 + i * 10);
    expect(isTerminalActive("bounded", base + 3_400)).toBe(true);
    expect(terminalActivityExpiresAt("bounded")).toBe(base + 10_000);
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
