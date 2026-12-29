import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function editorEmberCss(): string {
  return readFileSync(join(process.cwd(), "src", "features", "editor", "editor-ember.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

function ruleBody(css: string, selector: string): string {
  const bodies = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((match) => match[1].split(",").map((part) => part.trim().replace(/\s+/g, " ")).includes(selector))
    .map((match) => match[2]);
  if (bodies.length === 0) throw new Error(`rule ${selector} not found`);
  return bodies.join(";");
}

describe("editor tab label room", () => {
  it("keeps tabs wide enough to read about twelve characters and lets the strip scroll instead", () => {
    const css = editorEmberCss();
    const body = ruleBody(css, ".app-shell[data-theme] .code-workspace .editor-file-tab");
    const minWidth = Number(body.match(/min-width:\s*(\d+(?:\.\d+)?)px/)?.[1] ?? 0);
    expect(minWidth).toBeGreaterThanOrEqual(150);
    expect(body).toMatch(/flex:\s*0\s+0\s+auto/);
  });
});
