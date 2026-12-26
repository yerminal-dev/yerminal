import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { GnomeSetupStatus } from "../../src/features/app-panel/gnomeSetup";
import { writeDockPrefs } from "../../src/features/app-panel/dockPrefs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("../../src/features/terminal/TerminalPane", () => ({ default: () => null }));

/** Starts yerminal on Linux with the panel left open; `answer` sends the session's status. */
async function start() {
  let answer: (status: GnomeSetupStatus) => void = () => {};
  const status = new Promise<GnomeSetupStatus>((resolve) => { answer = resolve; });
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "gnome_setup_status") return status;
    if (command === "attach_terminal_output") return { events: [] };
    if (command === "app_panel_state") return { apps: [], active: null, free: [] };
    if (command === "app_panel_apps_list") return [];
    return undefined;
  });
  const { default: App } = await import("../../src/App");
  render(<App />);
  return { answer, apps: screen.getByRole("button", { name: "Apps" }) };
}

describe("Apps panel on Linux", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    localStorage.clear();
    writeDockPrefs({ open: true });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens on X11 as it was left, without the extension question, and enables Design", async () => {
    const { answer, apps } = await start();
    const design = screen.getByRole("button", { name: "Design" });
    expect(apps).toBeDisabled();
    expect(design).toBeDisabled();
    expect(apps).toHaveAttribute("title", "Apps");
    answer({ state: "notNeeded", detail: null, installed: false });
    await waitFor(() => expect(apps).toHaveAttribute("aria-pressed", "true"));
    expect(apps).toBeEnabled();
    expect(design).toBeEnabled();
    expect(screen.queryByRole("group", { name: "GNOME extension" })).toBeNull();
  });

  it("asks for the extension on GNOME Wayland and keeps Design off until it runs", async () => {
    const { answer } = await start();
    answer({ state: "notInstalled", detail: null, installed: false });
    expect(await screen.findByRole("group", { name: "GNOME extension" })).toBeInTheDocument();
    const design = screen.getByRole("button", { name: "Design" });
    expect(design).toBeDisabled();
    expect(design.getAttribute("title")).toContain("GNOME extension");
  });

  it("stays off in a session without a backend and says why", async () => {
    const { answer, apps } = await start();
    const design = screen.getByRole("button", { name: "Design" });
    answer({ state: "unsupportedSession", detail: "KDE on Wayland is not supported", installed: false });
    await waitFor(() => expect(apps).toHaveAttribute("title", "KDE on Wayland is not supported"));
    expect(apps).toBeDisabled();
    expect(apps).toHaveAttribute("aria-pressed", "false");
    expect(design).toBeDisabled();
    expect(design).toHaveAttribute("title", "KDE on Wayland is not supported");
  });
});
