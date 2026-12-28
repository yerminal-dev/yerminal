import { describe, expect, it } from "vitest";
import { parseOrbitChoices } from "../../../src/features/terminal/orbit/orbitChoices";

describe("orbit choices", () => {
  it("parses a decorated prompt at the end of the output", () => {
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
    ])).toEqual([
      { label: "Yes", input: "1" },
      { label: "No", input: "2" },
    ]);
    expect(parseOrbitChoices([
      "Pick a target?",
      "› 1. development",
      "  2. staging",
      "  3. production",
    ])).toEqual([
      { label: "development", input: "1" },
      { label: "staging", input: "2" },
      { label: "production", input: "3" },
    ]);
    expect(parseOrbitChoices([
      "Choose one?",
      "> 1. first option",
      "  2. second option",
      "  3. third option",
      "  4. fourth option",
    ])).toEqual([
      { label: "first option", input: "1" },
      { label: "second option", input: "2" },
      { label: "third option", input: "3" },
      { label: "fourth option", input: "4" },
    ]);
  });

  it("parses prompts wrapped in box borders and strips the frame", () => {
    expect(parseOrbitChoices([
      "╭────────────────────╮",
      "│ Which target?      │",
      "│ ❯ 1. dev           │",
      "│   2. prod          │",
      "╰────────────────────╯",
    ])).toEqual([
      { label: "dev", input: "1" },
      { label: "prod", input: "2" },
    ]);
    expect(parseOrbitChoices([
      "+-------------------+",
      "| 1. alpha          |",
      "| 2. beta           |",
      "+-------------------+",
    ])).toEqual([
      { label: "alpha", input: "1" },
      { label: "beta", input: "2" },
    ]);
    expect(parseOrbitChoices([
      "Which target?",
      "1) dev",
      "2) prod",
    ])).toEqual([
      { label: "dev", input: "1" },
      { label: "prod", input: "2" },
    ]);
  });

  it("ignores numbered lists in ordinary output", () => {
    expect(parseOrbitChoices([
      "Steps:",
      "1. install dependencies",
      "2. run the tests",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "1. choose a name",
      "2. create the workspace",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "✓ build passed",
      "1. copy the assets",
      "2. publish the release",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Files changed:",
      "• 1. src/a.ts",
      "• 2. src/b.ts",
    ])).toEqual([]);
  });

  it("ignores lists that are not at the end", () => {
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "✓ finished",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "❯ 1. Yes",
      "  2. No",
      "",
      "still running",
    ])).toEqual([]);
  });

  it("rejects gaps, duplicates, wrong start and more than four options", () => {
    expect(parseOrbitChoices(["❯ 1. one", "  3. three"])).toEqual([]);
    expect(parseOrbitChoices(["❯ 2. two", "  3. three"])).toEqual([]);
    expect(parseOrbitChoices(["❯ 1. one", "  1. again"])).toEqual([]);
    expect(parseOrbitChoices(["❯ 1. a", "  2. b", "  3. c", "  4. d", "  5. e"])).toEqual([]);
    expect(parseOrbitChoices(["❯ 1. only"])).toEqual([]);
    expect(parseOrbitChoices([])).toEqual([]);
  });

  it("rejects partial or malformed option lines", () => {
    expect(parseOrbitChoices([
      "❯ 1. yes",
      "  2. no",
      "  extra text",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "❯ 1.",
      "  2. no",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "1.5 is a version",
      "2.0 is another",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "prefix 1. yes",
      "prefix 2. no",
    ])).toEqual([]);
  });
});
