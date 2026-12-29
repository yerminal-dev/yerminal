import { isAtFullZoom } from "./spaceCamera";
import type { SpaceDetail } from "./spaceTypes";

export type WheelDestination = "terminal" | "camera";
export type SpaceShortcutAction = "fit-all" | "fit-group" | "zoom-100" | "zoom-in" | "zoom-out" | "next-waiting" | "escape";

export function wheelDestination(input: { zoom: number; overTerminal: boolean; detail: SpaceDetail; ctrlKey: boolean; metaKey: boolean }): WheelDestination {
  if (input.ctrlKey || input.metaKey) return "camera";
  if (input.overTerminal && input.detail === "near" && isAtFullZoom(input.zoom)) return "terminal";
  return "camera";
}

export function canInteractWithTerminal(detail: SpaceDetail, zoom: number): boolean {
  return detail === "near" && isAtFullZoom(zoom);
}

export type ShortcutContext = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  modalOpen: boolean;
  editable: boolean;
  terminalFocused: boolean;
};

export function spaceShortcutAction(context: ShortcutContext): SpaceShortcutAction | null {
  if (context.defaultPrevented || context.modalOpen || context.editable || context.terminalFocused) return null;
  if (context.ctrlKey || context.metaKey || context.altKey) return null;
  if (context.repeat) return null;
  const key = context.key;
  if (key === "Escape") return "escape";
  if (key === "f" || key === "F") return "fit-all";
  if (key === "g" || key === "G") return "fit-group";
  if (key === "1") return "zoom-100";
  if (key === "+" || key === "=") return "zoom-in";
  if (key === "-" || key === "_") return "zoom-out";
  if (key === "n" || key === "N") return "next-waiting";
  return null;
}

export function isEditableShortcutTarget(input: { tagName: string; className: string; isContentEditable: boolean; insideDialog: boolean; insideMonaco: boolean }): boolean {
  const tag = input.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (input.isContentEditable || input.insideDialog || input.insideMonaco) return true;
  return input.className.includes("xterm-helper-textarea");
}
