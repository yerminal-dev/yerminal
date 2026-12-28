import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { THEMES, contrast, themeTokens } from "./contrastTokens";

const root = join(__dirname, "..", "..");
const orbitDir = join(root, "src", "features", "terminal", "orbit");
const read = (path: string) => readFileSync(path, "utf8");
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

function parseDefinedTokens(css: string): Set<string> {
  return new Set([...stripComments(css).matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
}

function parseVarCalls(css: string): { name: string; fallback: string | null }[] {
  const calls: { name: string; fallback: string | null }[] = [];
  let index = css.indexOf("var(");
  while (index !== -1) {
    let depth = 0;
    let end = index + 3;
    for (; end < css.length; end += 1) {
      if (css[end] === "(") depth += 1;
      else if (css[end] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const inner = css.slice(index + 4, end);
    const comma = inner.indexOf(",");
    calls.push({
      name: (comma === -1 ? inner : inner.slice(0, comma)).trim(),
      fallback: comma === -1 ? null : inner.slice(comma + 1).trim(),
    });
    index = css.indexOf("var(", index + 4);
  }
  return calls;
}

function mixHex(a: string, pct: number, b: string): string {
  const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const A = parse(a);
  const B = parse(b);
  const p = pct / 100;
  return "#" + [0, 1, 2].map((i) => Math.round(A[i] * p + B[i] * (1 - p)).toString(16).padStart(2, "0")).join("");
}

const orbitCss = stripComments(read(join(orbitDir, "orbit-view.css")));
const orbitTsxFiles = readdirSync(orbitDir).filter((name) => name.endsWith(".tsx")).sort();
const themesCss = read(join(root, "src", "styles", "themes.css"));
const typographyCss = read(join(root, "src", "styles", "typography.css"));
const emberShellCss = read(join(root, "src", "styles", "ember-shell.css"));

const tokensByTheme = themeTokens();
const themeBaseKeys = new Set(Object.keys(tokensByTheme.obsidian));
const globalKeys = new Set([
  ...parseDefinedTokens(typographyCss),
  ...parseDefinedTokens(emberShellCss),
]);
const orbitDefinedKeys = parseDefinedTokens(orbitCss);
const runtimeOrbitKeys = new Set(["--orbit-hit", "--orbit-scale"]);

describe("orbit view theme tokens", () => {
  it("contains no hex or rgb()/hsl() colour literals in orbit-view.css or orbit/*.tsx", () => {
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g;
    expect(orbitCss.match(colorLiteral) ?? []).toEqual([]);
    for (const file of orbitTsxFiles) {
      const source = read(join(orbitDir, file));
      expect(source.match(colorLiteral) ?? [], file).toEqual([]);
    }
  });

  it("references only existing theme, global, or orbit tokens in orbit-view.css", () => {
    const missing = parseVarCalls(orbitCss)
      .filter((call) => call.fallback === null)
      .map((call) => call.name)
      .filter((name) => {
        if (name.startsWith("--orbit-")) return !orbitDefinedKeys.has(name) && !runtimeOrbitKeys.has(name);
        if (name.startsWith("--theme-")) return !THEMES.every((theme) => Boolean(tokensByTheme[theme][name]));
        return !themeBaseKeys.has(name) && !globalKeys.has(name);
      });
    expect([...new Set(missing)]).toEqual([]);
  });

  it("keeps every --theme-* token used in orbit-view.css defined in themes.css", () => {
    const used = [...new Set([...orbitCss.matchAll(/var\((--theme-[\w-]+)/g)].map((match) => match[1]))];
    expect(used.length).toBeGreaterThan(0);
    const allThemeDefs = parseDefinedTokens(themesCss);
    const missing = used.filter((token) => !allThemeDefs.has(token));
    expect(missing).toEqual([]);
  });

  it("meets text (4.5:1) and border/dot (3:1) contrast in every theme", () => {
    for (const theme of THEMES) {
      const tok = tokensByTheme[theme];
      const bg = tok["--theme-background"];
      const surface = tok["--theme-surface"];
      const raised = tok["--theme-raised"];
      const terminal = tok["--theme-terminal"];
      const text = tok["--theme-text"];
      const border = tok["--theme-border"];
      const muted = tok["--text-muted"];
      const amber = tok["--text-amber"];
      const fillAmber = tok["--fill-amber"];
      const green = tok["--text-green"];
      const violet = tok["--text-violet"];
      const accent = tok["--theme-accent"];
      const onAccent = tok["--theme-on-accent"];
      const rowText = mixHex(text, 88, tok["--theme-muted"]);
      const outlineVariant = mixHex(text, 36, border);
      const warnBg = mixHex(fillAmber, 30, surface);
      const warnText = mixHex(amber, 40, text);
      const high = mixHex(text, 9, raised);

      const textPairs: [string, string, string][] = [
        ["text on background", text, bg],
        ["text on surface", text, surface],
        ["text on raised", text, raised],
        ["text on terminal", text, terminal],
        ["text on high", text, high],
        ["row-text on surface", rowText, surface],
        ["row-text on raised", rowText, raised],
        ["muted on background", muted, bg],
        ["muted on surface", muted, surface],
        ["muted on raised", muted, raised],
        ["accent on surface", accent, surface],
        ["accent on raised", accent, raised],
        ["on-accent on accent", onAccent, accent],
        ["on-warning on warning", bg, amber],
        ["on-warning-container on warning-container", warnText, warnBg],
        ["running on raised", violet, raised],
        ["done on raised", green, raised],
      ];
      for (const [label, fg, backdrop] of textPairs) {
        expect(contrast(fg, backdrop), `${theme}: ${label}`).toBeGreaterThanOrEqual(4.5);
      }

      const uiPairs: [string, string, string][] = [
        ["card border on background", outlineVariant, bg],
        ["card border on surface", outlineVariant, surface],
        ["chip border on raised", outlineVariant, raised],
        ["waiting border on background", amber, bg],
        ["waiting dot on warning header", amber, warnBg],
        ["running dot on raised", violet, raised],
        ["done dot on raised", green, raised],
        ["idle dot on raised", muted, raised],
        ["idle dot on surface", muted, surface],
      ];
      for (const [label, fg, backdrop] of uiPairs) {
        expect(contrast(fg, backdrop), `${theme}: ${label}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
