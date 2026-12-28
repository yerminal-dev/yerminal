import type { OrbitChoice } from "./orbitTypes";

export type OrbitPrompt = { context: string; question: string; choices: readonly OrbitChoice[] };

type Frame = { text: string; inner: string; boxed: boolean };

const BOX_START = /^[│┃║|]/;
const BOX_END = /[│┃║|]$/;
const BORDER_ONLY = /^[\s╭╮╰╯┌┐└┘├┤┬┴┼─━═╌╍┄┈\-_=+]+$/;
const BOX_CORNER = /[╭╮╰╯┌┐└┘]/;
const SELECTION_MARKER = /^[❯›>][ \t]*/;
const NUMBERED = /^([1-9])[.)][ \t]+(.+)$/;
const KEY_TOKEN = "(?:esc(?:ape)?|enter|return|tab\\s*\\/\\s*(?:arrow keys?|arrows?)|tab|shift\\+tab|space|home|end|page ?up|page ?down|arrows?|arrow keys?|up\\/down|left\\/right|[↑↓←→/]+|(?:ctrl|cmd|alt|shift)\\+[^\\s]+)";
const HINT_SEGMENT = new RegExp(`^(?:press\\s+|use\\s+)?${KEY_TOKEN}(?:\\s+(?:keys?|or\\s+${KEY_TOKEN}))?\\s+to\\s+[a-z][a-z0-9 ,/'()-]*$`, "i");

function unframe(raw: string): Frame {
  const line = raw.replace(/\r$/, "").trimEnd();
  const trimmed = line.trim();
  if (trimmed.length >= 2 && BOX_START.test(trimmed) && BOX_END.test(trimmed)) {
    const inner = trimmed.slice(1, -1).trimEnd();
    return { text: inner.trim(), inner, boxed: true };
  }
  return { text: trimmed, inner: line, boxed: false };
}

function isBoxBorder(raw: string): boolean {
  const text = raw.trim();
  if (text.length < 2 || !BORDER_ONLY.test(text)) return false;
  if (BOX_CORNER.test(text)) return true;
  return text.includes("+") && /[-=+]/.test(text);
}

function isKeyHint(raw: string): boolean {
  const text = unframe(raw).text;
  if (!text) return false;
  const parts = text.split(/\s*[·•|;]\s*|\s*,\s*|\s+(?:or|and)\s+/i).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => HINT_SEGMENT.test(part));
}

function isRuleLine(raw: string): boolean {
  const text = raw.trim();
  return text.length >= 3 && BORDER_ONLY.test(text) && /[-_=─━═╌╍┄┈]{3,}/.test(text) && !isBoxBorder(raw);
}

function isDollarCommandLine(raw: string): boolean {
  const frame = unframe(raw);
  return !frame.boxed && /^\$ \S/.test(frame.text);
}

