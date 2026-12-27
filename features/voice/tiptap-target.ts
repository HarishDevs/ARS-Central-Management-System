import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import type { RichAnchor, RichTextVoiceTarget } from "@/features/voice/rich-registry";
import { spacedText } from "@/features/voice/insertion";

// v1.129.0 (D-806): the TipTap adapter. The anchor is the selection when
// dictation started, mapped through every later transaction (typing elsewhere
// moves it with the text); text goes in with insertContentAt as a plain text
// node, one editor transaction per final result, so Ctrl+Z undoes it and the
// editor's onUpdate sends the form its value. Focus is never taken.
interface TipTapAnchor extends RichAnchor {
  from: number;
  to: number;
}

export function tiptapVoiceTarget(editor: Editor): RichTextVoiceTarget {
  return {
    capture() {
      const { from, to } = editor.state.selection;
      const anchor: TipTapAnchor = {
        from,
        to,
        release: () => editor.off("transaction", follow),
      };
      function follow({ transaction }: { transaction: { mapping: { map: (position: number, assoc?: number) => number } } }) {
        anchor.from = transaction.mapping.map(anchor.from, -1);
        anchor.to = transaction.mapping.map(anchor.to, 1);
      }
      editor.on("transaction", follow);
      return anchor;
    },
    insert(raw, transcript) {
      const anchor = raw as TipTapAnchor;
      const size = editor.state.doc.content.size;
      const from = Math.min(Math.max(1, Math.min(anchor.from, anchor.to)), size);
      const to = Math.min(Math.max(from, Math.max(anchor.from, anchor.to)), size);
      const before = editor.state.doc.textBetween(Math.max(0, from - 2), from, "\n", " ");
      const after = editor.state.doc.textBetween(to, Math.min(size, to + 1), "\n", " ");
      // At the very start of the document there is no text before: capitalise.
      const text = spacedText(from <= 1 ? "" : before || "\n", after, transcript);
      if (!text) return { inserted: "" };
      // closeHistory: each phrase is its own undo step (the editor would otherwise group phrases spoken within half a second).
      editor
        .chain()
        .command(({ tr }) => {
          closeHistory(tr);
          return true;
        })
        .insertContentAt({ from, to }, { type: "text", text })
        .run();
      // The mapping (assoc 1) moved `to` after the new text: carry on from there.
      anchor.from = anchor.to;
      return { inserted: text };
    },
    alive: () => !editor.isDestroyed && editor.isEditable,
  };
}
