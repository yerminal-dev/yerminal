export const PREVIEW_LINE_LIMIT = 32;
export const PREVIEW_PUBLISH_INTERVAL_MS = 250;
export const PREVIEW_OFFSCREEN_INTERVAL_MS = 1000;
const ACTIVITY_WINDOW_MS = 10_000;
const ACTIVITY_MIN_GAP_MS = 2_000;
// Keep the oldest change in the window (for a wide pair) plus the recent tail; never unbounded.
const ACTIVITY_HISTORY_LIMIT = 8;

export function previewPublishInterval(onScreen: boolean): number {
  return onScreen ? PREVIEW_PUBLISH_INTERVAL_MS : PREVIEW_OFFSCREEN_INTERVAL_MS;
}

export type PreviewLine = { translateToString(trimRight?: boolean): string };
export type PreviewBuffer = { length: number; getLine(index: number): PreviewLine | undefined };

const EMPTY_LINES: readonly string[] = Object.freeze([]);
type PreviewEntry = { lines: readonly string[]; updatedAt: number; changes: readonly number[] };
const previews = new Map<string, PreviewEntry>();
const listeners = new Set<() => void>();

export function terminalTailLines(buffer: PreviewBuffer | null | undefined, maxLines = PREVIEW_LINE_LIMIT): string[] {
  if (!buffer || !Number.isFinite(buffer.length) || buffer.length <= 0) return [];
  const lines: string[] = [];
  const limit = Math.max(1, Math.min(PREVIEW_LINE_LIMIT, Math.floor(maxLines)));
  for (let index = buffer.length - 1; index >= 0 && lines.length < limit; index -= 1) {
    const line = buffer.getLine(index);
    const text = line ? line.translateToString(true).replace(/\s+$/g, "") : "";
    if (!text) {
      // Keep blank lines inside the tail (prompt block boundaries) but skip the empty screen rows at the end.
      if (lines.length > 0) lines.unshift("");
      continue;
    }
    lines.unshift(text);
  }
  return lines;
}

function sameLines(first: readonly string[], second: readonly string[]): boolean {
  if (first.length !== second.length) return false;
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false;
  }
  return true;
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function trimActivity(changes: readonly number[], now: number): readonly number[] {
  const ordered = [...changes, now].sort((a, b) => a - b);
  const latest = ordered[ordered.length - 1] ?? now;
  const recent = ordered.filter((timestamp) => latest - timestamp < ACTIVITY_WINDOW_MS);
  if (recent.length <= ACTIVITY_HISTORY_LIMIT) return recent;
  return [recent[0]!, ...recent.slice(-(ACTIVITY_HISTORY_LIMIT - 1))];
}

export function publishTerminalLines(sessionId: string, lines: readonly string[], now = Date.now()): boolean {
  if (!sessionId) return false;
  const next = lines.slice(0, PREVIEW_LINE_LIMIT);
  const current = previews.get(sessionId);
  if (current && sameLines(current.lines, next)) return false;
  const changes = next.length > 0 ? trimActivity(current?.changes ?? [], now) : (current?.changes ?? []);
  previews.set(sessionId, { lines: next, updatedAt: now, changes });
  notify();
  return true;
}

function recentChanges(sessionId: string, now: number): readonly number[] {
  const changes = previews.get(sessionId)?.changes ?? [];
  return changes.filter((timestamp) => timestamp <= now && now - timestamp < ACTIVITY_WINDOW_MS);
}

/** At least two content changes in the last 10 s that are at least 2 s apart. */
export function isTerminalActive(sessionId: string, now = Date.now()): boolean {
  const changes = recentChanges(sessionId, now);
  if (changes.length < 2) return false;
  return changes[changes.length - 1]! - changes[0]! >= ACTIVITY_MIN_GAP_MS;
}

/** When the current activity answer turns false without new output, or null if it is not active. */
export function terminalActivityExpiresAt(sessionId: string): number | null {
  const changes = previews.get(sessionId)?.changes ?? [];
  if (changes.length < 2) return null;
  const latest = changes[changes.length - 1]!;
  for (let index = changes.length - 2; index >= 0; index -= 1) {
    const older = changes[index]!;
    if (latest - older >= ACTIVITY_MIN_GAP_MS) return older + ACTIVITY_WINDOW_MS;
  }
  return null;
}

export function clearTerminalPreview(sessionId: string): void {
  if (!previews.delete(sessionId)) return;
  notify();
}

export function resetTerminalPreviews(): void {
  if (previews.size === 0) return;
  previews.clear();
  notify();
}

export function getTerminalPreviewLines(sessionId: string): readonly string[] {
  return previews.get(sessionId)?.lines ?? EMPTY_LINES;
}


export function subscribeTerminalPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
