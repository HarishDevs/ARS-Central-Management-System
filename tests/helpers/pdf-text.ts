import { inflateSync } from "node:zlib";

// v1.100.0 (D-523): the text pdf-lib drew on a PDF's pages, for tests that
// compare a PDF with its email. pdf-lib writes each page's content stream
// with FlateDecode and each run of text as "<hex> Tj" in the font's WinAnsi
// bytes; this reads those back, one string per drawText call.
export function pdfTexts(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes);
  const binary = raw.toString("latin1");
  const out: string[] = [];
  const streamRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(binary))) {
    const start = match.index + match[0].length;
    const end = binary.indexOf("endstream", start);
    if (end < 0) break;
    const chunk = raw.subarray(start, end);
    let content: string;
    try {
      content = inflateSync(chunk).toString("latin1");
    } catch {
      content = chunk.toString("latin1");
    }
    for (const text of content.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) out.push(Buffer.from(text[1]!, "hex").toString("latin1"));
    streamRe.lastIndex = end + "endstream".length;
  }
  return out;
}
