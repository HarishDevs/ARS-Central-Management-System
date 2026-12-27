import { describe, expect, it } from "vitest";
import { effectiveLanguage, parseLanguageChoice, resolveAutoLanguage, VOICE_LANGUAGES } from "@/features/voice/languages";
import { voiceFieldKind, type FieldDescriptor } from "@/features/voice/eligibility";
import { invalidExclusionLines, parseExclusions, parsePrivacyMode } from "@/features/voice/config";

// v1.129.0 (D-803, D-805): languages, field eligibility and the central exclusions.
describe("languages", () => {
  it("offers exactly the owner's seven languages", () => {
    expect(VOICE_LANGUAGES.map((language) => language.code)).toEqual(["en-IN", "en-US", "ta-IN", "hi-IN", "te-IN", "ml-IN", "kn-IN"]);
  });
  it("Automatic picks from the browser's languages, best effort", () => {
    expect(resolveAutoLanguage(["ta-IN", "en-US"])).toBe("ta-IN");
    expect(resolveAutoLanguage(["en-GB"])).toBe("en-IN");
    expect(resolveAutoLanguage(["en-US"])).toBe("en-US");
    expect(resolveAutoLanguage(["en"])).toBe("en-IN");
    expect(resolveAutoLanguage(["hi"])).toBe("hi-IN");
    expect(resolveAutoLanguage(["fr-FR", "kn"])).toBe("kn-IN");
  });
  it("Automatic finds nothing for other languages (the selector is shown)", () => {
    expect(resolveAutoLanguage(["fr-FR", "de"])).toBeNull();
    expect(resolveAutoLanguage([])).toBeNull();
    expect(effectiveLanguage("auto", ["ja-JP"])).toBeNull();
  });
  it("a manual choice wins; anything unknown is Automatic", () => {
    expect(effectiveLanguage("ml-IN", ["en-US"])).toBe("ml-IN");
    expect(parseLanguageChoice("te-IN")).toBe("te-IN");
    expect(parseLanguageChoice("fr-FR")).toBe("auto");
    expect(parseLanguageChoice(null)).toBe("auto");
  });
});

const input = (extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ tag: "INPUT", type: "text", maxLength: -1, ...extra });

describe("eligibility", () => {
  it("supports text, search, textarea, contenteditable and rich text", () => {
    expect(voiceFieldKind(input())).toBe("input");
    expect(voiceFieldKind(input({ type: "search" }))).toBe("input");
    expect(voiceFieldKind({ tag: "TEXTAREA" })).toBe("textarea");
    expect(voiceFieldKind({ tag: "DIV", contentEditable: true })).toBe("contenteditable");
    expect(voiceFieldKind({ tag: "DIV", contentEditable: true, richText: true })).toBe("richtext");
  });
  it.each(["password", "hidden", "file", "date", "datetime-local", "time", "month", "week", "number", "range", "color", "checkbox", "radio", "email", "tel", "url", "submit", "button"])("excludes type=%s", (type) => {
    expect(voiceFieldKind(input({ type }))).toBeNull();
  });
  it("excludes select, OTP, secrets, numeric-only and short code boxes", () => {
    expect(voiceFieldKind({ tag: "SELECT" })).toBeNull();
    expect(voiceFieldKind(input({ autocomplete: "one-time-code" }))).toBeNull();
    expect(voiceFieldKind(input({ name: "otp" }))).toBeNull();
    expect(voiceFieldKind(input({ name: "otp_code" }))).toBeNull();
    expect(voiceFieldKind(input({ id: "new-password" }))).toBeNull();
    expect(voiceFieldKind(input({ name: "apiKey" }))).toBeNull();
    expect(voiceFieldKind(input({ inputMode: "decimal" }))).toBeNull();
    expect(voiceFieldKind(input({ inputMode: "numeric" }))).toBeNull();
    expect(voiceFieldKind(input({ pattern: "\\d*" }))).toBeNull();
    expect(voiceFieldKind(input({ maxLength: 6 }))).toBeNull();
    expect(voiceFieldKind(input({ role: "spinbutton" }))).toBeNull();
  });
  it("keeps ordinary names that only contain those letters", () => {
    expect(voiceFieldKind(input({ name: "description" }))).toBe("input");
    expect(voiceFieldKind(input({ name: "shipping_note" }))).toBe("input");
    expect(voiceFieldKind(input({ name: "compass" }))).toBe("input");
    expect(voiceFieldKind(input({ name: "topic" }))).toBe("input");
  });
  it("excludes read-only, disabled, opted-out and centrally excluded fields", () => {
    expect(voiceFieldKind(input({ readOnly: true }))).toBeNull();
    expect(voiceFieldKind(input({ disabled: true }))).toBeNull();
    expect(voiceFieldKind(input({ optedOut: true }))).toBeNull();
    expect(voiceFieldKind(input({ excluded: true }))).toBeNull();
    expect(voiceFieldKind({ tag: "TEXTAREA", readOnly: true })).toBeNull();
  });
});

describe("central config", () => {
  it("parses the privacy mode, defaulting to Automatic", () => {
    expect(parsePrivacyMode("ON_DEVICE_ONLY")).toBe("ON_DEVICE_ONLY");
    expect(parsePrivacyMode("anything")).toBe("AUTO");
    expect(parsePrivacyMode(null)).toBe("AUTO");
  });
  it("keeps valid exclusion lines once and rejects unsafe ones", () => {
    expect(parseExclusions("remarks\n#vendor-code\n\nremarks\n[data-testid='po']\n<script>")).toEqual(["remarks", "#vendor-code", "[data-testid='po']"]);
    expect(invalidExclusionLines("remarks\n<b>\n{x}")).toEqual([2, 3]);
    expect(invalidExclusionLines("")).toEqual([]);
  });
});
