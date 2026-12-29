import { invoke, isTauri } from "@tauri-apps/api/core";
import { isWindowsPlatform } from "../app-panel/platform";
import type { ShellKind } from "./terminalTypes";

/** What a new terminal starts when the backend cannot say: PowerShell on Windows, Bash elsewhere. */
export function fallbackShell(): ShellKind {
  return isWindowsPlatform() ? "powershell" : "bash";
}

let cached: ShellKind | null = null;

function asShellKind(value: unknown): ShellKind | null {
  return value === "powershell" || value === "bash" || value === "zsh" ? value : null;
}

/** The shell new terminals start, asked once from the backend (`default_shell`). A failed ask gives the fallback and is retried next time. */
export async function resolveDefaultShell(): Promise<ShellKind> {
  if (cached) return cached;
  if (!isTauri()) return fallbackShell();
  try {
    const shell = asShellKind(await invoke("default_shell"));
    if (shell) {
      cached = shell;
      return shell;
    }
  } catch {
    // The command is missing or failed: keep the platform default.
  }
  return fallbackShell();
}

/** The last resolved default shell, for code that cannot wait (agent rows, automatic names). */
export function currentDefaultShell(): ShellKind {
  return cached ?? fallbackShell();
}

export function shellDisplayName(shell: ShellKind): string {
  return shell === "powershell" ? "PowerShell" : shell;
}

/** Test hook: forget the cached shell. */
export function resetDefaultShellCache(): void {
  cached = null;
}
