/** Replaces the user and password part of any `scheme://user:token@host` URL so credentials never reach the UI. A password may hold a raw `@`, so the last one before the path ends the part. */
export function maskUrlCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s]+@/gi, "$1***@");
}

const REASON_LINE = /^(fatal:|error:|remote:|!\s|to\s.*\bfailed\b)|\b(rejected|denied|authentication failed|could not|failed)\b/i;

/**
 * One-line toast text for a Git result. A failure keeps the lines that explain the reason (fatal, error, remote,
 * rejected) and drops hints; a success keeps its last two lines, because a server also
 * sends `remote:` lines with a push that worked. URL credentials are masked.
 */
export function summarizeGitMessage(label: string, message: string, { failed = false }: { failed?: boolean } = {}): string {
  const lines = maskUrlCredentials(String(message)).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const reasons = !failed ? [] : lines.filter((line) => !/^hint:/i.test(line) && REASON_LINE.test(line));
  const picked = reasons.length > 0 ? reasons.slice(0, 2) : lines.length > 2 ? lines.slice(-2) : lines;
  const text = picked.join(" · ");
  return `${label}: ${text.length > 220 ? `${text.slice(0, 217)}…` : text || "done"}`;
}
