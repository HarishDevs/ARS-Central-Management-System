// v1.129.0 (D-804): the insertion engine for dictated text. Pure functions,
// unit-tested (tests/voice/insertion.test.ts); the adapters (adapters.ts,
// tiptap-target.ts) apply what these compute to a real field.
//
// Rules (owner's spec "Insertion"): only final results are inserted; text
// goes in at the cursor captured when dictation started (a selection is
// replaced), existing text is kept, and words get sensible spacing: a space
// before when the text before doesn't end in a space or an opening bracket,
// a space after when the text after starts with a letter or digit. The first
// word of a field, a line or a sentence gets a capital letter (scripts
// without capitals are unchanged).

export interface TextAnchor {
  start: number;
  end: number;
}

const OPENERS = /[\s([{"'“‘/-]$/u;
const NO_SPACE_BEFORE = /^[.,!?;:%)\]}…”’]/u;
const SENTENCE_END = /(^|[.!?…]|\n)\s*$/u;

// Dictation results arrive with odd spacing ("  hello   world "): one space between words, trimmed.
export function cleanTranscript(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function capitalise(text: string): string {
  const first = text.charAt(0);
  const upper = first.toLocaleUpperCase();
  return upper === first ? text : upper + text.slice(1);
}

// The text to insert between `before` and `after`, with its spacing.
export function spacedText(before: string, after: string, transcript: string): string {
  let text = cleanTranscript(transcript);
  if (!text) return "";
  if (SENTENCE_END.test(before)) text = capitalise(text);
  const lead = before.length > 0 && !OPENERS.test(before) && !NO_SPACE_BEFORE.test(text) ? " " : "";
  const trail = after.length > 0 && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  return `${lead}${text}${trail}`;
}

export interface Insertion {
  value: string; // the field's new value
  inserted: string; // exactly what went in (with spacing)
  caret: number; // the cursor after the inserted text (the next anchor)
  truncated: boolean; // a maximum length cut the text short
}

// Insert `transcript` into `value` at `anchor` (replacing a selection).
// `maxLength` (the field's own limit, when it has one) is respected.
export function insertAt(value: string, anchor: TextAnchor, transcript: string, maxLength?: number): Insertion {
  const start = clamp(Math.min(anchor.start, anchor.end), 0, value.length);
  const end = clamp(Math.max(anchor.start, anchor.end), 0, value.length);
  const before = value.slice(0, start);
  const after = value.slice(end);
  let inserted = spacedText(before, after, transcript);
  let truncated = false;
  if (maxLength !== undefined && maxLength >= 0) {
    const room = Math.max(0, maxLength - before.length - after.length);
    if (inserted.length > room) {
      inserted = inserted.slice(0, room);
      truncated = true;
    }
  }
  return { value: before + inserted + after, inserted, caret: start + inserted.length, truncated };
}

// The field changed between two insertions (the person typed, or the app
// changed the value): keep the anchor on the same text. An edit wholly before
// the anchor shifts it by the change in length; an edit after it leaves it;
// an edit across it puts the anchor at the end of the edit.
export function remapAnchor(oldValue: string, newValue: string, anchor: TextAnchor): TextAnchor {
  if (oldValue === newValue) return anchor;
  let prefix = 0;
  const shortest = Math.min(oldValue.length, newValue.length);
  while (prefix < shortest && oldValue[prefix] === newValue[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix && oldValue[oldValue.length - 1 - suffix] === newValue[newValue.length - 1 - suffix]) suffix += 1;
  const oldEditEnd = oldValue.length - suffix; // the edit replaced oldValue[prefix, oldEditEnd)
  const newEditEnd = newValue.length - suffix;
  const delta = newValue.length - oldValue.length;
  const map = (position: number) => {
    if (position <= prefix) return position; // before the edit
    if (position >= oldEditEnd) return position + delta; // after the edit
    return newEditEnd; // inside the edit
  };
  return { start: clamp(map(anchor.start), 0, newValue.length), end: clamp(map(anchor.end), 0, newValue.length) };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
