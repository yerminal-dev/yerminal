import { describe, expect, it } from "vitest";
import { canInteractWithTerminal, isEditableShortcutTarget, spaceShortcutAction, wheelDestination } from "../../../src/features/terminal/space/spaceRouting";

const baseShortcut = {
  key: "f", ctrlKey: false, metaKey: false, altKey: false, repeat: false,
  defaultPrevented: false, modalOpen: false, editable: false, terminalFocused: false,
};

describe("space input routing", () => {
  it("lets a plain wheel scroll a near terminal only at 100%", () => {
    expect(wheelDestination({ zoom: 1, overTerminal: true, detail: "near", ctrlKey: false, metaKey: false })).toBe("terminal");
    expect(wheelDestination({ zoom: 0.8, overTerminal: true, detail: "near", ctrlKey: false, metaKey: false })).toBe("camera");
    expect(wheelDestination({ zoom: 1, overTerminal: true, detail: "mid", ctrlKey: false, metaKey: false })).toBe("camera");
    expect(wheelDestination({ zoom: 1, overTerminal: true, detail: "near", ctrlKey: true, metaKey: false })).toBe("camera");
    expect(wheelDestination({ zoom: 1, overTerminal: true, detail: "near", ctrlKey: false, metaKey: true })).toBe("camera");
  });

  it("only allows xterm interaction at full detail and exact 100%", () => {
    expect(canInteractWithTerminal("near", 1)).toBe(true);
    expect(canInteractWithTerminal("near", 0.999)).toBe(false);
    expect(canInteractWithTerminal("mid", 1)).toBe(false);
  });

  it("maps unmodified space shortcuts and never fires over terminal or text focus", () => {
    expect(spaceShortcutAction(baseShortcut)).toBe("fit-all");
    expect(spaceShortcutAction({ ...baseShortcut, key: "g" })).toBe("fit-group");
    expect(spaceShortcutAction({ ...baseShortcut, key: "1" })).toBe("zoom-100");
    expect(spaceShortcutAction({ ...baseShortcut, key: "+" })).toBe("zoom-in");
    expect(spaceShortcutAction({ ...baseShortcut, key: "-" })).toBe("zoom-out");
    expect(spaceShortcutAction({ ...baseShortcut, key: "n" })).toBe("next-waiting");
    expect(spaceShortcutAction({ ...baseShortcut, key: "Escape" })).toBe("escape");
    expect(spaceShortcutAction({ ...baseShortcut, terminalFocused: true })).toBeNull();
    expect(spaceShortcutAction({ ...baseShortcut, editable: true })).toBeNull();
    expect(spaceShortcutAction({ ...baseShortcut, ctrlKey: true })).toBeNull();
    expect(spaceShortcutAction({ ...baseShortcut, modalOpen: true })).toBeNull();
    expect(spaceShortcutAction({ ...baseShortcut, defaultPrevented: true })).toBeNull();
  });

  it("recognizes text, monaco, dialog and xterm textarea targets", () => {
    expect(isEditableShortcutTarget({ tagName: "INPUT", className: "", isContentEditable: false, insideDialog: false, insideMonaco: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV", className: "xterm-helper-textarea", isContentEditable: false, insideDialog: false, insideMonaco: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV", className: "", isContentEditable: false, insideDialog: true, insideMonaco: false })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV", className: "space-viewport", isContentEditable: false, insideDialog: false, insideMonaco: false })).toBe(false);
  });
});
