import { describe, expect, it } from "vitest";
import { parseOrbitChoices, parseOrbitPrompt, sameOrbitPrompt } from "../../../src/features/terminal/orbit/orbitChoices";

describe("orbit prompt parser", () => {
  it("parses a prompt with exactly one selection marker", () => {
    expect(parseOrbitPrompt([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
    ])).toEqual({
      context: "",
      question: "Do you want to proceed?",
      choices: [
        { label: "Yes", input: "1" },
        { label: "No", input: "2" },
      ],
    });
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
      "Esc to cancel",
    ])).toEqual([
      { label: "first option", input: "1" },
      { label: "second option", input: "2" },
      { label: "third option", input: "3" },
      { label: "fourth option", input: "4" },
    ]);
  });

  it("parses boxed prompts and strips the frame", () => {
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
      "| Which target?     |",
      "| > 1. alpha        |",
      "|   2. beta         |",
      "+-------------------+",
    ])).toEqual([
      { label: "alpha", input: "1" },
      { label: "beta", input: "2" },
    ]);
  });

  it("requires a question or prompt line directly above the block", () => {
    expect(parseOrbitChoices(["❯ 1. one", "  2. two"])).toEqual([]);
    expect(parseOrbitChoices([
      "Which target?",
      "",
      "❯ 1. dev",
      "  2. prod",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "+----------------+",
      "| ❯ 1. alpha     |",
      "|   2. beta      |",
      "+----------------+",
    ])).toEqual([]);
  });

  it("requires exactly one marker on the option lines", () => {
    expect(parseOrbitChoices([
      "Which target?",
      "1. dev",
      "2. prod",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Which target?",
      "> 1. first note",
      "> 2. second note",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Which target?",
      "→ 1. run build",
      "→ 2. deploy",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Which target?",
      "❯ 1. Yes",
      "› 2. No",
    ])).toEqual([]);
  });

  it("allows hints, blanks and borders after the block", () => {
    const base = ["Do you want to proceed?", "❯ 1. Yes", "  2. No"];
    for (const tail of [
      ["Esc to cancel · Tab to amend"],
      ["Press enter to confirm or esc to cancel"],
      ["ctrl+o to expand · arrows to navigate"],
      ["↑/↓ to navigate"],
      ["  ", "Esc to cancel"],
      ["╰──────────╯"],
    ]) {
      expect(parseOrbitChoices([...base, ...tail])).toEqual([
        { label: "Yes", input: "1" },
        { label: "No", input: "2" },
      ]);
    }
    expect(parseOrbitChoices([
      "╭──────────────╮",
      "│ Proceed?     │",
      "│ ❯ 1. Yes     │",
      "│   2. No      │",
      "│ Esc to cancel│",
      "╰──────────────╯",
    ])).toEqual([
      { label: "Yes", input: "1" },
      { label: "No", input: "2" },
    ]);
  });

  it("rejects any other line after the block", () => {
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "Done",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "✓ finished",
    ])).toEqual([]);
  });

  it("joins wrapped option lines", () => {
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No, tell Claude what to do",
      "     differently",
    ])).toEqual([
      { label: "Yes", input: "1" },
      { label: "No, tell Claude what to do differently", input: "2" },
    ]);
  });

  it("ignores ordinary numbered lists, even under a question", () => {
    expect(parseOrbitChoices([
      "What did I change?",
      "1. Fixed the parser",
      "2. Added tests",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Steps:",
      "1. install dependencies",
      "2. run the tests",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Files changed:",
      "• 1. src/a.ts",
      "• 2. src/b.ts",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "still running",
    ])).toEqual([]);
  });

  it("rejects gaps, wrong numbering, malformed lines and fewer than two or more than four options", () => {
    expect(parseOrbitChoices(["Question?", "❯ 1. one", "  3. three"])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "❯ 2. two", "  3. three"])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "❯ 1. one", "  1. again"])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "❯ 1. a", "  2. b", "  3. c", "  4. d", "  5. e"])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "❯ 1. only"])).toEqual([]);
    expect(parseOrbitChoices([])).toEqual([]);
    expect(parseOrbitChoices([
      "Question?",
      "❯ 1. yes",
      "  2. no",
      "  extra text",
    ])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "❯ 1.", "  2. no"])).toEqual([]);
    expect(parseOrbitChoices(["1.5 is a version", "2.0 is another"])).toEqual([]);
    expect(parseOrbitChoices(["Question?", "prefix ❯ 1. yes", "prefix 2. no"])).toEqual([]);
  });

  it("extracts only the prompt block context and falls back to the last line without a safe boundary", () => {
    const real = parseOrbitPrompt([
      "I will check the files first.", "Read 3 files", "The build folder is stale.", "",
      "Bash command", "", "  rm -rf build", "  Remove the build folder", "",
      "Do you want to proceed?", "❯ 1. Yes", "  2. No",
    ]);
    expect(real?.context).toBe("Bash command\nrm -rf build\nRemove the build folder");
    expect(parseOrbitPrompt([
      "old output", "", "──────────", "rm -rf build", "Remove build folder", "Do you want to proceed?", "❯ 1. Yes", "  2. No",
    ])?.context).toBe("rm -rf build\nRemove build folder");
    expect(parseOrbitPrompt([
      "I will check.", "", "yusuf@host:~/proj$ ls", "rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No",
    ])?.context).toBe("rm -rf build");
    expect(parseOrbitPrompt([
      "old output", "╭────────────╮", "│ Bash command │", "│ rm -rf build │", "│ Do you want to proceed? │", "│ ❯ 1. Yes │", "│ 2. No │", "╰────────────╯",
    ])?.context).toBe("Bash command\nrm -rf build");
    expect(parseOrbitPrompt([
      "old line", "rm -rf build", "Do you want to proceed?", "❯ 1. Yes", "  2. No",
    ])?.context).toBe("rm -rf build");
    expect(parseOrbitPrompt(["old output", "", "Do you want to proceed?", "❯ 1. Yes", "  2. No"])?.context).toBe("");
    expect(parseOrbitPrompt([
      "line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7", "line 8", "line 9",
      "Do you want to proceed?", "❯ 1. Yes", "  2. No",
    ])?.context).toBe("line 9");
  });

  it("recognises Tab/Arrow navigation hints", () => {
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ])).toEqual([{ label: "Yes", input: "1" }, { label: "No", input: "2" }]);
  });

  it("rejects ambiguous quote markers and short indent continuations", () => {
    expect(parseOrbitChoices([
      "Reply to this:",
      "> 1. use redis",
      "2. keep it simple",
    ])).toEqual([]);
    expect(parseOrbitChoices([
      "Do you want to proceed?",
      "❯ 1. a",
      "2. b",
      "   ok running now",
    ])).toEqual([]);
  });

  it("compares prompts by context, question and all options", () => {
    const prompt = parseOrbitPrompt(["Proceed?", "❯ 1. Yes", "  2. No"]);
    expect(sameOrbitPrompt(prompt, prompt)).toBe(true);
    expect(sameOrbitPrompt(prompt, parseOrbitPrompt(["Proceed?", "  1. Yes", "❯ 2. No"]))).toBe(true);
    expect(sameOrbitPrompt(prompt, parseOrbitPrompt(["Deploy?", "❯ 1. Yes", "  2. No"]))).toBe(false);
    expect(sameOrbitPrompt(prompt, parseOrbitPrompt(["Proceed?", "❯ 1. Yes", "  2. Not now"]))).toBe(false);
    const withContext = parseOrbitPrompt(["Bash command", "Proceed?", "❯ 1. Yes", "  2. No"]);
    expect(sameOrbitPrompt(prompt, withContext)).toBe(false);
    expect(sameOrbitPrompt(withContext, withContext)).toBe(true);
    const first = parseOrbitPrompt(["old output", "", "one", "two", "three", "four", "Proceed?", "❯ 1. Yes", "  2. No"]);
    const second = parseOrbitPrompt(["old output", "", "changed one", "two", "three", "four", "Proceed?", "❯ 1. Yes", "  2. No"]);
    expect(first?.context).toBe("one\ntwo\nthree\nfour");
    expect(sameOrbitPrompt(first, second)).toBe(false);
    expect(sameOrbitPrompt(prompt, null)).toBe(false);
    expect(sameOrbitPrompt(null, null)).toBe(true);
  });
});
