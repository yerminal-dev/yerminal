import type { SpaceTileKind } from "./spaceModel";

export type SpaceCardState = "running" | "waiting" | "reported" | "exited" | "shell" | "parent";

export type CardStateTerminal = {
  parentId?: string;
  exited?: boolean;
  agentStatus?: "running" | "waiting" | "reported" | "exited";
};

export const CARD_ELLIPSIS = "\u2026";

export function spaceCardState(terminal: CardStateTerminal, kind: SpaceTileKind): SpaceCardState {
  if (terminal.exited || terminal.agentStatus === "exited") return "exited";
  if (terminal.agentStatus === "waiting") return "waiting";
  if (kind === "lead") return "parent";
  if (kind === "shell") return "shell";
  if (terminal.agentStatus === "reported") return "reported";
  return "running";
}

export function cardAriaLabel(name: string, state: SpaceCardState): string {
  return `${name}, ${state}`;
}

/** Removes the leading status/result glyph from a preview line. */
export function cleanCardOutputPreview(line: string): string {
  return String(line ?? "").trimStart().replace(/^[\u25cf\u2713\u203a?]\s*/, "").trim();
}

/** Last non-empty preview line, cleaned like the mock card output. */
export function cardOutputPreview(lines: readonly string[]): string {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const cleaned = cleanCardOutputPreview(lines[index]);
    if (cleaned) return cleaned;
  }
  return "";
}

/** Shortens text to fit maxWidth, adding an ellipsis only when it was cut. */
export function fitCardText(text: string, maxWidth: number, measure: (text: string) => number): string {
  const source = String(text ?? "");
  if (!source || maxWidth <= 4) return "";
  if (measure(source) <= maxWidth + 0.4) return source;
  const ellipsisWidth = measure(CARD_ELLIPSIS);
  if (ellipsisWidth >= maxWidth) return "";
  let low = 0;
  let high = source.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(source.slice(0, mid)) + ellipsisWidth <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? source.slice(0, low).trimEnd() + CARD_ELLIPSIS : "";
}

const GROUP_SEPARATORS = /[\s\-_/:.|\u00b7\u2014]/;

/** Drops a leading group-name prefix ("api tests" with group "api" -> "tests"). */
export function stripGroupPrefix(name: string, groupName?: string): string {
  const full = String(name ?? "").trim();
  const group = String(groupName ?? "").trim();
  if (!full || !group || full.length <= group.length) return full;
  if (full.slice(0, group.length).toLocaleLowerCase() !== group.toLocaleLowerCase()) return full;
  const rest = full.slice(group.length).replace(/^[\s\-_/:.|\u00b7\u2014]+/, "").trim();
  if (!rest || !GROUP_SEPARATORS.test(full[group.length] ?? "")) return full;
  return rest;
}
