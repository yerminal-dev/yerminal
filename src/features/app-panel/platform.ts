/** For a platform without the Apps panel. On Linux the backend says whether the session has it, and why not. */
export const APPS_UNSUPPORTED_HINT = "Available on Windows and Linux only";

export function isWindowsPlatform(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /Windows/i.test(userAgent);
}
