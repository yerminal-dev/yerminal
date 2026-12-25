import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: tauri.isTauri }));

import { currentDefaultShell, resetDefaultShellCache, resolveDefaultShell } from "../../src/features/terminal/defaultShell";
import { agentTerminalSession } from "../../src/features/agents/agentTerminals";

const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15";

function setUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
}

describe("default shell", () => {
  beforeEach(() => {
    resetDefaultShellCache();
    tauri.invoke.mockReset();
    tauri.isTauri.mockReturnValue(true);
  });
  afterEach(() => setUserAgent("Mozilla/5.0 (X11; Linux x86_64)"));

  it("uses the shell the backend reports on Linux", async () => {
    setUserAgent(LINUX_UA);
    tauri.invoke.mockResolvedValue("zsh");
    expect(await resolveDefaultShell()).toBe("zsh");
    expect(tauri.invoke).toHaveBeenCalledWith("default_shell");
    expect(currentDefaultShell()).toBe("zsh");
  });

  it("falls back to bash on Linux when the command fails, and asks again next time", async () => {
    setUserAgent(LINUX_UA);
    tauri.invoke.mockRejectedValueOnce(new Error("unknown command"));
    expect(await resolveDefaultShell()).toBe("bash");
    expect(currentDefaultShell()).toBe("bash");
    tauri.invoke.mockResolvedValueOnce("zsh");
    expect(await resolveDefaultShell()).toBe("zsh");
  });

  it("ignores an answer that is not a known shell", async () => {
    setUserAgent(LINUX_UA);
    tauri.invoke.mockResolvedValue("fish");
    expect(await resolveDefaultShell()).toBe("bash");
  });

  it("keeps PowerShell on Windows, with or without the backend answer", async () => {
    setUserAgent(WINDOWS_UA);
    tauri.invoke.mockResolvedValue("powershell");
    expect(await resolveDefaultShell()).toBe("powershell");
    resetDefaultShellCache();
    tauri.invoke.mockRejectedValue(new Error("boom"));
    expect(await resolveDefaultShell()).toBe("powershell");
    expect(currentDefaultShell()).toBe("powershell");
  });

  it("gives agent terminals the resolved shell", async () => {
    setUserAgent(LINUX_UA);
    tauri.invoke.mockResolvedValue("zsh");
    await resolveDefaultShell();
    const row = agentTerminalSession({ id: "a", parentId: "p", name: "a", profileId: "claude", workingDirectory: null }, 1);
    expect(row.shell).toBe("zsh");
  });
});
