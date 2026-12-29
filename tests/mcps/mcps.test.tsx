import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpsSettings } from "../../src/features/mcps/McpsSettings";
import { UsageMcpsLine } from "../../src/features/mcps/UsageMcpsLine";
import { AllMcpsLink } from "../../src/features/mcps/AllMcpsLink";
import { useOpenMcps } from "../../src/features/mcps/openMcps";
import { readAppSettings, SETTINGS_KEY } from "../../src/features/settings/appSettings";
import { SettingsDialog } from "../../src/features/settings/SettingsDialog";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

const server = (name: string, published: boolean, claude: string, extra: Record<string, string> = {}) => ({
  name, package: "p", summary: `Summary of ${name}`, example: `Say ${name}`, published,
  connected: { claude, codex: "not_connected", agy: "not_connected", opencode: "connected", kimi: "not_installed", ...extra },
});
let claude = "not_connected";
const calls = () => invoke.mock.calls.map(([name]) => name);

afterEach(cleanup);

beforeEach(() => {
  claude = "not_connected";
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (name: string) => {
    if (name === "mcps_status") return { checking: true, servers: [server("yerminal-mcps", false, "not_connected"), server("yerminal-agents", true, claude)], tools: [{ id: "claude", connect: true }, { id: "codex", connect: true }] };
    if (name === "mcps_plan") return { command: "claude mcp add -s user yerminal-agents -- npx -y @yerminal/agents-mcp", change: null, file: "~/.claude.json", fingerprint: null };
    if (name === "mcps_apply") claude = "connected";
    return undefined;
  });
});

function Page({ start = false }: { start?: boolean }) {
  const [checking, setChecking] = useState(start);
  return <div className="settings-overlay"><div className="settings-dialog"><McpsSettings checking={checking} onCheckingChange={setChecking} /></div></div>;
}

describe("Settings > MCPs", () => {
  it("reads nothing before Allow, and forgets on Stop checking", async () => {
    const user = userEvent.setup();
    render(<Page />);
    expect(screen.getByRole("group", { name: "Permission to check MCPs" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByRole("button", { name: "Turn on checking" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Allow" })).toHaveFocus();
    expect(invoke).not.toHaveBeenCalled();

    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "yerminal-mcps" })).toHaveFocus();
    expect(calls()).toEqual(["mcps_set_checking", "mcps_status"]);
    await user.click(screen.getByRole("button", { name: "Stop checking" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow" })).toHaveFocus();
  });

  it("shows unpublished servers without Connect and keeps Remove", async () => {
    render(<Page start />);
    await screen.findByRole("table");
    expect(screen.getAllByText("Not published yet").length).toBe(3);
    expect(screen.queryByRole("button", { name: /^Connect/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove yerminal-mcps, OpenCode" })).toBeInTheDocument();
  });

  it("changes nothing without the confirm button, then shows the result", async () => {
    const user = userEvent.setup();
    render(<Page start />);
    await user.click(await screen.findByRole("button", { name: "yerminal-agents" }));
    const connect = screen.getByRole("button", { name: "Connect yerminal-agents, Claude Code" });
    connect.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "Connect yerminal-agents to Claude Code?" });
    expect(within(dialog).getByText("claude mcp add -s user yerminal-agents -- npx -y @yerminal/agents-mcp")).toBeInTheDocument();
    expect(within(dialog).getByText("~/.claude.json")).toBeInTheDocument();
    expect(within(dialog).getByText(/also holds account details/)).toBeInTheDocument();
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole("button", { name: "Connect" })).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(connect).toHaveFocus();
    expect(calls()).not.toContain("mcps_apply");

    await user.keyboard("{Enter}");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Connect" }));
    const remove = await screen.findByRole("button", { name: "Remove yerminal-agents, Claude Code" });
    expect(remove).toHaveFocus();
    expect(invoke).toHaveBeenCalledWith("mcps_apply", { server: "yerminal-agents", tool: "claude", action: "connect", fingerprint: null });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the command's error on the page", async () => {
    const user = userEvent.setup();
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (name: string, args: unknown) => { if (name === "mcps_apply") throw "Error: nope"; return answer(name, args); });
    render(<Page start />);
    await user.click(await screen.findByRole("button", { name: "yerminal-agents" }));
    await user.click(screen.getByRole("button", { name: "Connect yerminal-agents, Claude Code" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Claude Code: Error: nope");
  });

  it("sits between Release and About and keeps the permission with the app settings", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<SettingsDialog initialSection="mcps" settings={readAppSettings()} shortcuts={[]} onSettingsChange={change} onClose={() => undefined} />);
    const nav = within(screen.getByRole("navigation")).getAllByRole("button").map((button) => button.textContent);
    expect(nav.slice(-3)).toEqual(["Release", "MCPs", "About"]);
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(change).toHaveBeenCalledWith(expect.objectContaining({ mcpCheck: true }));
  });
});

describe("usage popover line", () => {
  it("says Not checked without reading", () => {
    render(<UsageMcpsLine agentId="claude" />);
    expect(screen.getByRole("group", { name: "Yerminal MCPs for Claude Code" })).toHaveTextContent("Not checked");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("titles each mark with the server and asks for the page on Manage", async () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ mcpCheck: true }));
    const open = vi.fn();
    function Listener() { useOpenMcps(open); return null; }
    render(<><Listener /><UsageMcpsLine agentId="codex" /><AllMcpsLink /></>);
    expect(await screen.findByRole("img", { name: "yerminal-agents: Not connected" })).toHaveAttribute("title", "yerminal-agents: Not connected");
    expect(screen.getByText("0 of 2 connected")).toBeInTheDocument();
    await act(async () => { screen.getByRole("button", { name: "Manage" }).click(); });
    await act(async () => { screen.getByRole("button", { name: "All MCPs" }).click(); });
    expect(open).toHaveBeenCalledTimes(2);
  });
});
