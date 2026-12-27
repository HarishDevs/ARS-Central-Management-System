// v1.129.0 (D-806): rich text editors register here, so dictation goes in
// through the editor's own commands (undo, marks, mentions and the form's
// hidden value all keep working), never by editing its DOM. The TipTap
// editor (features/ui/rich/TipTapEditor.tsx) registers its root element.
export interface RichAnchor {
  release(): void;
}

export interface RichTextVoiceTarget {
  // The cursor (or selection) now, kept in step with every later change.
  capture(): RichAnchor;
  // Insert at the anchor; afterwards the anchor sits after the inserted text.
  insert(anchor: RichAnchor, text: string): { inserted: string };
  alive(): boolean;
}

const targets = new WeakMap<Element, RichTextVoiceTarget>();

export function registerRichText(root: Element, target: RichTextVoiceTarget): () => void {
  targets.set(root, target);
  root.setAttribute("data-voice-rich", "");
  return () => {
    if (targets.get(root) === target) targets.delete(root);
    root.removeAttribute("data-voice-rich");
  };
}

export function richTextTarget(element: Element | null): { root: HTMLElement; target: RichTextVoiceTarget } | null {
  const root = element?.closest("[data-voice-rich]");
  if (!(root instanceof HTMLElement)) return null;
  const target = targets.get(root);
  return target ? { root, target } : null;
}
