import { useSyncExternalStore } from "react";

export const PREVIEW_LINE_LIMIT = 32;
export const PREVIEW_PUBLISH_INTERVAL_MS = 250;
export const PREVIEW_OFFSCREEN_INTERVAL_MS = 1000;

export function previewPublishInterval(onScreen: boolean): number {
  return onScreen ? PREVIEW_PUBLISH_INTERVAL_MS : PREVIEW_OFFSCREEN_INTERVAL_MS;
}

export type PreviewLine = { translateToString(trimRight?: boolean): string };
export type PreviewBuffer = { length: number; getLine(index: number): PreviewLine | undefined };

const EMPTY_LINES: readonly string[] = Object.freeze([]);
type PreviewEntry = { lines: readonly string[]; updatedAt: number };
const previews = new Map<string, PreviewEntry>();
const listeners = new Set<() => void>();

export function terminalTailLines(buffer: PreviewBuffer | null | undefined, maxLines = PREVIEW_LINE_LIMIT): string[] {
  if (!buffer || !Number.isFinite(buffer.length) || buffer.length <= 0) return [];
  const lines: string[] = [];
  const limit = Math.max(1, Math.min(PREVIEW_LINE_LIMIT, Math.floor(maxLines)));
  for (let index = buffer.length - 1; index >= 0 && lines.length < limit; index -= 1) {
    const line = buffer.getLine(index);
    if (!line) continue;
    const text = line.translateToString(true).replace(/\s+$/g, "");
    if (!text) continue;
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

export function publishTerminalLines(sessionId: string, lines: readonly string[], now = Date.now()): boolean {
  if (!sessionId) return false;
  const next = lines.slice(0, PREVIEW_LINE_LIMIT);
  const current = previews.get(sessionId);
  if (current && sameLines(current.lines, next)) return false;
  previews.set(sessionId, { lines: next, updatedAt: now });
  notify();
  return true;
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

export function getTerminalPreviewUpdatedAt(sessionId: string): number {
  return previews.get(sessionId)?.updatedAt ?? 0;
}

export function subscribeTerminalPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTerminalLines(sessionId: string): readonly string[] {
  return useSyncExternalStore(
    subscribeTerminalPreview,
    () => getTerminalPreviewLines(sessionId),
    () => getTerminalPreviewLines(sessionId),
  );
}
