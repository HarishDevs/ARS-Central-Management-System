// v1.114.0: what the editor saves. When nothing is formatted (only lines of
// text, line breaks and @mentions) it saves plain text exactly as the earlier
// editor did, mentions as their tokens; so notifications, exports, search
// and every older reader see the same text as before. Anything formatted is
// saved as the editor's HTML (sanitised again by the server).
export interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: unknown[];
  content?: DocNode[];
}

const DEFAULTS: Record<string, unknown> = { textAlign: "left" };
const plainAttrs = (attrs: Record<string, unknown> | undefined) => Object.entries(attrs ?? {}).every(([key, value]) => value === null || value === undefined || value === false || DEFAULTS[key] === value);

export function plainFromDoc(doc: DocNode): string | null {
  const lines: string[] = [];
  for (const block of doc.content ?? []) {
    if (block.type !== "paragraph" || !plainAttrs(block.attrs)) return null;
    let line = "";
    for (const part of block.content ?? []) {
      if (part.type === "text") {
        if (part.marks?.length) return null;
        line += part.text ?? "";
      } else if (part.type === "hardBreak") line += "\n";
      else if (part.type === "mention") {
        const token = part.attrs?.token;
        if (typeof token !== "string" || !token) return null;
        line += token;
      } else return null;
    }
    lines.push(line);
  }
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  return lines.join("\n");
}

export function editorValue(doc: DocNode, html: string): string {
  const plain = plainFromDoc(doc);
  return plain !== null ? plain : html;
}

// Case conversion (UPPER, lower, Title, Sentence) of a piece of text.
export type CaseMode = "upper" | "lower" | "title" | "sentence";
export function convertCase(text: string, mode: CaseMode, startsSentence = true): string {
  switch (mode) {
    case "upper":
      return text.toUpperCase();
    case "lower":
      return text.toLowerCase();
    case "title":
      return text.toLowerCase().replace(/(^|[\s\-(["'/])(\p{L})/gu, (_, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`);
    case "sentence": {
      let capitalise = startsSentence;
      return text.toLowerCase().replace(/\p{L}|[.!?]/gu, (char) => {
        if (/[.!?]/.test(char)) {
          capitalise = true;
          return char;
        }
        if (capitalise) {
          capitalise = false;
          return char.toUpperCase();
        }
        return char;
      });
    }
  }
}
