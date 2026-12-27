import { describe, expect, it } from "vitest";
import { cleanTranscript, insertAt, remapAnchor, spacedText } from "@/features/voice/insertion";

// v1.129.0 (D-804): the insertion engine: cursor, selection, spacing,
// capitals, maximum length and a stable anchor.
describe("spacedText", () => {
  it("capitalises the first words of an empty field, a line and a sentence", () => {
    expect(spacedText("", "", "hello there")).toBe("Hello there");
    expect(spacedText("Done.", "", "next item")).toBe(" Next item");
    expect(spacedText("Line one\n", "", "line two")).toBe("Line two");
    expect(spacedText("Is it?  ", "", "yes")).toBe("Yes");
  });
  it("adds a space before when the text before has none, and never before punctuation or after an opener", () => {
    expect(spacedText("Order", "", "approved")).toBe(" approved");
    expect(spacedText("Order ", "", "approved")).toBe("approved");
    expect(spacedText("Note (", "", "urgent")).toBe("urgent");
    expect(spacedText("Total", "", ", please check")).toBe(", please check");
  });
  it("adds a space after when the text after starts with a letter or digit", () => {
    expect(spacedText("Send the ", "report", "final")).toBe("final ");
    expect(spacedText("Send the ", ".", "report")).toBe("report");
    expect(spacedText("Send the ", " report", "final")).toBe("final");
  });
  it("cleans odd spacing and ignores empty results", () => {
    expect(cleanTranscript("  hello   world ")).toBe("hello world");
    expect(spacedText("abc", "", "   ")).toBe("");
  });
  it("leaves scripts without capitals as spoken", () => {
    expect(spacedText("", "", "வணக்கம் நண்பரே")).toBe("வணக்கம் நண்பரே");
    expect(spacedText("नमस्ते", "", "दोस्त")).toBe(" दोस्त");
  });
});

describe("insertAt (cursor and selection)", () => {
  it("appends at the end with a space, keeping the existing text", () => {
    const result = insertAt("Please check", { start: 12, end: 12 }, "the invoice");
    expect(result.value).toBe("Please check the invoice");
    expect(result.caret).toBe(result.value.length);
  });
  it("inserts at a cursor in the middle", () => {
    const result = insertAt("Send report today", { start: 5, end: 5 }, "the final");
    expect(result.value).toBe("Send the final report today");
    expect(result.caret).toBe("Send the final ".length);
  });
  it("replaces a selection", () => {
    const result = insertAt("Pay vendor A now", { start: 4, end: 12 }, "the supplier");
    expect(result.value).toBe("Pay the supplier now");
  });
  it("accepts a backwards selection and clamps out-of-range anchors", () => {
    expect(insertAt("abc def", { start: 7, end: 4 }, "xyz").value).toBe("abc xyz");
    expect(insertAt("abc", { start: 99, end: 99 }, "def").value).toBe("abc def");
  });
  it("respects a maximum length and says so", () => {
    const result = insertAt("12345", { start: 5, end: 5 }, "hello world", 10);
    expect(result.value).toBe("12345 hell");
    expect(result.value.length).toBe(10);
    expect(result.truncated).toBe(true);
  });
  it("chains: each final goes after the last one (no duplicate, no overwrite)", () => {
    let value = "Notes:";
    let anchor = { start: value.length, end: value.length };
    for (const phrase of ["first point", "second point."]) {
      const result = insertAt(value, anchor, phrase);
      value = result.value;
      anchor = { start: result.caret, end: result.caret };
    }
    expect(value).toBe("Notes: first point second point.");
  });
});

describe("remapAnchor (the person edits while dictating)", () => {
  it("shifts when text is added or removed before the anchor", () => {
    expect(remapAnchor("abc def", "XX abc def", { start: 7, end: 7 })).toEqual({ start: 10, end: 10 });
    expect(remapAnchor("abc def", "def", { start: 7, end: 7 })).toEqual({ start: 3, end: 3 });
  });
  it("stays when the edit is after the anchor", () => {
    expect(remapAnchor("abc def", "abc def ghi", { start: 3, end: 3 })).toEqual({ start: 3, end: 3 });
  });
  it("moves to the end of an edit that covers it", () => {
    expect(remapAnchor("abc def", "abc XYZ", { start: 5, end: 5 })).toEqual({ start: 7, end: 7 });
  });
  it("is unchanged when nothing changed", () => {
    expect(remapAnchor("same", "same", { start: 2, end: 3 })).toEqual({ start: 2, end: 3 });
  });
});
