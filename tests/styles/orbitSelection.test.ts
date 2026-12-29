import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The Orbit stage and its controls are not text: a drag or double click must not select their labels. */
const css = readFileSync(join(process.cwd(), "src/features/terminal/orbit/orbit-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Declarations of every rule whose selector list contains `selector` (whitespace-normalised), joined. */
function ruleBody(selector: string): string {
  const bodies = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((match) => match[1].split(",").map((part) => part.trim().replace(/\s+/g, " ")).includes(selector))
    .map((match) => match[2]);
  if (bodies.length === 0) throw new Error(`rule ${selector} not found`);
  return bodies.join(";");
}

describe("orbit view: the stage and its controls cannot be selected", () => {
  it("turns off text selection for the whole orbit view, dock, stage and controls", () => {
    const body = ruleBody(".orbit-view");
    expect(body).toMatch(/(?<![\w-])user-select:\s*none/);
    expect(body).toMatch(/-webkit-user-select:\s*none/);
  });

  it("keeps the rename field of a terminal selectable", () => {
    const rule = css.match(/\.orbit-view :where\(input, textarea\)\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeDefined();
    const body = rule ?? "";
    expect(body).toMatch(/(?<![\w-])user-select:\s*text/);
    expect(body).toMatch(/-webkit-user-select:\s*text/);
  });

  it("keeps the cards unselectable as before", () => {
    expect(ruleBody(".orbit-card")).toMatch(/user-select:\s*none/);
  });
});
