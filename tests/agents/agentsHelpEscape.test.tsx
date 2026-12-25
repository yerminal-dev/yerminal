import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));

import { AgentsHelpDialog } from "../../src/features/agents/AgentsHelpDialog";
import { ExternalChangeDialog } from "../../src/features/settings/ExternalChangeDialog";

afterEach(cleanup);

describe("Escape with Agents help and the external change dialog stacked", () => {
  it("resolves only the confirmation on top and leaves Agents help open", () => {
    const onClose = vi.fn();
    const onResolve = vi.fn();
    const view = render(<AgentsHelpDialog onClose={onClose} />);
    view.rerender(<><AgentsHelpDialog onClose={onClose} /><ExternalChangeDialog file="settings.json" onResolve={onResolve} /></>);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(onResolve).toHaveBeenCalledWith("settings.json", false);
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Reject");
  });

  it("still closes Agents help on Escape when it is the only dialog", () => {
    const onClose = vi.fn();
    render(<AgentsHelpDialog onClose={onClose} />);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenCalled();
  });
});
