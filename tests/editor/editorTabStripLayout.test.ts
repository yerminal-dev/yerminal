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

const TAB = ".app-shell[data-theme] .code-workspace .editor-file-tab";
const LINUX_TAB = `html[data-platform="linux"] ${TAB}`;
const LINUX_STRIP = `html[data-platform="linux"] .app-shell[data-theme] .code-workspace .editor-file-tabs`;
const LINUX_BAR = `html[data-platform="linux"] .app-shell[data-theme] .code-workspace .editor-file-tabs-scrollbar`;
const LINUX_BAR_NO_OVERFLOW = `${LINUX_BAR}[data-overflow="false"]`;

function px(body: string, property: string): number {
  const match = body.match(new RegExp(`(?:^|;|\\s)${property}:\\s*(\\d+(?:\\.\\d+)?)px`));
  return Number(match?.[1] ?? Number.NaN);
}

describe("editor tab label room (Linux only)", () => {
  it("on Linux keeps tabs wide enough to read about twelve characters and lets the strip scroll instead", () => {
    const body = ruleBody(editorEmberCss(), LINUX_TAB);
    expect(px(body, "min-width")).toBeGreaterThanOrEqual(150);
    expect(body).toMatch(/flex:\s*0\s+0\s+auto/);
  });

  it("keeps Windows and macOS tabs exactly as before: 100px minimum, no fixed flex rule", () => {
    const css = editorEmberCss();
    const body = ruleBody(css, TAB);
    expect(px(body, "min-width")).toBe(100);
    expect(body).not.toMatch(/flex\s*:/);
  });
});

describe("Linux tab strip height and bar row", () => {
  it("keeps the strip and its bar row at most 40px tall", () => {
    const css = editorEmberCss();
    const strip = ruleBody(css, LINUX_STRIP);
    const bar = ruleBody(css, LINUX_BAR);
    const stripHeight = px(strip, "height");
    expect(px(strip, "min-height")).toBeLessThanOrEqual(30);
    expect(strip).toMatch(/padding:\s*0(px)?\s/);
    const barHeight = px(bar, "height") + px(bar, "margin-top") + px(bar, "border-bottom");
    expect(stripHeight).toBeLessThanOrEqual(30);
    expect(stripHeight + barHeight).toBeLessThanOrEqual(40);
  });

  it("draws no track without overflow but keeps the row height", () => {
    const css = editorEmberCss();
    const noOverflow = ruleBody(css, LINUX_BAR_NO_OVERFLOW);
    expect(noOverflow).toMatch(/background:\s*transparent/);
    expect(noOverflow).toMatch(/border-bottom-color:\s*transparent/);
    expect(px(ruleBody(css, LINUX_BAR), "height")).toBe(6);
  });
});
