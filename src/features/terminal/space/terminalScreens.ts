import type { IBufferCell, ITheme, Terminal } from "@xterm/xterm";
import { mixColors, parseCssColor, type RgbColor } from "./spaceColors";

/** A stretch of equally styled cells; `back` is only set when it differs from the terminal background. */
export type ScreenRun = { col: number; cells: number; text: string; color: RgbColor; bold: boolean; back?: RgbColor };
export type TerminalScreen = {
  rows: readonly (readonly ScreenRun[])[];
  cellWidth: number;
  cellHeight: number;
  fontSize: number;
  fontFamily: string;
  /** Distance from the terminal box to the first cell, in terminal pixels. */
  left: number;
  top: number;
};

type Entry = { terminal: Terminal; dirty: boolean; size: string; screen: TerminalScreen | null };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

const ANSI: readonly (keyof ITheme)[] = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
];

function paletteColor(index: number, theme: ITheme): RgbColor {
  if (index < 16) return parseCssColor(String(theme[ANSI[index]] ?? "")) ?? [208, 208, 208];
  if (index >= 232) {
    const grey = 8 + (index - 232) * 10;
    return [grey, grey, grey];
  }
  const level = (value: number) => (value === 0 ? 0 : 55 + value * 40);
  const cube = index - 16;
  return [level(Math.floor(cube / 36)), level(Math.floor(cube / 6) % 6), level(cube % 6)];
}

function cellColor(value: number, isDefault: boolean, isRgb: boolean, fallback: RgbColor, theme: ITheme): RgbColor {
  if (isDefault) return fallback;
  if (isRgb) return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return paletteColor(value, theme);
}

/** Reads the visible rows of a terminal as coloured runs. */
export function readScreenRows(terminal: Pick<Terminal, "buffer" | "rows" | "cols" | "options">): ScreenRun[][] {
  const buffer = terminal.buffer.active;
  const theme = terminal.options.theme ?? {};
  const foreground = parseCssColor(String(theme.foreground ?? "")) ?? [215, 215, 220];
  const background = parseCssColor(String(theme.background ?? "")) ?? [16, 17, 20];
  const rows: ScreenRun[][] = [];
  let scratch: IBufferCell | undefined;
  for (let row = 0; row < terminal.rows; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    const runs: ScreenRun[] = [];
    rows.push(runs);
    if (!line) continue;
    let run: ScreenRun | null = null;
    let style = "";
    for (let col = 0; col < Math.min(terminal.cols, line.length); col += 1) {
      const cell = line.getCell(col, scratch);
      if (!cell) break;
      scratch = cell;
      const width = cell.getWidth();
      if (width === 0) continue;
      const inverse = cell.isInverse() !== 0;
      const chars = cell.getChars();
      const plainBack = cell.isBgDefault() && !inverse;
      if (chars.trim() === "" && plainBack) {
        if (run?.back) run = null;
        if (run) {
          run.text += " ";
          run.cells += width;
        }
        continue;
      }
      const key = `${cell.getFgColorMode()}:${cell.getFgColor()}:${cell.getBgColorMode()}:${cell.getBgColor()}:${cell.isBold()}:${cell.isDim()}:${inverse}`;
      // Wide glyphs end a run: their drawn width may differ from two cells, so the next cell must restart on the grid.
      if (!run || key !== style || width > 1) {
        let color = cellColor(cell.getFgColor(), cell.isFgDefault(), cell.isFgRGB(), foreground, theme);
        let back = cellColor(cell.getBgColor(), cell.isBgDefault(), cell.isBgRGB(), background, theme);
        if (inverse) [color, back] = [back, color];
        if (cell.isDim()) color = mixColors(color, back, 0.5);
        run = { col, cells: 0, text: "", color, bold: cell.isBold() !== 0, ...(plainBack ? {} : { back }) };
        runs.push(run);
        style = key;
      }
      run.text += chars || " ";
      run.cells += width;
      if (width > 1) run = null;
    }
    for (const item of runs) if (!item.back) item.text = item.text.trimEnd();
  }
  return rows;
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** Lets the overview paint this terminal's own text while the real one is not on screen. */
export function registerTerminalScreen(id: string, terminal: Terminal): () => void {
  const entry: Entry = { terminal, dirty: true, size: "", screen: null };
  entries.set(id, entry);
  const touch = () => {
    if (entry.dirty) return;
    entry.dirty = true;
    notify();
  };
  const events = [terminal.onWriteParsed, terminal.onScroll, terminal.onResize]
    .map((event) => (typeof event === "function" ? (event as (listener: () => void) => { dispose(): void })(touch) : null));
  return () => {
    for (const event of events) event?.dispose();
    if (entries.get(id) === entry) entries.delete(id);
  };
}

/** Called after output changed a screen that was painted since; repeated output reports once until it is read again. */
export function subscribeTerminalScreens(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Theme or font changed: colours and cell size are read again on the next paint. */
export function invalidateTerminalScreens(): void {
  for (const entry of entries.values()) {
    entry.dirty = true;
    entry.size = "";
  }
}

/** Reading one screen takes a few milliseconds, so a frame reads only what fits and leaves the rest to the next ones. */
const READ_BUDGET_MS = 4;
let readUntil = Infinity;
let postponed = false;

/** Starts the reading budget of one frame. */
export function beginScreenReads(now = performance.now()): void {
  readUntil = now + READ_BUDGET_MS;
  postponed = false;
}

/** True when this frame had to leave a changed screen unread. */
export function screenReadsPostponed(): boolean {
  return postponed;
}

/** The terminal's rows; an older copy, or null, once the frame's reading budget is used up. */
export function terminalScreen(id: string): TerminalScreen | null {
  const entry = entries.get(id);
  if (!entry) return null;
  if (!entry.dirty && entry.screen) return entry.screen;
  if (performance.now() >= readUntil) {
    postponed = true;
    return entry.screen;
  }
  const { terminal } = entry;
  const element = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!element || !terminal.buffer) return null;
  const fontSize = terminal.options.fontSize ?? 13;
  const fontFamily = terminal.options.fontFamily ?? "monospace";
  const size = `${terminal.cols}x${terminal.rows}:${fontSize}:${fontFamily}`;
  let metrics = entry.screen;
  if (!metrics || entry.size !== size) {
    // Layout is read only when the grid changes, never while a frame repeats the same grid.
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (width <= 0 || height <= 0) return null;
    const box = terminal.element?.closest<HTMLElement>(".terminal-instance");
    const style = box ? getComputedStyle(box) : null;
    metrics = {
      rows: [],
      cellWidth: width / terminal.cols,
      cellHeight: height / terminal.rows,
      fontSize,
      fontFamily,
      left: Number.parseFloat(style?.paddingLeft ?? "") || 0,
      top: Number.parseFloat(style?.paddingTop ?? "") || 0,
    };
    entry.size = size;
  }
  entry.screen = { ...metrics, rows: readScreenRows(terminal) };
  entry.dirty = false;
  return entry.screen;
}
