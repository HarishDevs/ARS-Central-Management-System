// v1.129.0 (D-806): how dictated text gets into each kind of field. Each
// adapter captures the cursor when dictation starts (the anchor), inserts
// final text there and moves the anchor after it, so text never lands in
// another field or twice. Focus is never moved to the field.
//
// - input / textarea: when the field still has focus, the browser's own
//   "insertText" edit (one undo step, the normal input event); otherwise the
//   native value setter plus an input event, which React's controlled and
//   uncontrolled fields both pick up (onChange runs as if typed).
// - contenteditable: the same "insertText" when focused, else a text node at
//   a live Range plus an input event.
// - rich text (TipTap): the editor's own commands (rich-registry.ts).
import { insertAt, remapAnchor, spacedText, type TextAnchor } from "@/features/voice/insertion";
import { richTextTarget, type RichAnchor } from "@/features/voice/rich-registry";
import type { VoiceFieldKind } from "@/features/voice/eligibility";

export interface InsertOutcome {
  inserted: string;
  truncated: boolean;
}

export interface VoiceAdapter {
  kind: VoiceFieldKind;
  element: HTMLElement;
  insert(text: string): InsertOutcome;
  alive(): boolean;
  release(): void;
}

function connectedAndEditable(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
  if (element.getAttribute("aria-disabled") === "true" || element.getAttribute("aria-readonly") === "true") return false;
  return element.isContentEditable;
}

function execInsert(text: string): boolean {
  try {
    // Deprecated in name only: still the one way to edit a field with the browser's undo history.
    return document.execCommand("insertText", false, text);
  } catch {
    return false;
  }
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter) setter.call(element, value);
  else element.value = value;
}

export function textControlAdapter(element: HTMLInputElement | HTMLTextAreaElement): VoiceAdapter {
  let anchor: TextAnchor = { start: element.selectionStart ?? element.value.length, end: element.selectionEnd ?? element.value.length };
  let known = element.value;
  return {
    kind: element instanceof HTMLTextAreaElement ? "textarea" : "input",
    element,
    insert(transcript) {
      anchor = remapAnchor(known, element.value, anchor);
      const max = element.maxLength >= 0 ? element.maxLength : undefined;
      const plan = insertAt(element.value, anchor, transcript, max);
      if (!plan.inserted) {
        known = element.value;
        return { inserted: "", truncated: plan.truncated };
      }
      let done = false;
      if (document.activeElement === element) {
        element.setSelectionRange(Math.min(anchor.start, anchor.end), Math.max(anchor.start, anchor.end));
        done = execInsert(plan.inserted) && element.value === plan.value;
      }
      if (!done) {
        setNativeValue(element, plan.value);
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: plan.inserted }));
        if (document.activeElement === element) element.setSelectionRange(plan.caret, plan.caret);
      }
      anchor = { start: plan.caret, end: plan.caret };
      known = element.value;
      return { inserted: plan.inserted, truncated: plan.truncated };
    },
    alive: () => connectedAndEditable(element),
    release: () => undefined,
  };
}

export function contentEditableAdapter(element: HTMLElement): VoiceAdapter {
  const selection = window.getSelection();
  let range: Range;
  if (selection && selection.rangeCount > 0 && element.contains(selection.getRangeAt(0).commonAncestorContainer)) range = selection.getRangeAt(0).cloneRange();
  else {
    range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
  }
  const textBefore = () => {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString();
  };
  const textAfter = () => {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    probe.setStart(range.endContainer, range.endOffset);
    return probe.toString();
  };
  return {
    kind: "contenteditable",
    element,
    insert(transcript) {
      const text = spacedText(textBefore(), textAfter(), transcript);
      if (!text) return { inserted: "", truncated: false };
      let done = false;
      if (document.activeElement === element && selection) {
        selection.removeAllRanges();
        selection.addRange(range);
        done = execInsert(text);
        if (done && selection.rangeCount > 0) range = selection.getRangeAt(0).cloneRange();
      }
      if (!done) {
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      }
      return { inserted: text, truncated: false };
    },
    alive: () => connectedAndEditable(element),
    release: () => undefined,
  };
}

export function richTextAdapter(element: HTMLElement): VoiceAdapter | null {
  const found = richTextTarget(element);
  if (!found) return null;
  const anchor: RichAnchor = found.target.capture();
  return {
    kind: "richtext",
    element: found.root,
    insert(transcript) {
      return { ...found.target.insert(anchor, transcript), truncated: false };
    },
    alive: () => found.root.isConnected && found.target.alive(),
    release: () => anchor.release(),
  };
}

export function adapterFor(element: HTMLElement, kind: VoiceFieldKind): VoiceAdapter | null {
  if (kind === "richtext") return richTextAdapter(element);
  if (kind === "contenteditable") return contentEditableAdapter(element);
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return textControlAdapter(element);
  return null;
}
