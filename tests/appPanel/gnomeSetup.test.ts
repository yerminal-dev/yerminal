import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { GnomeSetupState, GnomeSetupStatus } from "../../src/features/app-panel/gnomeSetup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const status = (state: GnomeSetupState, detail: string | null = null): GnomeSetupStatus => ({ state, detail, installed: state !== "notInstalled" });

/** A fresh module, as after a restart of yerminal. */
async function start(userAgent = "Mozilla/5.0 (X11; Linux x86_64)") {
  vi.resetModules();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  const module = await import("../../src/features/app-panel/gnomeSetup");
  const { renderHook, act } = await import("@testing-library/react");
  const { result } = renderHook(() => module.useGnomeSetup());
  return { module, act, view: () => result.current };
}

describe("GNOME extension setup", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(invoke).mockReset();
    localStorage.clear();
  });

  it("asks the backend on Linux only and never installs by itself", async () => {
    vi.mocked(invoke).mockResolvedValue(status("notInstalled"));
    const windows = await start("Mozilla/5.0 (Windows NT 10.0)");
    await windows.act(() => windows.module.refreshGnomeSetup());
    expect(invoke).not.toHaveBeenCalled();
    expect(windows.view().status).toBeNull();

    const linux = await start();
    await linux.act(() => linux.module.refreshGnomeSetup());
    expect(vi.mocked(invoke).mock.calls).toEqual([["gnome_setup_status"]]);
    expect(linux.view().status?.state).toBe("notInstalled");
  });

  it("counts a session that needs no extension, and no answer, as nothing to show", async () => {
    const { module, act, view } = await start();
    for (const answer of [status("notNeeded"), status("unsupportedSession", "why"), undefined]) {
      vi.mocked(invoke).mockResolvedValueOnce(answer);
      await act(() => module.refreshGnomeSetup());
      expect(view().status).toBeNull();
      expect(module.gnomeSetupText(view())).toBeNull();
      expect(module.blocksApps(view().status)).toBe(false);
    }
  });

  it("takes from the backend whether the session has the Apps panel", async () => {
    const { module, act, view } = await start();
    expect(view().apps).toBeNull();
    expect(module.appsOffHint(view())).toBeNull();
    const reason = "KDE on Wayland is not supported; GNOME and X11 sessions are";
    for (const [answer, apps, hint] of [
      [status("unsupportedSession", reason), false, reason],
      [undefined, false, reason],
      [status("notNeeded"), true, null],
      [status("notInstalled"), true, null],
    ] as const) {
      vi.mocked(invoke).mockResolvedValueOnce(answer);
      await act(() => module.refreshGnomeSetup());
      expect(view().apps).toBe(apps);
      expect(module.appsOffHint(view())).toBe(hint);
    }
    const mac = await start("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(mac.module.appsOffHint(mac.view())).toBe("Available on Windows and Linux only");
    expect(mac.module.designReady(mac.view())).toBe(false);
    expect(mac.module.designOffHint(mac.view())).toBe("Available on Windows and Linux only");
  });

  it("enables Design on X11 and active GNOME only, with a reason otherwise", async () => {
    const { module, act, view } = await start();
    expect(module.designReady(view())).toBe(false);
    expect(module.designOffHint(view())).toBeNull();

    vi.mocked(invoke).mockResolvedValueOnce(status("notNeeded"));
    await act(() => module.refreshGnomeSetup());
    expect(module.designReady(view())).toBe(true);
    expect(module.designOffHint(view())).toBeNull();

    vi.mocked(invoke).mockResolvedValueOnce(status("active"));
    await act(() => module.refreshGnomeSetup());
    expect(module.designReady(view())).toBe(true);
    expect(module.designOffHint(view())).toBeNull();

    vi.mocked(invoke).mockResolvedValueOnce(status("notInstalled"));
    await act(() => module.refreshGnomeSetup());
    expect(module.designReady(view())).toBe(false);
    expect(module.designOffHint(view())).toContain("GNOME extension");

    const reason = "KDE on Wayland is not supported; GNOME and X11 sessions are";
    vi.mocked(invoke).mockResolvedValueOnce(status("unsupportedSession", reason));
    await act(() => module.refreshGnomeSetup());
    expect(module.designReady(view())).toBe(false);
    expect(module.designOffHint(view())).toBe(reason);
  });

  it("remembers Not now across restarts, and Allow still works afterwards", async () => {
    const first = await start();
    expect(first.view().declined).toBe(false);
    first.act(() => first.module.declineGnomeSetup());
    expect(invoke).not.toHaveBeenCalled();

    const second = await start();
    expect(second.view().declined).toBe(true);
    vi.mocked(invoke).mockResolvedValue(status("signOutRequired"));
    await second.act(() => second.module.allowGnomeSetup());
    expect(vi.mocked(invoke).mock.calls).toEqual([["gnome_setup_install"]]);
    expect(second.view()).toMatchObject({ busy: false, problem: null, declined: false, status: { state: "signOutRequired" } });
  });

  it("does not ask again by itself after Remove", async () => {
    const { module, act, view } = await start();
    vi.mocked(invoke).mockResolvedValue(status("notInstalled"));
    await act(() => module.removeGnomeSetup());
    expect(view().declined).toBe(true);
    expect(module.readDeclined()).toBe(true);
  });

  it("shows why Allow failed and reads the real status again", async () => {
    const { module, act, view } = await start();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "gnome_setup_install") throw "no space left";
      return status("notInstalled");
    });
    await act(() => module.allowGnomeSetup());
    expect(view()).toMatchObject({ busy: false, problem: "no space left", status: { state: "notInstalled" } });
  });

  it("says that an updated extension starts with the next session", async () => {
    const { module, act, view } = await start();
    vi.mocked(invoke).mockResolvedValueOnce(status("updateRequired")).mockResolvedValueOnce(status("active"));
    await act(() => module.refreshGnomeSetup());
    expect(module.blocksApps(view().status)).toBe(false);
    await act(() => module.allowGnomeSetup());
    expect(view().updated).toBe(true);
    expect(module.gnomeSetupText(view())?.text).toContain("next time you sign in");
  });

  it("offers Allow only where it helps", async () => {
    const { module } = await start();
    const allow = (state: GnomeSetupState) => module.gnomeSetupText({ status: status(state, "why"), updated: false })?.allow;
    expect((["notInstalled", "disabled", "error"] as const).map(allow)).toEqual(["Allow", "Allow", "Allow"]);
    expect(allow("updateRequired")).toBe("Allow update");
    expect((["signOutRequired", "active", "extensionsOff", "unsupportedShell"] as const).map(allow)).toEqual([null, null, null, null]);
    expect(module.gnomeSetupText({ status: status("error", "why"), updated: false })?.text).toBe("why");
  });
});
