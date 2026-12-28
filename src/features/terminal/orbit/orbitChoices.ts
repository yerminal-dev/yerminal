import type { OrbitChoice } from "./orbitTypes";

type ParsedOption = { number: number; label: string; marker: boolean; boxed: boolean };

const BOX_START = /^[│┃║|]/;
const BOX_END = /[│┃║|]$/;
const BORDER_ONLY = /^[\s╭╮╰╯┌┐└┘├┤┬┴┼─━═╌╍┄┈\-_=+]+$/;
const BOX_CORNER = /[╭╮╰╯┌┐└┘]/;
const SELECTION_MARKER = /^(?:[❯❮›»>▸▹▶►●○◉◯◍◐◑◒◓→⇒➤➢➣➔]|\[[ xX]\]|\([ xX]\))[ \t]*/;
const NUMBERED = /^([1-9])[.)][ \t]+(.+)$/;

type Frame = { text: string; boxed: boolean };

function unframe(raw: string): Frame {
  const trimmed = raw.replace(/\r$/, "").trim();
  if (trimmed.length >= 2 && BOX_START.test(trimmed) && BOX_END.test(trimmed)) {
    return { text: trimmed.slice(1, -1).trim(), boxed: true };
  }
  return { text: trimmed, boxed: false };
}

function isBoxBorder(raw: string): boolean {
  const text = raw.trim();
  if (text.length < 2 || !BORDER_ONLY.test(text)) return false;
  if (BOX_CORNER.test(text)) return true;
  return text.includes("+") && /[-=+]/.test(text);
}

function parseOptionLine(raw: string): ParsedOption | null {
  const frame = unframe(raw);
  let text = frame.text;
  let marker = false;
  const markerMatch = text.match(SELECTION_MARKER);
  if (markerMatch) {
    marker = true;
    text = text.slice(markerMatch[0].length).trimStart();
  }
  const match = text.match(NUMBERED);
  if (!match) return null;
  const label = match[2].trim();
  if (!label) return null;
  return { number: Number(match[1]), label, marker, boxed: frame.boxed };
}

function precedingLineSignals(raw: string): { box: boolean; question: boolean } {
  if (isBoxBorder(raw)) return { box: true, question: false };
  const frame = unframe(raw);
  const question = /\?$/.test(frame.text);
  return { box: frame.boxed, question };
}

/**
 * Parses the answer choices at the very end of a terminal output tail.
 * Anything ambiguous returns no choices: a false positive would type into a real program.
 */
export function parseOrbitChoices(lines: readonly string[]): OrbitChoice[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const tail: string[] = [];
  for (const line of lines) tail.push(String(line ?? ""));
  while (tail.length > 0 && tail[tail.length - 1].trim() === "") tail.pop();
  if (tail.length === 0) return [];

  let limit = tail.length;
  let closingBox = false;
  if (limit > 0 && isBoxBorder(tail[limit - 1])) {
    closingBox = true;
    limit -= 1;
  }

  const reversed: ParsedOption[] = [];
  let index = limit - 1;
  while (index >= 0) {
    const option = parseOptionLine(tail[index]);
    if (!option) break;
    reversed.push(option);
    index -= 1;
  }
  if (reversed.length < 2 || reversed.length > 4) return [];
  const options = reversed.reverse();
  for (let position = 0; position < options.length; position += 1) {
    if (options[position].number !== position + 1) return [];
  }

  const decorated = closingBox || options.some((option) => option.marker || option.boxed);
  const before = index >= 0 ? precedingLineSignals(tail[index]) : { box: false, question: false };
  if (!decorated && !before.box && !before.question) return [];
  return options.map((option) => ({ label: option.label, input: String(option.number) }));
}
