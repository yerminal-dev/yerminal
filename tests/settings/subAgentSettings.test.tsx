import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAppSettings, SETTINGS_KEY } from "../../src/features/settings/appSettings";
import { SettingsDialog, type AppSettings } from "../../src/features/settings/SettingsDialog";
import { normalizeSubAgentDefaults, SHIPPED_SUB_AGENT_DEFAULTS } from "../../src/features/settings/subAgentDefaults";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const profile = (id: string, name: string, models: string[]) => ({ id, name, models });

beforeEach(() => {
  invoke.mockImplementation((command: string) => Promise.resolve(
    command === "list_agent_profile_details" ? [profile("claude", "Claude Code", ["opus", "sonnet"]), profile("codex", "Codex CLI", ["luna"]), profile("kimi", "Kimi Code CLI", [])]
      : command === "installed_agent_profiles" ? ["claude", "codex"] : undefined));
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("stored sub-agent defaults", () => {
  it("ships today's behaviour", () => {
    expect(SHIPPED_SUB_AGENT_DEFAULTS).toEqual({ permission: "ask", answers: "you", asks: ["delete", "push", "outside", "secrets", "paid"], tool: "claude", model: "" });
    expect(readAppSettings().subAgents).toEqual(SHIPPED_SUB_AGENT_DEFAULTS);
  });

  it("falls back to the shipped value, never to a higher permission", () => {
    for (const broken of [undefined, null, "full", 3, []]) expect(normalizeSubAgentDefaults(broken)).toEqual(SHIPPED_SUB_AGENT_DEFAULTS);
    expect(normalizeSubAgentDefaults({ permission: "root", answers: "all", asks: ["delete", "nope"], tool: "a b", model: "-x" })).toEqual(SHIPPED_SUB_AGENT_DEFAULTS);
    expect(normalizeSubAgentDefaults({ asks: [] }).asks).toEqual([]);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ subAgents: { permission: "edits", asks: ["push"] } }));
    expect(readAppSettings().subAgents).toEqual({ ...SHIPPED_SUB_AGENT_DEFAULTS, permission: "edits", asks: ["push"] });
  });
});

function Harness({ onChange }: { onChange: (value: AppSettings) => void }) {
  const [settings, setSettings] = useState(readAppSettings);
  return <SettingsDialog settings={settings} shortcuts={[]} initialSection="terminal" onClose={vi.fn()} onSettingsChange={(value) => { setSettings(value); onChange(value); }} />;
}

describe("Settings > Terminal > Sub-agents", () => {
  it("changes each default", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const last = () => onChange.mock.lastCall![0].subAgents;
    expect(screen.getByRole("heading", { name: "Sub-agents" })).toBeInTheDocument();
    expect(screen.getByText("Yerminal tells every sub-agent to stop and ask for these. At Full the tool itself does not enforce it. Questions are matched by words, so a rare wording can be missed.")).toBeInTheDocument();
    expect(screen.getByText("Asks before it changes files or runs commands.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Full" }));
    expect(last().permission).toBe("full");
    await user.click(screen.getByRole("button", { name: "Main agent" }));
    expect(last().answers).toBe("main");
    expect(screen.getByText("It answers Claude Code's questions only. Commands, file edits, folder trust, sign-in and permission changes always come to you, and so do questions of other tools.")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(last().asks).toEqual(["delete", "outside", "secrets", "paid"]);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(last().asks).toEqual(SHIPPED_SUB_AGENT_DEFAULTS.asks);
    await waitFor(() => expect(screen.getByRole("option", { name: "Kimi Code CLI (not installed)" })).toBeDisabled());
    await user.selectOptions(screen.getByRole("combobox", { name: "Default model" }), "opus");
    expect(last().model).toBe("opus");
    await user.selectOptions(screen.getByRole("combobox", { name: "Default tool" }), "codex");
    expect(last()).toMatchObject({ tool: "codex", model: "" });
    expect(screen.getByRole("option", { name: "luna" })).toBeInTheDocument();
  });

  it("is found by the search with its heading", async () => {
    const user = userEvent.setup();
    render(<Harness onChange={vi.fn()} />);
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "default tool");
    expect(screen.getByRole("heading", { name: "Sub-agents" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Full" })).not.toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox", { name: "Search settings" }));
    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "sub-agent");
    expect(screen.getByRole("heading", { name: "Sub-agents" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Full" })).toBeInTheDocument();
  });
});