function isShellPromptLine(raw: string): boolean {
  if (parseOptionLine(raw)) return false;
  const text = unframe(raw).text;
  if (!text) return false;
  if (/^\S+@\S+.*?[$#%>](?:\s|$)/.test(text)) return true;
  if (/^(?:PS\s+[^>]+>|[A-Za-z]:\\[^>]+>)/.test(text)) return true;
  return /^[$%#❯›](?:\s|$)/.test(text);
}

type ParsedOption = { number: number; label: string; marker: string | null; boxed: boolean };

function parseOptionLine(raw: string): ParsedOption | null {
  const frame = unframe(raw);
  let text = frame.text;
  let marker: string | null = null;
  const markerMatch = text.match(SELECTION_MARKER);
  if (markerMatch) {
    marker = markerMatch[0].trimStart().charAt(0);
    text = text.slice(markerMatch[0].length).trimStart();
  }
  const match = text.match(NUMBERED);
  if (!match) return null;
  const label = (match[2] ?? "").trim();
  if (!label) return null;
  return { number: Number(match[1]), label, marker, boxed: frame.boxed };
}

function indentOf(raw: string): number {
  const inner = unframe(raw).inner;
  return inner.length - inner.trimStart().length;
}

function isContinuationCandidate(raw: string): boolean {
  if (raw.trim() === "" || isBoxBorder(raw) || isKeyHint(raw) || parseOptionLine(raw)) return false;
  const frame = unframe(raw);
  return Boolean(frame.text) && !SELECTION_MARKER.test(frame.text);
}

function continuationTexts(raws: readonly string[], ownerRaw: string): string[] | null {
  if (raws.length > 0 && unframe(ownerRaw).text.trim().length < 12) return null;
  const ownerIndent = indentOf(ownerRaw);
  const texts: string[] = [];
  for (const raw of raws) {
    if (!isContinuationCandidate(raw) || indentOf(raw) <= ownerIndent) return null;
    texts.push(unframe(raw).text);
  }
  return texts;
}

function parseBlock(tail: readonly string[]): { context: string; question: string; options: ParsedOption[] } | null {
  let end = tail.length - 1;
  let sawBox = false, sawHint = false;
  while (end >= 0) {
    const raw = tail[end] ?? "";
    if (raw.trim() === "") end -= 1;
    else if (isBoxBorder(raw)) { sawBox = true; end -= 1; }
    else if (isKeyHint(raw)) { sawHint = true; end -= 1; }
    else break;
  }
  if (end < 0) return null;
  let optionIndex = end;
  const trailingRaw: string[] = [];
  while (optionIndex >= 0 && !parseOptionLine(tail[optionIndex] ?? "")) {
    if (!isContinuationCandidate(tail[optionIndex] ?? "")) return null;
    trailingRaw.unshift(tail[optionIndex] ?? "");
    optionIndex -= 1;
  }
  if (optionIndex < 0) return null;
  const trailing = continuationTexts(trailingRaw, tail[optionIndex] ?? "");
  if (!trailing) return null;
  const optionsRev: ParsedOption[] = [];
  let pending = trailing;
  let index = optionIndex;
  while (index >= 0) {
    const raw = tail[index] ?? "";
    const option = parseOptionLine(raw);
    if (!option) return null;
    if (option.boxed) sawBox = true;
    const label = pending.length > 0 ? `${option.label} ${pending.join(" ")}` : option.label;
    optionsRev.push({ ...option, label });
    if (option.number === 1) { index -= 1; break; }
    let before = index - 1;
    const contRaw: string[] = [];
    while (before >= 0 && !parseOptionLine(tail[before] ?? "")) {
      if (!isContinuationCandidate(tail[before] ?? "")) return null;
      contRaw.unshift(tail[before] ?? "");
      before -= 1;
    }
    if (before < 0) return null;
    const previous = parseOptionLine(tail[before] ?? "");
    if (!previous || previous.number !== option.number - 1) return null;
    const cont = continuationTexts(contRaw, tail[before] ?? "");
    if (!cont) return null;
    pending = cont;
    index = before;
  }
  const options = optionsRev.reverse();
  if (options.length < 2 || options.length > 4) return null;
  for (let position = 0; position < options.length; position += 1) if (options[position]?.number !== position + 1) return null;
  const markers = options.filter((option) => option.marker !== null);
  if (markers.length !== 1) return null;
  const marker = markers[0]!.marker!;
  if (marker === ">" && !sawBox && !sawHint) return null;
  if (index < 0) return null;
  const questionRaw = tail[index] ?? "";
  if (isBoxBorder(questionRaw) || isKeyHint(questionRaw) || parseOptionLine(questionRaw)) return null;
  const questionFrame = unframe(questionRaw);
  if (questionFrame.boxed) sawBox = true;
  const question = questionFrame.text;
  if (!question || !/[a-z0-9]/i.test(question)) return null;
  const promptLike = /[?:]$/.test(question) || /^(?:do|does|would|will|are|is|can|should|which|what|where|when|why|how|select|choose|pick|confirm|approve|allow|proceed|continue|overwrite|delete|run|apply|deploy|retry|exit|quit)\b/i.test(question);
  if (!promptLike) return null;
  const collected: string[] = [];
  const insideBox = questionFrame.boxed;
  let cursor = index - 1;
  let hasBoundary = false;
  if (insideBox) {
    while (cursor >= 0) {
      const raw = tail[cursor] ?? "";
      if (isBoxBorder(raw)) { sawBox = true; break; }
      const frame = unframe(raw);
      if (!frame.boxed) {
        if (raw.trim() === "") { cursor -= 1; continue; }
        break;
      }
      if (frame.text) collected.unshift(frame.text);
      cursor -= 1;
    }
  } else {
    while (cursor >= 0 && (tail[cursor] ?? "").trim() === "") cursor -= 1;
    while (cursor >= 0) {
      const raw = tail[cursor] ?? "";
      if (raw.trim() === "") { hasBoundary = true; break; }
      if (isBoxBorder(raw) || isRuleLine(raw)) {
        if (isBoxBorder(raw)) sawBox = true;
        hasBoundary = true;
        break;
      }
      if (isDollarCommandLine(raw)) {
        const text = unframe(raw).text;
        if (text) collected.unshift(text);
        hasBoundary = true;
        break;
      }
      if (isShellPromptLine(raw)) { hasBoundary = true; break; }
      if (isKeyHint(raw) || parseOptionLine(raw)) break;
      const text = unframe(raw).text;
      if (text) collected.unshift(text);
      cursor -= 1;
    }
  }
  const context = insideBox || hasBoundary ? collected.slice(-8) : collected.slice(-1);
  return { context: context.join("\n"), question, options };
}

/**
 * Parses an answer prompt at the very end of a terminal output tail.
 * It needs one selection marker, a contiguous 1..n block and a prompt line directly above.
 */
export function parseOrbitPrompt(lines: readonly string[]): OrbitPrompt | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const tail = lines.map((line) => String(line ?? ""));
  const parsed = parseBlock(tail);
  if (!parsed) return null;
  return {
    context: parsed.context,
    question: parsed.question,
    choices: parsed.options.map((option) => ({ label: option.label, input: String(option.number) })),
  };
}

export function parseOrbitChoices(lines: readonly string[]): OrbitChoice[] {
  return [...(parseOrbitPrompt(lines)?.choices ?? [])];
}

export function sameOrbitPrompt(a: OrbitPrompt | null | undefined, b: OrbitPrompt | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.context !== b.context || a.question !== b.question || a.choices.length !== b.choices.length) return false;
  return a.choices.every((choice, index) => {
    const other = b.choices[index];
    return !!other && choice.input === other.input && choice.label === other.label;
  });
}
