import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import licenseText from "../../../LICENSE?raw";
import { RELEASES, type ReleaseNote } from "../releaseNotes/releaseNotes";

/** Heading of the What's new list: the running version, an unreleased plan, or the latest dated release. */
export function whatsNewTitle(release: ReleaseNote, version: string): string {
  if (release.version === version) return `What's new in v${release.version}`;
  if (release.date === null) return `Planned for v${release.version}`;
  return `Latest release · v${release.version}`;
}

/** Name from the first line of a LICENSE text, e.g. "MIT License" becomes "MIT". */
export function licenseName(text: string): string {
  const firstLine = (text.split("\n", 1)[0] ?? "").trim();
  return firstLine.replace(/\s+License$/i, "") || "Unknown";
}

/** License of the bundled LICENSE file, read at build time. */
export const APP_LICENSE: string = licenseName(licenseText);

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

/** A plain x.y.z version is a stable release; anything with a suffix is a preview. */
export function channelLabel(version: string): string {
  return STABLE_VERSION.test(version) ? "Stable" : "Preview";
}

export function platformLabel(userAgent: string): string {
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "macOS";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "Unknown";
}

/**
 * The app runs in WebView2 on Windows, which identifies itself with an Edg/ token. On Linux the
 * user agent of WebKitGTK carries a fixed version, so the version reported by the backend is used.
 */
export function webviewLabel(userAgent: string, nativeVersion?: string | null): string {
  const match = /Edg\/([\d.]+)/.exec(userAgent);
  if (match) return `WebView2 ${match[1]}`;
  if (nativeVersion && platformLabel(userAgent) === "Linux") return `WebKitGTK ${nativeVersion}`;
  return "Unknown";
}

/** The webview version the backend reads from the system, or null when it cannot say. */
export async function loadWebviewVersion(): Promise<string | null> {
  try {
    const version = await invoke<string | null>("webview_version");
    return typeof version === "string" && version.trim() ? version.trim() : null;
  } catch {
    return null;
  }
}

/** Plain text for support requests: version and channel, operating system, webview. */
export function buildDiagnostics({ version, userAgent, webviewVersion }: { version: string; userAgent: string; webviewVersion?: string | null }): string {
  return [
    `Yerminal v${version} (${channelLabel(version)})`,
    `Platform: ${platformLabel(userAgent)}`,
    `Webview: ${webviewLabel(userAgent, webviewVersion)}`,
  ].join("\n");
}

export function releasesPageUrl(): string {
  return `${RELEASES.repository}/releases`;
}

export function newIssueUrl(): string {
  return `${RELEASES.repository}/issues/new`;
}

const escapeForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALLOWED_PROJECT_URL = new RegExp("^" + escapeForRegExp(RELEASES.repository) + "(?:/releases|/issues/new|/issues/[1-9]\\d*)?$");

/** Only the repository, its releases, the new issue form and issue pages may be opened from Settings. */
export function isAllowedProjectUrl(url: string): boolean {
  return ALLOWED_PROJECT_URL.test(url);
}

/** Opens a project page in the default browser. Returns false, and opens nothing, for any other URL. */
export async function openProjectUrl(url: string): Promise<boolean> {
  if (!isAllowedProjectUrl(url)) return false;
  await openUrl(url);
  return true;
}
