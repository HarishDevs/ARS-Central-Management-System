// v1.129.0 (D-805): which fields get the microphone. Every eligible field in
// every module is covered by one rule set here (the field inventory,
// docs/voice-dictation/FIELD-INVENTORY.md, lists them and their adapter).
//
// Supported: text inputs, search boxes, textareas, contenteditable boxes,
// the rich text editor (TipTap) and the form builder's text fields.
// Excluded (owner's spec): password, OTP, hidden, file, date and time
// pickers, numeric-only, selects, checkboxes, radios and other structured
// inputs (email, phone, web address, colour, range), read-only or disabled
// fields, anything inside [data-voice="off"], and the central exclusions
// (Admin → Set-up → Voice dictation).
export type VoiceFieldKind = "input" | "textarea" | "contenteditable" | "richtext";

export interface FieldDescriptor {
  tag: string; // upper case
  type?: string;
  inputMode?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  role?: string | null;
  readOnly?: boolean;
  disabled?: boolean;
  maxLength?: number; // -1 / undefined = none
  contentEditable?: boolean;
  richText?: boolean; // a registered rich text editor
  pattern?: string;
  optedOut?: boolean; // [data-voice="off"] on the field or a parent
  excluded?: boolean; // matches a central exclusion
}

const TEXT_TYPES = new Set(["", "text", "search"]);
const SECRET_NAME = /(password|passcode|passwd|passphrase|one[-_]?time|secret|token|api[-_]?key|captcha|(^|[^a-z])(pwd|otp|pin|cvv|cvc|mfa|2fa)([^a-z]|$))/i;
const SECRET_AUTOCOMPLETE = /(one-time-code|current-password|new-password|cc-|webauthn)/i;
const NUMERIC_MODES = new Set(["numeric", "decimal", "tel", "email", "url"]);
const DIGITS_ONLY_PATTERN = /^\^?(\\d|\[0-9\])[*+{]/;

// The kind of field, or null when it gets no microphone.
export function voiceFieldKind(field: FieldDescriptor): VoiceFieldKind | null {
  if (field.disabled || field.readOnly || field.optedOut || field.excluded) return null;
  if (SECRET_NAME.test(field.name ?? "") || SECRET_NAME.test(field.id ?? "")) return null;
  if (SECRET_AUTOCOMPLETE.test(field.autocomplete ?? "")) return null;
  if (field.inputMode && NUMERIC_MODES.has(field.inputMode.toLowerCase())) return null;
  if (field.tag === "INPUT") {
    if (!TEXT_TYPES.has((field.type ?? "text").toLowerCase())) return null;
    if (field.pattern && DIGITS_ONLY_PATTERN.test(field.pattern)) return null;
    // A code box (a few characters) is not for dictation.
    if (field.maxLength !== undefined && field.maxLength >= 0 && field.maxLength < 8) return null;
    if (field.role === "spinbutton" || field.role === "slider") return null;
    return "input";
  }
  if (field.tag === "TEXTAREA") return "textarea";
  if (field.richText) return "richtext";
  if (field.contentEditable) return "contenteditable";
  return null;
}

// ---- the browser side --------------------------------------------------------------------------
export function describeField(element: Element, excluded: readonly string[], richText: boolean): FieldDescriptor | null {
  if (!(element instanceof HTMLElement)) return null;
  const input = element instanceof HTMLInputElement ? element : null;
  const area = element instanceof HTMLTextAreaElement ? element : null;
  const editable = !input && !area && element.isContentEditable && element.getAttribute("contenteditable") !== null;
  if (!input && !area && !editable && !richText) return null;
  return {
    tag: element.tagName,
    type: input ? input.type : undefined,
    inputMode: element.inputMode || element.getAttribute("inputmode") || undefined,
    autocomplete: element.getAttribute("autocomplete") ?? undefined,
    name: element.getAttribute("name") ?? undefined,
    id: element.id || undefined,
    role: element.getAttribute("role"),
    readOnly: input?.readOnly ?? area?.readOnly ?? element.getAttribute("aria-readonly") === "true",
    disabled: input?.disabled ?? area?.disabled ?? element.getAttribute("aria-disabled") === "true",
    maxLength: input ? input.maxLength : area ? area.maxLength : undefined,
    contentEditable: editable,
    richText,
    pattern: input?.pattern || undefined,
    // Opted out, or a hidden helper box (e.g. a date picker's form value, aria-hidden).
    optedOut: element.closest('[data-voice="off"], [aria-hidden="true"], [inert]') !== null,
    excluded: matchesExclusion(element, excluded),
  };
}

export function matchesExclusion(element: Element, excluded: readonly string[]): boolean {
  const name = element.getAttribute("name");
  for (const rule of excluded) {
    if (name && rule === name) return true;
    if (element.id && rule === element.id) return true;
    try {
      if (element.matches(rule) || element.closest(rule)) return true;
    } catch {
      // not a selector: a field name only
    }
  }
  return false;
}
