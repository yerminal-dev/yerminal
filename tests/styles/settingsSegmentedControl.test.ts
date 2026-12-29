import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The Settings segmented control (theme, interface size) must keep every option on one line inside the control. */
const css = readFileSync(join(process.cwd(), "src/features/settings/settings.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Declarations of every rule whose selector list contains `selector` (whitespace-normalised), joined. */
function ruleBody(selector: string): string {
  const bodies = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((match) => match[1].split(",").map((part) => part.trim().replace(/\s+/g, " ")).includes(selector))
    .map((match) => match[2]);
  if (bodies.length === 0) throw new Error(`rule ${selector} not found`);
  return bodies.join(";");
}

/** Options never shrink: a shrinking column cut "Main agent" to "M…" once the sentence beside it grew. */
describe("settings segmented control: every option shows in full", () => {
  it("lays the options out as max-content columns in a single row, not a fixed three-column grid", () => {
    const body = ruleBody(".settings-seg");
    expect(body).toMatch(/grid-auto-flow:\s*column/);
    expect(body).toMatch(/grid-auto-columns:\s*max-content/);
    expect(body).not.toMatch(/minmax\(\s*0/);
    expect(body).not.toMatch(/repeat\(3/);
  });

  it("does not pin the control to a fixed pixel width that cannot hold four options", () => {
    expect(ruleBody(".settings-seg")).not.toMatch(/(?<![\w-])width:\s*\d+px/);
  });

  it("keeps each option's label whole on one line: no truncation, no shrinking", () => {
    const body = ruleBody(".settings-seg button");
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(body).toMatch(/flex:\s*none/);
    expect(body).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(body).not.toMatch(/overflow:\s*hidden/);
    expect(body).not.toMatch(/min-width:\s*0/);
  });

  it("keeps the row that holds the control at its content width, so the description wraps instead", () => {
    expect(ruleBody(".settings-row-control")).toMatch(/flex:\s*none/);
    expect(css).not.toMatch(/\.settings-row-control:has\(> \.settings-seg\)\s*\{[^}]*flex:\s*0 1 auto/);
    expect(ruleBody(".settings-row-text")).toMatch(/min-width:\s*0/);
  });
});
