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

export type CardHeaderTextInput = {
  name: string;
  tool?: string;
  groupName?: string;
  availableWidth: number;
  measureName: (text: string) => number;
  measureTool?: (text: string) => number;
  allowTool?: boolean;
  toolGap?: number;
  toolPillPadX?: number;
};

export type CardHeaderTextLayout = {
  fullName: string;
  name: string;
  tool: string;
  showTool: boolean;
  droppedGroupPrefix: boolean;
  ellipsized: boolean;
  nameWidth: number;
  pillWidth: number;
  totalWidth: number;
};

/**
 * Fits the card title in the approved order: hide the tool pill first, then drop a
 * leading group-name prefix, then truncate the name with an ellipsis.
 */
export function layoutCardHeaderText(input: CardHeaderTextInput): CardHeaderTextLayout {
  const fullName = String(input.name ?? "").trim();
  const toolText = String(input.tool ?? "").trim();
  const available = Math.max(0, Number.isFinite(input.availableWidth) ? input.availableWidth : 0);
  const gap = input.toolGap ?? 8;
  const pillPad = input.toolPillPadX ?? 4.5;
  const measureName = input.measureName;
  const measureTool = input.measureTool ?? measureName;
  const toolWidth = toolText ? measureTool(toolText) + pillPad * 2 : 0;
  const canShowTool = input.allowTool !== false && Boolean(toolText);
  const fullWidth = measureName(fullName);

  if (canShowTool && fullWidth + gap + toolWidth <= available + 0.5) {
    const totalWidth = fullWidth + gap + toolWidth;
    return {
      fullName,
      name: fullName,
      tool: toolText,
      showTool: true,
      droppedGroupPrefix: false,
      ellipsized: false,
      nameWidth: fullWidth,
      pillWidth: toolWidth,
      totalWidth,
    };
  }

  const hiddenTool = (name: string, droppedGroupPrefix: boolean, ellipsized: boolean): CardHeaderTextLayout => {
    const nameWidth = measureName(name);
    return {
      fullName,
      name,
      tool: "",
      showTool: false,
      droppedGroupPrefix,
      ellipsized,
      nameWidth,
      pillWidth: 0,
      totalWidth: nameWidth,
    };
  };

  if (fullWidth <= available + 0.5) return hiddenTool(fullName, false, false);

  const stripped = input.groupName ? stripGroupPrefix(fullName, input.groupName) : fullName;
  const droppedGroupPrefix = stripped !== fullName;
  const candidate = droppedGroupPrefix ? stripped : fullName;
  if (measureName(candidate) <= available + 0.5) return hiddenTool(candidate, droppedGroupPrefix, false);

  const fitted = fitCardText(candidate, available, measureName);
  return hiddenTool(fitted, droppedGroupPrefix, fitted !== candidate);
}
