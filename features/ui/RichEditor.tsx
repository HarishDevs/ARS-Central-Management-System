"use client";

import { useEffect, useId, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { legacyToHtml } from "@/features/ui/rich/legacy-html";
import type { RichSend, RichVariant } from "@/features/ui/rich/TipTapEditor";

// v1.52.2 (owner: "change all the comment section as a formattable like mail
// body, all formatting options"): a comment box you format as you type.
// v1.114.0 (owner, 7 Dec 2026: "wherever long text is used it should show all
// the formatting options while editing"): the box is now the full editor
// (features/ui/rich/TipTapEditor.tsx, TipTap / ProseMirror, loaded on demand).
// What it sends (hidden input `name`): plain text exactly as before when
// nothing is formatted (mentions as their tokens), otherwise the editor's
// HTML, which the server sanitises on save (lib/richtext/field.ts) and
// RichText sanitises again when it is shown. `serialize` below is the older
// editor's converter, kept for its tests.
export interface MentionPerson {
  id: number;
  label: string; // "Name - Code"
  detail?: string; // department
  name?: string; // plain name for the visible @Name
  token?: string; // what is saved, e.g. "@[Name](user:5)" or "@CODE"
}

const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s"'<>]{1,500}$/i;

// ---- the editor's content → the app's formatting text ----------------------------------
// v1.54.7: marks are tracked per run of text, so bold switched off inside bold
// (the browser writes <b>…<span style="font-weight:normal">…</span></b>) and
// marks inside marks (bold + italic) come out right; the format nests.
type MarkKey = "b" | "i" | "u" | "s";
type Marks = Record<MarkKey, boolean>;
type Run = { text: string; marks: Marks };
const MARK_ORDER: { key: MarkKey; mark: string }[] = [
  { key: "b", mark: "**" },
  { key: "i", mark: "_" },
  { key: "u", mark: "++" },
  { key: "s", mark: "~~" },
];
function collect(node: Node, marks: Marks, out: Run[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    out.push({ text: (node.textContent ?? "").replace(/\u00a0/g, " "), marks });
    return;
  }
  if (!(node instanceof HTMLElement)) return;
  if (node.dataset.mention) {
    out.push({ text: node.dataset.mention, marks });
    return;
  }
  const tag = node.tagName;
  if (tag === "BR") {
    out.push({ text: "\n", marks });
    return;
  }
  if (tag === "CODE") {
    const text = node.textContent ?? "";
    if (text.trim()) out.push({ text: `\`${text}\``, marks });
    return;
  }
  if (tag === "A") {
    const href = node.getAttribute("href") ?? "";
    const text = (node.textContent ?? "").replace(/[[\]\n]/g, " ").trim();
    if (text) out.push({ text: SAFE_HREF.test(href) ? `[${text}](${href})` : text, marks });
    return;
  }
  const style = node.style;
  const weight = style.fontWeight;
  const next: Marks = {
    b: tag === "B" || tag === "STRONG" || weight === "bold" || Number(weight) >= 600 ? true : weight === "normal" || (Number(weight) > 0 && Number(weight) < 600) ? false : marks.b,
    i: tag === "I" || tag === "EM" || style.fontStyle === "italic" ? true : style.fontStyle === "normal" ? false : marks.i,
    u: tag === "U" || style.textDecoration.includes("underline") ? true : marks.u,
    s: tag === "S" || tag === "STRIKE" || tag === "DEL" || style.textDecoration.includes("line-through") ? true : marks.s,
  };
  for (const child of node.childNodes) collect(child, next, out);
}
function render(runs: Run[], depth = 0): string {
  const step = MARK_ORDER[depth];
  if (!step) return runs.map((run) => run.text).join("");
  let result = "";
  let index = 0;
  while (index < runs.length) {
    const on = runs[index]!.marks[step.key];
    let stop = index;
    while (stop < runs.length && runs[stop]!.marks[step.key] === on) stop += 1;
    const inner = render(runs.slice(index, stop), depth + 1);
    result += on ? wrap(step.mark, inner) : inner;
    index = stop;
  }
  return result;
}
const NO_MARKS: Marks = { b: false, i: false, u: false, s: false };
function inline(node: Node): string {
  const runs: Run[] = [];
  collect(node, NO_MARKS, runs);
  return render(runs);
}
function wrap(mark: string, text: string): string {
  const core = text.trim();
  if (!core || core.includes("\n")) return text;
  const lead = text.slice(0, text.indexOf(core));
  const tail = text.slice(text.indexOf(core) + core.length);
  return `${lead}${mark}${core}${mark}${tail}`;
}
const BLOCKS = new Set(["DIV", "P", "UL", "OL", "LI", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "PRE"]);
export function serialize(root: HTMLElement): string {
  const lines: string[] = [];
  let current = "";
  const flush = () => {
    lines.push(current);
    current = "";
  };
  const walk = (node: Node) => {
    if (node instanceof HTMLElement && BLOCKS.has(node.tagName)) {
      if (current) flush();
      const tag = node.tagName;
      if (tag === "UL" || tag === "OL") {
        let index = 0;
        for (const child of node.childNodes) {
          if (child instanceof HTMLElement && child.tagName === "LI") {
            index += 1;
            const mark = tag === "UL" ? "- " : `${index}. `;
            const text = inline(child).split("\n").filter(Boolean).join(" ");
            lines.push(`${mark}${text}`);
          }
        }
        return;
      }
      const lead = tag === "BLOCKQUOTE" ? "> " : /^H[1-4]$/.test(tag) ? "# " : "";
      const text = inline(node);
      for (const line of text.split("\n")) lines.push(`${lead}${line}`);
      return;
    }
    if (node instanceof HTMLElement && node.tagName === "BR") {
      flush();
      return;
    }
    current += inline(node);
  };
  for (const child of root.childNodes) walk(child);
  if (current) flush();
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  return lines.join("\n");
}


// v1.116.0: the box's Attach button opens the host's own file picker (found by
// a CSS selector), brought into view first so the chosen files show.
export function openFilePicker(selector: string): () => void {
  return () => {
    const input = document.querySelector<HTMLInputElement>(selector);
    input?.scrollIntoView({ block: "center" });
    input?.click();
  };
}

const TipTapEditor = dynamic(() => import("@/features/ui/rich/TipTapEditor"), {
  ssr: false,
  loading: () => <div aria-hidden="true" className="animate-pulse rounded-b-lg bg-surface-muted/40" style={{ minHeight: 120 }} data-testid="rich-editor-loading" />,
});

export function RichEditor({
  name,
  id,
  label,
  placeholder,
  initialText = "",
  people = [],
  mentionToken = (person) => person.token ?? `@[${(person.name ?? person.label).replace(/[\]\n]/g, "")}](user:${person.id})`,
  minHeight = 96,
  autoFocus = false,
  maxLength = 4000,
  onText,
  onPasteFiles,
  ariaInvalid,
  ariaDescribedBy,
  ariaRequired,
  testId,
  toolbarOnFocus = false,
  variant = "field",
  onAttach,
  attachLabel,
  send,
}: {
  name: string;
  id?: string;
  label: string; // the accessible name
  placeholder?: string;
  initialText?: string;
  people?: MentionPerson[];
  mentionToken?: (person: MentionPerson) => string;
  minHeight?: number;
  autoFocus?: boolean;
  maxLength?: number; // the words (plain-text length); formatting does not count
  onText?: (text: string) => void;
  onPasteFiles?: (files: File[]) => void; // v1.54.7: pasted files (e.g. an image) go here instead of the text
  ariaInvalid?: boolean; // v1.54.7: a form field's state (required and empty, or refused)
  ariaDescribedBy?: string;
  ariaRequired?: boolean;
  testId?: string;
  // v1.114.1: a small box pinned in a narrow place (the task pane's comment
  // box) shows its toolbar once you click into it, so it doesn't take the
  // pane or sit half under the pane's pop-ups (globals.css [data-toolbar=focus]).
  toolbarOnFocus?: boolean;
  // v1.116.0 (owner's three mockups, D-683): "composer" (A) for inline
  // comments, "field" (B, the default) for long-text form fields,
  // "discussion" (C) for the approval Discussion. `send` puts the Send button
  // in the box (A / C; Enter sends, Shift+Enter is a new line); `onAttach`
  // opens the host's own attachment picker (no button without one).
  variant?: RichVariant;
  onAttach?: () => void;
  attachLabel?: string;
  send?: RichSend;
}) {
  const auto = useId();
  const editorId = id ?? `${auto}-editor`;
  const hidden = useRef<HTMLInputElement>(null);
  const [initial] = useState(() => legacyToHtml(initialText));
  // A form reset (after a successful send) empties the box: a new editor.
  const [generation, setGeneration] = useState(0);
  const [value, setValue] = useState(initialText);
  // toolbarOnFocus: hidden until the box is first focused, then kept (hiding it again on blur would move
  // the buttons below it under the pointer); a new box after a send or an action starts compact again.
  const [active, setActive] = useState(!toolbarOnFocus);
  const mentions = people.length > 0;
  const shown =
    placeholder ||
    (variant === "composer" ? (mentions ? "Write a comment or use @ to mention someone..." : "Write a comment...") : variant === "discussion" ? (mentions ? "Add a comment or @mention someone..." : "Add a comment...") : variant === "reason" ? "Enter a reason..." : `Enter ${label.replace(/[:?(].*$/, "").split("/").pop()!.trim().toLowerCase()} here...`);

  useEffect(() => {
    const form = hidden.current?.form;
    if (!form) return;
    const reset = () =>
      window.setTimeout(() => {
        setValue("");
        if (hidden.current) hidden.current.value = "";
        setGeneration((count) => count + 1);
      }, 0);
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);

  return (
    <div className={`rt-card border border-line bg-surface focus-within:border-primary-600 ${variant === "reason" ? "rounded-lg focus-within:ring-1 focus-within:ring-primary-600" : variant === "field" ? "rounded-lg" : "rounded-xl"}`} data-testid={testId ?? "rich-editor"} data-variant={variant} data-toolbar={active ? undefined : "focus"} onFocus={active ? undefined : () => setActive(true)} data-value-kind={value.startsWith("<") ? "html" : "plain"}>
      <input ref={hidden} type="hidden" name={name} value={value} readOnly />
      <TipTapEditor
        key={generation}
        editorId={editorId}
        label={label}
        placeholder={shown}
        initialHtml={generation === 0 ? initial : ""}
        people={people}
        mentionToken={mentionToken}
        minHeight={minHeight}
        autoFocus={autoFocus || generation > 0 ? autoFocus : false}
        maxLength={maxLength}
        onPasteFiles={onPasteFiles}
        submit={() => hidden.current?.form?.requestSubmit()}
        ariaInvalid={ariaInvalid}
        ariaDescribedBy={ariaDescribedBy}
        ariaRequired={ariaRequired}
        variant={variant}
        onAttach={onAttach}
        attachLabel={attachLabel}
        send={send}
        onValue={(next) => {
          setValue(next);
          if (hidden.current) hidden.current.value = next;
          onText?.(next);
        }}
      />
    </div>
  );
}
