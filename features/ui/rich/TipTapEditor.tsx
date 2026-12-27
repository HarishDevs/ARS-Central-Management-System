"use client";

import { formatDateTime } from "@/lib/format/date";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { registerRichText } from "@/features/voice/rich-registry";
import { tiptapVoiceTarget } from "@/features/voice/tiptap-target";
import { Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { BackgroundColor, Color, FontFamily, FontSize, TextStyle } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import { stripAppDefaultStylesInDom } from "@/lib/richtext/app-styles";
import TextAlign from "@tiptap/extension-text-align";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableRow } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowLeft, AtSign, Baseline, Bold, CalendarClock, CaseSensitive, ChevronDown, ChevronRight, ClipboardPaste, Code2, Eye, Highlighter, Image as ImageIcon, Indent, Italic, LayoutTemplate, Link2, List, ListChecks, ListOrdered, Minus, MoreHorizontal, Omega, Outdent, Paintbrush, Paperclip, Quote, Redo2, RemoveFormatting, SendHorizontal, Smile, Strikethrough, Subscript as SubIcon, Superscript as SupIcon, Table as TableIcon, Underline, Undo2,
} from "lucide-react";
import { ParagraphFormat, RichImage, StyledBulletList, StyledCell, StyledHeader, StyledOrderedList, StyledRule, StyledTable, TokenMention } from "@/features/ui/rich/extensions";
import { convertCase, editorValue, type CaseMode, type DocNode } from "@/features/ui/rich/serialize";
import { RICH_TEMPLATES } from "@/features/ui/rich/templates";
import { EMOJI } from "@/features/ui/rich/emoji";
import { RichText } from "@/features/work/RichText";
import type { MentionPerson } from "@/features/ui/RichEditor";

// v1.116.0 (owner, 8 Dec 2026: "redesign the tabs like this", three mockups):
// the editor's chrome comes in three looks; every formatting option is kept,
// the less used ones behind the "More formatting" (⋯) menu.
//   composer   (A) inline comments: Undo Redo | B I U lists … ⋯; footer Attach @ Emoji, "Enter to send" and a round Send
//   field      (B) long-text form fields: Undo Redo | B I U lists Align ⋯; chips Normal / font / size / line spacing; footer Attach Image Table Link, "Rich text enabled"
//   discussion (C) the approval Discussion: B I U list ⋯; footer Attach @ Emoji and a square Send
//   reason     (D, v1.117.0) an action's reason in a reason card: Undo Redo | B I U | lists | ⋯ (boxed); footer Emoji and "n / max"
export type RichVariant = "composer" | "field" | "discussion" | "reason";
export interface RichSend {
  label: string; // the Send button's accessible name (the host's old button text, e.g. "Post comment")
  pending?: boolean;
  testId?: string;
}

// v1.114.0 (owner, 7 Dec 2026): the full formatting editor for every long
// text (descriptions, comments, remarks, MOM, answers). TipTap / ProseMirror
// (MIT) with its free extensions only. Loaded on demand by RichEditor, so
// pages without a long-text box do not carry it. Everything it writes is
// sanitised again by the server on save and by RichText on view.
export interface TipTapEditorProps {
  editorId: string;
  label: string;
  placeholder: string;
  initialHtml: string;
  people: MentionPerson[];
  mentionToken: (person: MentionPerson) => string;
  minHeight: number;
  autoFocus: boolean;
  maxLength: number;
  onValue: (value: string) => void;
  onPasteFiles?: (files: File[]) => void;
  submit: () => void;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  ariaRequired?: boolean;
  variant: RichVariant;
  onAttach?: () => void; // the host's own attachment flow; no button without one
  attachLabel?: string;
  send?: RichSend; // composer / discussion: a Send button, and Enter sends (Shift+Enter: a new line)
}

export const FONTS = [
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Calibri", value: "Calibri, Carlito, sans-serif" },
  { label: "Aptos", value: "Aptos, Calibri, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Tahoma", value: "Tahoma, Verdana, sans-serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Trebuchet MS", value: "'Trebuchet MS', Helvetica, sans-serif" },
];
export const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 48, 54, 60, 66, 72];
const PALETTE = [
  "#000000", "#434343", "#666666", "#999999", "#cccccc", "#ffffff",
  "#c62828", "#e65100", "#f9a825", "#2e7d32", "#00838f", "#1565c0",
  "#6a1b9a", "#ad1457", "#4e342e", "#1b5e20", "#0d47a1", "#283593",
  "#ffcdd2", "#ffe0b2", "#fff9c4", "#c8e6c9", "#b2ebf2", "#bbdefb",
  "#e1bee7", "#f8bbd0", "#d7ccc8", "#f1f8e9", "#e3f2fd", "#ede7f6",
];
const SPECIAL = ["©", "®", "™", "₹", "€", "£", "$", "°", "±", "×", "÷", "≤", "≥", "≠", "≈", "∞", "→", "←", "↑", "↓", "✓", "✗", "•", "…", "§", "¶", "µ", "½", "¼", "¾", "²", "³", "α", "β", "Δ", "Ω"];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_LINK = /^(?:https?:\/\/[^\s<>"']+|mailto:[^\s<>"']+)$/i;

// ---- small parts ---------------------------------------------------------------------------
function Btn({ label, active, disabled, onRun, children, testId }: { label: string; active?: boolean; disabled?: boolean; onRun: () => void; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      disabled={disabled}
      data-testid={testId}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onRun}
      className={`grid h-8 min-w-8 place-items-center rounded-md px-1 disabled:opacity-40 ${active ? "bg-primary-50 text-primary-700" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

function Pop({ label, icon, children, align = "left", side = "down", chip, testId }: { label: string; icon?: ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; side?: "down" | "up"; chip?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", outside);
    box.current?.addEventListener("keydown", escape);
    const current = box.current;
    return () => {
      document.removeEventListener("mousedown", outside);
      current?.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        title={label}
        aria-label={chip ? `${label}: ${chip}` : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        className={
          chip
            ? `flex h-7 max-w-[10rem] items-center gap-1 rounded-full border px-3 text-caption ${open ? "border-primary-600 bg-surface-muted text-ink" : "border-line text-ink-muted hover:bg-surface-muted hover:text-ink"}`
            : `flex h-8 min-w-8 items-center justify-center gap-0.5 rounded-md px-1 ${open ? "bg-surface-muted text-ink" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`
        }
      >
        {chip ? <span className="truncate">{chip}</span> : icon}
        {(chip || side === "down") && <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0" />}
      </button>
      {open && (
        <div role="dialog" aria-label={label} className={`pop-in popover-surface absolute z-popover w-max max-w-[min(22rem,90vw)] p-2 ${side === "up" ? "bottom-full mb-1" : "top-full mt-1"} ${align === "right" ? "right-0" : "left-0"}`}>
          {children(() => {
            setOpen(false);
            trigger.current?.focus();
          })}
        </div>
      )}
    </div>
  );
}

// A list of choices (paragraph style, font, size, spacing): the current one is pressed.
function OptionList({ options, current, onPick, label }: { options: { value: string; text: string; style?: CSSProperties }[]; current: string; onPick: (value: string) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex max-h-[50vh] min-w-[10rem] flex-col overflow-y-auto text-label">
      {options.map((option) => (
        <button
          key={option.value || "default"}
          type="button"
          aria-pressed={option.value === current}
          className={`flex min-h-8 items-center rounded px-2 text-left hover:bg-surface-muted ${option.value === current ? "bg-primary-50 text-primary-700" : ""}`}
          style={option.style}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(option.value)}
        >
          {option.text}
        </button>
      ))}
    </div>
  );
}

// "More formatting" (⋯): a real menu (arrow keys, Home / End, Escape); an
// item with a panel ("…") opens it in the same pop-up, with Back.
export interface MoreItem {
  key: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  run?: () => void;
  panel?: (close: () => void) => ReactNode;
}
function MoreMenu({ items, boxed = false }: { items: MoreItem[]; boxed?: boolean }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const [up, setUp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Opens upward when the box sits low on the screen (the phone's comment dock, a box at the bottom).
  const show = () => {
    const rect = trigger.current?.getBoundingClientRect();
    setUp(Boolean(rect && window.innerHeight - rect.bottom < 320 && rect.top > window.innerHeight - rect.bottom));
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    setView(null);
    if (refocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) {
        setOpen(false);
        setView(null);
      }
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  useEffect(() => {
    if (open && !view) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, view]);
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (view) setView(null);
      else close();
      return;
    }
    if (view || !menu.current) return;
    if (event.key === "Tab") {
      close(false);
      return;
    }
    const list = [...menu.current.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(list.length - 1);
  };
  const current = items.find((item) => item.key === view);
  return (
    <div ref={box} className="relative ml-auto" onKeyDown={keys}>
      <button
        ref={trigger}
        type="button"
        title="More formatting"
        aria-label="More formatting"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="rt-more"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            show();
          }
        }}
        className={`grid h-8 w-8 place-items-center rounded-md ${boxed ? "border border-line" : ""} ${open ? "bg-surface-muted text-ink" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
      >
        <MoreHorizontal aria-hidden="true" className={icon} />
      </button>
      {open && !current && (
        <div ref={menu} role="menu" aria-label="More formatting" className={`pop-in popover-surface absolute right-0 z-popover max-h-[min(60vh,28rem)] w-60 overflow-y-auto p-1 ${up ? "bottom-full mb-1" : "top-full mt-1"}`} data-testid="rt-more-menu">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-haspopup={item.panel ? "dialog" : undefined}
              className={`flex min-h-8 w-full items-center gap-2 rounded px-2 text-left text-label hover:bg-surface-muted focus:bg-surface-muted focus:outline-none ${item.active ? "text-primary-700" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (item.panel) setView(item.key);
                else {
                  item.run?.();
                  close(false);
                }
              }}
            >
              <span aria-hidden="true" className="grid w-4 place-items-center text-ink-muted">
                {item.icon}
              </span>
              <span className="flex-1">
                {item.label}
                {item.active && <span className="sr-only"> (on)</span>}
              </span>
              {item.panel && <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-faint" />}
            </button>
          ))}
        </div>
      )}
      {open && current?.panel && (
        <div role="dialog" aria-label={current.label} className={`pop-in popover-surface absolute right-0 z-popover max-h-[min(60vh,28rem)] w-max max-w-[min(22rem,90vw)] overflow-y-auto p-2 ${up ? "bottom-full mb-1" : "top-full mt-1"}`} data-testid="rt-more-panel">
          <button type="button" className="mb-1 flex min-h-8 items-center gap-1 rounded px-1 text-caption text-ink-muted hover:bg-surface-muted hover:text-ink" onMouseDown={(event) => event.preventDefault()} onClick={() => setView(null)} autoFocus>
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> Back
          </button>
          {current.panel(() => close())}
        </div>
      )}
    </div>
  );
}

function ColourGrid({ onPick, onClear, clearLabel }: { onPick: (colour: string) => void; onClear: () => void; clearLabel: string }) {
  const [custom, setCustom] = useState("#");
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-6 gap-1">
        {PALETTE.map((colour) => (
          <button key={colour} type="button" title={colour} aria-label={`Colour ${colour}`} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(colour)} className="h-6 w-6 rounded border border-line" style={{ backgroundColor: colour }} />
        ))}
      </div>
      <div className="flex items-center gap-1">
        <label className="sr-only" htmlFor="rt-hex">
          Custom colour (HEX)
        </label>
        <input id="rt-hex" value={custom} maxLength={7} onChange={(event) => setCustom(event.target.value)} className="field-input field-compact w-24 py-0 font-mono text-caption" placeholder="#1a2b3c" aria-label="Custom colour (HEX)" />
        <button type="button" className="btn-secondary btn-compact" disabled={!HEX.test(custom)} onClick={() => onPick(custom)}>
          Apply
        </button>
        <button type="button" className="btn-ghost btn-compact" onClick={onClear}>
          {clearLabel}
        </button>
      </div>
    </div>
  );
}

const sep = <span aria-hidden="true" className="mx-0.5 h-5 w-px self-center bg-line" />;
const icon = "h-4 w-4";

// The table the cursor is in: set the same attributes on every cell.
function setAllCells(editor: Editor, attrs: Record<string, unknown>) {
  const { state } = editor;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name !== "table") continue;
    const start = $from.before(depth);
    const tr = state.tr;
    node.descendants((child, pos) => {
      if (child.type.name === "tableCell" || child.type.name === "tableHeader") {
        tr.setNodeMarkup(start + 1 + pos, undefined, { ...child.attrs, ...attrs });
        return false;
      }
      return true;
    });
    editor.view.dispatch(tr);
    return;
  }
}

function changeCase(editor: Editor, mode: CaseMode) {
  const { state } = editor;
  const { from, to, empty } = state.selection;
  if (empty) return;
  const tr = state.tr;
  let first = true;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.text.length);
    const piece = node.text.slice(start - pos, end - pos);
    const next = convertCase(piece, mode, first);
    first = false;
    if (next !== piece) tr.replaceWith(start, end, state.schema.text(next, node.marks));
  });
  editor.view.dispatch(tr);
}

function nowText(): string {
  return formatDateTime(new Date());
}

async function uploadImage(file: File): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api/rich-images", { method: "POST", body, credentials: "same-origin" });
  const json = (await response.json().catch(() => null)) as { ok?: boolean; data?: { src?: string }; error?: { message?: string } } | null;
  if (!response.ok || !json?.data?.src) throw new Error(json?.error?.message ?? "The picture could not be added.");
  return json.data.src;
}

// ---- the editor -----------------------------------------------------------------------------
export default function TipTapEditor(props: TipTapEditorProps) {
  const { editorId, label, placeholder, initialHtml, people, mentionToken, minHeight, autoFocus, maxLength, onValue, onPasteFiles, submit, ariaInvalid, ariaDescribedBy, ariaRequired, variant, onAttach, attachLabel = "Attach files", send } = props;
  // A and C with a Send button: Enter sends, Shift+Enter is a new line (v1.116.0).
  const enterSends = Boolean(send) && variant !== "field";
  const enterSendsRef = useRef(enterSends);
  enterSendsRef.current = enterSends;
  const [status, setStatus] = useState("");
  const [mention, setMention] = useState<{ items: MentionPerson[]; active: number; command: (person: MentionPerson) => void } | null>(null);
  const mentionRef = useRef(mention);
  mentionRef.current = mention;
  const peopleRef = useRef(people);
  peopleRef.current = people;
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const pasteRef = useRef(onPasteFiles);
  pasteRef.current = onPasteFiles;
  const painter = useRef<{ name: string; attrs: Record<string, unknown> }[] | null>(null);
  const [painting, setPainting] = useState(false);

  const insertPictures = async (editor: Editor, files: File[]) => {
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        setStatus(`${file.name}: use a PNG, JPG or WEBP picture.`);
        continue;
      }
      setStatus(`Adding ${file.name}…`);
      try {
        const src = await uploadImage(file);
        editor.chain().focus().setImage({ src, alt: file.name.replace(/\.[^.]+$/, "") }).run();
        setStatus("");
      } catch (error) {
        setStatus((error as Error).message);
      }
    }
  };

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    autofocus: autoFocus ? "end" : false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        bulletList: false,
        orderedList: false,
        horizontalRule: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          defaultProtocol: "https",
          protocols: ["http", "https", "mailto"],
          isAllowedUri: (url: string) => SAFE_LINK.test(url),
          HTMLAttributes: { target: "_blank", rel: "noopener noreferrer nofollow" },
        },
      }),
      StyledBulletList,
      StyledOrderedList,
      StyledRule,
      TextStyle,
      Color,
      BackgroundColor,
      FontFamily,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Subscript,
      Superscript,
      ParagraphFormat,
      TaskList,
      TaskItem.configure({ nested: true }),
      StyledTable.configure({ resizable: true, HTMLAttributes: {} }),
      TableRow,
      StyledHeader,
      StyledCell,
      RichImage,
      CharacterCount.configure({ limit: maxLength }),
      Placeholder.configure({ placeholder: variant === "discussion" ? "" : placeholder }),
      TokenMention.configure({
        renderText: ({ node }) => `@${node.attrs.label ?? node.attrs.id}`,
        suggestion: {
          char: "@",
          allowSpaces: true,
          items: ({ query }: { query: string }) => {
            const words = query.toLowerCase().split(/\s+/).filter(Boolean);
            return peopleRef.current.filter((person) => words.every((word) => `${person.label} ${person.detail ?? ""}`.toLowerCase().includes(word))).slice(0, 8);
          },
          command: ({ editor: target, range, props: picked }) => {
            target.chain().focus().insertContentAt(range, [{ type: "mention", attrs: picked as unknown as Record<string, unknown> }, { type: "text", text: " " }]).run();
          },
          render: () => ({
            onStart: (suggestion: SuggestionProps<MentionPerson>) => {
              if (!peopleRef.current.length) return;
              setMention({ items: suggestion.items, active: 0, command: (person) => suggestion.command({ id: String(person.id), label: person.name ?? person.label, token: mentionToken(person) }) });
            },
            onUpdate: (suggestion: SuggestionProps<MentionPerson>) => {
              if (!peopleRef.current.length) return;
              setMention({ items: suggestion.items, active: 0, command: (person) => suggestion.command({ id: String(person.id), label: person.name ?? person.label, token: mentionToken(person) }) });
            },
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              const current = mentionRef.current;
              if (!current || !current.items.length) return false;
              if (event.key === "ArrowDown") {
                setMention({ ...current, active: Math.min(current.active + 1, current.items.length - 1) });
                return true;
              }
              if (event.key === "ArrowUp") {
                setMention({ ...current, active: Math.max(current.active - 1, 0) });
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                current.command(current.items[current.active]!);
                return true;
              }
              if (event.key === "Escape") {
                setMention(null);
                return true;
              }
              return false;
            },
            onExit: () => setMention(null),
          }),
        },
      }),
      Extension.create({
        name: "submitShortcut",
        // Before the lists' and the hard break's own keys; an open mention list keeps Enter for picking.
        priority: 1000,
        addKeyboardShortcuts: () => ({
          "Mod-Enter": () => {
            submitRef.current();
            return true;
          },
          Enter: ({ editor: current }) => {
            if (!enterSendsRef.current || mentionRef.current?.items.length) return false;
            if (!current.isEmpty) submitRef.current();
            return true;
          },
          "Shift-Enter": ({ editor: current }) => {
            if (!enterSendsRef.current || mentionRef.current?.items.length) return false;
            // A new line as Enter makes in a field: the next list item, or a new paragraph.
            return current.commands.first(({ commands }) => [() => commands.splitListItem("listItem"), () => commands.splitListItem("taskItem"), () => commands.splitBlock()]);
          },
        }),
      }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        id: editorId,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        ...(ariaInvalid ? { "aria-invalid": "true" } : {}),
        ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
        ...(ariaRequired ? { "aria-required": "true" } : {}),
        ...(variant === "discussion" && placeholder ? { "aria-placeholder": placeholder } : {}),
        "aria-keyshortcuts": enterSends ? "Enter Control+Enter" : "Control+Enter",
        spellcheck: "true",
        class: "rt-content max-h-[60vh] overflow-y-auto px-3 py-2 text-body",
        style: `min-height: ${minHeight}px`,
      },
      // Escape belongs to the window around the box (a dialog or drawer
      // closes) unless the mention list is open: the editor never takes it.
      handleDOMEvents: {
        keydown: (_view, event) => event.key === "Escape" && !mentionRef.current,
      },
      // v1.118.0 (D-691): text copied out of ARS-CMS brings the app's font,
      // ink colour and white background as inline styles; they are dropped on
      // paste (a colour picked from the toolbar is never touched).
      transformPastedHTML: (html) => {
        if (typeof DOMParser === "undefined" || !html.includes("style")) return html;
        const parsed = new DOMParser().parseFromString(html, "text/html");
        stripAppDefaultStylesInDom(parsed.body);
        return parsed.body.innerHTML;
      },
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return false;
        event.preventDefault();
        if (pasteRef.current) pasteRef.current(files);
        else if (editorRef.current) void insertPictures(editorRef.current, files);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => onValue(editorValue(current.getJSON() as DocNode, current.getHTML())),
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // v1.129.0 (D-806): voice dictation writes through this editor's own
  // commands (features/voice/tiptap-target.ts), never into its DOM.
  useEffect(() => {
    if (!editor) return;
    let release: (() => void) | null = null;
    const attach = () => {
      const dom = (editor.view as { dom?: unknown }).dom;
      if (!release && dom instanceof Element) release = registerRichText(dom, tiptapVoiceTarget(editor));
    };
    attach();
    editor.on("mount", attach);
    return () => {
      editor.off("mount", attach);
      release?.();
    };
  }, [editor]);

  // Format painter: the next selection takes the copied formatting.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const apply = () => {
      const marks = painter.current;
      if (!marks || editor.state.selection.empty) return;
      let chain = editor.chain().focus().unsetAllMarks();
      for (const mark of marks) chain = chain.setMark(mark.name, mark.attrs);
      chain.run();
      painter.current = null;
      setPainting(false);
    };
    dom.addEventListener("mouseup", apply);
    return () => dom.removeEventListener("mouseup", apply);
  }, [editor]);

  if (!editor) return <div aria-hidden="true" className="animate-pulse bg-surface-muted/40" style={{ minHeight }} />;

  const chain = () => editor.chain().focus();
  const words = editor.storage.characterCount?.characters?.() ?? editor.getText().length;
  const inTable = editor.isActive("table");
  const onImage = editor.isActive("image");
  const blockAttrs = editor.isActive("heading") ? editor.getAttributes("heading") : editor.getAttributes("paragraph");
  const level = [1, 2, 3, 4, 5, 6].find((value) => editor.isActive("heading", { level: value }));
  const style = editor.getAttributes("textStyle") as { fontFamily?: string; fontSize?: string; color?: string };
  const setBlock = (attrs: Record<string, unknown>) => {
    chain().updateAttributes(editor.isActive("heading") ? "heading" : "paragraph", attrs).run();
  };
  const field = variant === "field";
  const discussion = variant === "discussion";
  const reason = variant === "reason";
  const align = (["left", "center", "right", "justify"] as const).find((value) => editor.isActive({ textAlign: value })) ?? "left";
  const AlignIcon = { left: AlignLeft, center: AlignCenter, right: AlignRight, justify: AlignJustify }[align];
  const left = words > maxLength - 200 ? `${Math.max(0, maxLength - words)} left` : "";

  // ---- the choices, shared by the chips (B) and the More formatting menu ----
  const paragraphOptions = [{ value: "p", text: "Normal" }, ...[1, 2, 3, 4, 5, 6].map((value) => ({ value: `h${value}`, text: `Heading ${value}` }))];
  const pickParagraph = (value: string) => (value === "p" ? chain().setParagraph().run() : chain().setHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6 }).run());
  const fontOptions = [{ value: "", text: "Default font" }, ...FONTS.map((font) => ({ value: font.value, text: font.label, style: { fontFamily: font.value } }))];
  const currentFont = FONTS.find((font) => font.value === style.fontFamily);
  const pickFont = (value: string) => (value ? chain().setFontFamily(value).run() : chain().unsetFontFamily().run());
  const sizeOptions = [{ value: "", text: "Default size" }, ...SIZES.map((size) => ({ value: `${size}pt`, text: String(size) }))];
  const pickSize = (value: string) => (value ? chain().setFontSize(value).run() : chain().unsetFontSize().run());
  const lineOptions = [{ value: "", text: "Default spacing" }, ...["1.0", "1.15", "1.5", "2.0"].map((value) => ({ value, text: value }))];
  const pickLine = (value: string) => setBlock({ lineHeight: value || null });
  const spaceOptions = [{ value: "", text: "Default" }, ...["0pt", "6pt", "12pt", "18pt", "24pt"].map((value) => ({ value, text: value }))];
  const alignPanel = (close: () => void) => (
    <div className="flex gap-0.5" role="group" aria-label="Alignment">
      {(
        [
          ["left", "Align left", AlignLeft],
          ["center", "Align centre", AlignCenter],
          ["right", "Align right", AlignRight],
          ["justify", "Justify", AlignJustify],
        ] as const
      ).map(([value, text, Icon]) => (
        <Btn
          key={value}
          label={text}
          active={align === value}
          onRun={() => {
            chain().setTextAlign(value).run();
            close();
          }}
        >
          <Icon aria-hidden="true" className={icon} />
        </Btn>
      ))}
    </div>
  );
  const emojiPanel = (close: () => void) => (
    <div className="grid w-64 grid-cols-8 gap-0.5">
      {EMOJI.map((item) => (
        <button key={item} type="button" aria-label={`Insert ${item}`} className="grid h-7 w-7 place-items-center rounded text-[15px] hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(item).run(); close(); }}>
          {item}
        </button>
      ))}
    </div>
  );
  // The picture picker is made when asked for, so no file input sits on the page (a read-only
  // Commenter's page has none; tests/e2e/v1910-collaborating).
  const choosePicture = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp";
    input.addEventListener("change", () => void insertPictures(editor, Array.from(input.files ?? [])));
    input.click();
  };
  const mentionSomeone = () => chain().insertContent(editor.state.selection.$from.parent.textContent.length && !/\s$/.test(editor.state.selection.$from.parent.textContent) ? " @" : "@").run();

  const more: MoreItem[] = [
    ...(discussion
      ? [
          { key: "undo", label: "Undo (Ctrl+Z)", icon: <Undo2 className={icon} />, run: () => chain().undo().run() },
          { key: "redo", label: "Redo (Ctrl+Y)", icon: <Redo2 className={icon} />, run: () => chain().redo().run() },
          { key: "numbered", label: "Numbered list", icon: <ListOrdered className={icon} />, active: editor.isActive("orderedList"), run: () => chain().toggleOrderedList().run() },
        ]
      : []),
    ...(field
      ? []
      : [
          { key: "paragraph", label: "Paragraph style…", icon: <span className="text-caption font-semibold">¶</span>, panel: (close: () => void) => <OptionList label="Paragraph style" options={paragraphOptions} current={level ? `h${level}` : "p"} onPick={(value) => { pickParagraph(value); close(); }} /> },
          { key: "font", label: "Font…", icon: <span className="text-caption font-semibold">Aa</span>, panel: (close: () => void) => <OptionList label="Font" options={fontOptions} current={currentFont?.value ?? ""} onPick={(value) => { pickFont(value); close(); }} /> },
          { key: "size", label: "Font size…", icon: <span className="text-caption font-semibold">12</span>, panel: (close: () => void) => <OptionList label="Font size" options={sizeOptions} current={style.fontSize ?? ""} onPick={(value) => { pickSize(value); close(); }} /> },
        ]),
    { key: "strike", label: "Strikethrough", icon: <Strikethrough className={icon} />, active: editor.isActive("strike"), run: () => chain().toggleStrike().run() },
    { key: "sup", label: "Superscript", icon: <SupIcon className={icon} />, active: editor.isActive("superscript"), run: () => chain().toggleSuperscript().run() },
    { key: "sub", label: "Subscript", icon: <SubIcon className={icon} />, active: editor.isActive("subscript"), run: () => chain().toggleSubscript().run() },
    { key: "colour", label: "Font colour…", icon: <Baseline className={icon} style={{ color: style.color }} />, panel: (close) => <ColourGrid clearLabel="Automatic" onPick={(colour) => { chain().setColor(colour).run(); close(); }} onClear={() => { chain().unsetColor().run(); close(); }} /> },
    { key: "highlight", label: "Highlight colour…", icon: <Highlighter className={icon} />, panel: (close) => <ColourGrid clearLabel="No highlight" onPick={(colour) => { chain().setHighlight({ color: colour }).run(); close(); }} onClear={() => { chain().unsetHighlight().run(); close(); }} /> },
    {
      key: "case",
      label: "Change case…",
      icon: <CaseSensitive className={icon} />,
      panel: (close) => (
        <div className="flex flex-col">
          {(
            [
              ["upper", "UPPER CASE"],
              ["lower", "lower case"],
              ["title", "Title Case"],
              ["sentence", "Sentence case"],
            ] as [CaseMode, string][]
          ).map(([mode, text]) => (
            <button key={mode} type="button" className="min-h-8 rounded px-2 text-left text-label hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { changeCase(editor, mode); close(); }}>
              {text}
            </button>
          ))}
        </div>
      ),
    },
    { key: "clear", label: "Clear formatting", icon: <RemoveFormatting className={icon} />, run: () => chain().unsetAllMarks().clearNodes().run() },
    {
      key: "painter",
      label: painting ? "Format painter: select the text to paint" : "Format painter (copy formatting)",
      icon: <Paintbrush className={icon} />,
      active: painting,
      run: () => {
        if (painting) {
          painter.current = null;
          setPainting(false);
          return;
        }
        const { $from } = editor.state.selection;
        painter.current = (editor.state.storedMarks ?? $from.marks()).map((mark) => ({ name: mark.type.name, attrs: mark.attrs as Record<string, unknown> }));
        setPainting(true);
      },
    },
    ...(field ? [] : [{ key: "align", label: "Alignment…", icon: <AlignIcon className={icon} />, panel: alignPanel }]),
    {
      key: "list-style",
      label: "List style…",
      icon: <List className={icon} />,
      panel: (close) => (
        <div className="grid grid-cols-2 gap-1 text-label">
          {[
            ["bulletList", "disc", "• Disc"],
            ["bulletList", "circle", "◦ Circle"],
            ["bulletList", "square", "▪ Square"],
            ["orderedList", "decimal", "1. 2. 3."],
            ["orderedList", "upper-alpha", "A. B. C."],
            ["orderedList", "lower-alpha", "a. b. c."],
            ["orderedList", "upper-roman", "I. II. III."],
            ["orderedList", "lower-roman", "i. ii. iii."],
          ].map(([type, value, text]) => (
            <button
              key={value}
              type="button"
              className="min-h-8 rounded px-2 text-left hover:bg-surface-muted"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!editor.isActive(type!)) (type === "bulletList" ? chain().toggleBulletList() : chain().toggleOrderedList()).run();
                chain().updateAttributes(type!, { listStyle: value === "disc" || value === "decimal" ? null : value }).run();
                close();
              }}
            >
              {text}
            </button>
          ))}
          <StartAt editor={editor} close={close} />
        </div>
      ),
    },
    { key: "checklist", label: "Checklist", icon: <ListChecks className={icon} />, active: editor.isActive("taskList"), run: () => chain().toggleTaskList().run() },
    {
      key: "outdent",
      label: "Decrease indent",
      icon: <Outdent className={icon} />,
      run: () => {
        if (editor.isActive("listItem")) chain().liftListItem("listItem").run();
        else if (editor.isActive("taskItem")) chain().liftListItem("taskItem").run();
        else setBlock({ indent: Math.max(0, Number(blockAttrs.indent ?? 0) - 1) || null });
      },
    },
    {
      key: "indent",
      label: "Increase indent",
      icon: <Indent className={icon} />,
      run: () => {
        if (editor.isActive("listItem")) chain().sinkListItem("listItem").run();
        else if (editor.isActive("taskItem")) chain().sinkListItem("taskItem").run();
        else setBlock({ indent: Math.min(8, Number(blockAttrs.indent ?? 0) + 1) });
      },
    },
    ...(field ? [] : [{ key: "line", label: "Line spacing…", icon: <span className="text-caption font-semibold">↕</span>, panel: (close: () => void) => <OptionList label="Line spacing" options={lineOptions} current={String(blockAttrs.lineHeight ?? "")} onPick={(value) => { pickLine(value); close(); }} /> }]),
    { key: "space", label: "Paragraph spacing…", icon: <span className="text-caption font-semibold">⇕</span>, panel: (close) => <OptionList label="Space after paragraph" options={spaceOptions} current={String(blockAttrs.spaceAfter ?? "")} onPick={(value) => { setBlock({ spaceAfter: value || null }); close(); }} /> },
    { key: "quote", label: "Quote", icon: <Quote className={icon} />, active: editor.isActive("blockquote"), run: () => chain().toggleBlockquote().run() },
    {
      key: "rule",
      label: "Horizontal line…",
      icon: <Minus className={icon} />,
      panel: (close) => (
        <div className="flex flex-col text-label">
          {["solid", "dashed", "dotted"].map((lineStyle) => (
            <button key={lineStyle} type="button" className="min-h-8 rounded px-2 text-left capitalize hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent({ type: "horizontalRule", attrs: { lineStyle: lineStyle === "solid" ? null : lineStyle } }).run(); close(); }}>
              <span className="mr-2 inline-block w-16 align-middle" style={{ borderTop: `2px ${lineStyle} currentColor` }} />
              {lineStyle}
            </button>
          ))}
        </div>
      ),
    },
    { key: "link", label: "Link…", icon: <Link2 className={icon} />, active: editor.isActive("link"), panel: (close) => <LinkForm editor={editor} close={close} /> },
    { key: "picture", label: "Picture (PNG, JPG, WEBP)", icon: <ImageIcon className={icon} />, run: choosePicture },
    { key: "table", label: "Table…", icon: <TableIcon className={icon} />, panel: (close) => <TableForm editor={editor} close={close} /> },
    {
      key: "templates",
      label: "Templates…",
      icon: <LayoutTemplate className={icon} />,
      panel: (close) => (
        <div className="flex w-56 flex-col text-label">
          <p className="px-2 pb-1 text-caption text-ink-muted">Insert a ready-made table</p>
          {RICH_TEMPLATES.map((template) => (
            <button key={template.key} type="button" className="min-h-8 rounded px-2 text-left hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(template.html).run(); close(); }}>
              {template.label}
            </button>
          ))}
        </div>
      ),
    },
    {
      key: "special",
      label: "Special characters…",
      icon: <Omega className={icon} />,
      panel: (close) => (
        <div className="grid w-64 grid-cols-8 gap-0.5">
          {SPECIAL.map((char) => (
            <button key={char} type="button" aria-label={`Insert ${char}`} className="grid h-7 w-7 place-items-center rounded hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(char).run(); close(); }}>
              {char}
            </button>
          ))}
        </div>
      ),
    },
    ...(field ? [{ key: "emoji", label: "Emoji…", icon: <Smile className={icon} />, panel: emojiPanel }] : []),
    { key: "now", label: "Insert the date and time", icon: <CalendarClock className={icon} />, run: () => chain().insertContent(nowText()).run() },
    ...(field && people.length > 0 ? [{ key: "mention", label: "Mention someone", icon: <AtSign className={icon} />, run: mentionSomeone }] : []),
    {
      key: "plain",
      label: "Paste as plain text",
      icon: <ClipboardPaste className={icon} />,
      run: () => {
        if (!navigator.clipboard?.readText) {
          setStatus("Your browser does not allow this button; press Ctrl+Shift+V to paste as plain text.");
          return;
        }
        navigator.clipboard
          .readText()
          .then((text) => chain().insertContent(text.split(/\r?\n/).map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] }))).run())
          .catch(() => setStatus("Allow clipboard access, or press Ctrl+Shift+V to paste as plain text."));
      },
    },
    { key: "source", label: "HTML source…", icon: <Code2 className={icon} />, panel: (close) => <SourceForm editor={editor} close={close} /> },
    {
      key: "preview",
      label: "Preview…",
      icon: <Eye className={icon} />,
      panel: () => (
        <div className="max-h-[50vh] w-[min(32rem,85vw)] overflow-auto">
          <RichText text={editor.isEmpty ? "" : editor.getHTML()} className="text-body" />
        </div>
      ),
    },
  ];

  const sendButton = send && (
    <button
      type="submit"
      disabled={send.pending}
      aria-busy={send.pending || undefined}
      title={`${send.label} (Enter)`}
      data-testid={send.testId ?? "rt-send"}
      onMouseDown={(event) => event.preventDefault()}
      className={`grid h-9 w-9 shrink-0 place-items-center bg-primary-solid text-on-solid hover:bg-primary-solid-hover disabled:opacity-60 ${discussion ? "rounded-md" : "rounded-full"}`}
    >
      <SendHorizontal aria-hidden="true" className={icon} />
      <span className="sr-only">{send.label}</span>
    </button>
  );
  const attachButton = onAttach && (
    <Btn label={attachLabel} onRun={onAttach} testId="rt-attach">
      <Paperclip aria-hidden="true" className={icon} />
    </Btn>
  );
  const placeholderParts = discussion && editor.isEmpty ? placeholder.split("@mention") : null;

  return (
    <div className="rt-editor" data-variant={variant}>
      <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-1.5 py-1" role="toolbar" aria-label="Formatting" data-testid="rich-toolbar">
        {!discussion && (
          <>
            <Btn label="Undo (Ctrl+Z)" disabled={!editor.can().undo()} onRun={() => chain().undo().run()}>
              <Undo2 aria-hidden="true" className={icon} />
            </Btn>
            <Btn label="Redo (Ctrl+Y)" disabled={!editor.can().redo()} onRun={() => chain().redo().run()}>
              <Redo2 aria-hidden="true" className={icon} />
            </Btn>
            {sep}
          </>
        )}
        <Btn label="Bold (Ctrl+B)" active={editor.isActive("bold")} onRun={() => chain().toggleBold().run()}>
          <Bold aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Italic (Ctrl+I)" active={editor.isActive("italic")} onRun={() => chain().toggleItalic().run()}>
          <Italic aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Underline (Ctrl+U)" active={editor.isActive("underline")} onRun={() => chain().toggleUnderline().run()}>
          <Underline aria-hidden="true" className={icon} />
        </Btn>
        {reason && sep}
        <Btn label="Bulleted list" active={editor.isActive("bulletList")} onRun={() => chain().toggleBulletList().run()}>
          <List aria-hidden="true" className={icon} />
        </Btn>
        {!discussion && (
          <Btn label="Numbered list" active={editor.isActive("orderedList")} onRun={() => chain().toggleOrderedList().run()}>
            <ListOrdered aria-hidden="true" className={icon} />
          </Btn>
        )}
        {field && (
          <Pop label="Align" icon={<AlignIcon aria-hidden="true" className={icon} />} testId="rt-align">
            {alignPanel}
          </Pop>
        )}
        <MoreMenu items={more} boxed={reason} />
      </div>

      {field && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-2 py-1.5" role="group" aria-label="Text style" data-testid="rich-chips">
          <Pop label="Paragraph style" chip={level ? `Heading ${level}` : "Normal"} testId="rt-chip-style">
            {(close) => <OptionList label="Paragraph style" options={paragraphOptions} current={level ? `h${level}` : "p"} onPick={(value) => { pickParagraph(value); close(); }} />}
          </Pop>
          <Pop label="Font" chip={currentFont?.label ?? "Default font"} testId="rt-chip-font">
            {(close) => <OptionList label="Font" options={fontOptions} current={currentFont?.value ?? ""} onPick={(value) => { pickFont(value); close(); }} />}
          </Pop>
          <Pop label="Font size" chip={style.fontSize ? style.fontSize.replace(/pt$/, "") : "Size"} testId="rt-chip-size">
            {(close) => <OptionList label="Font size" options={sizeOptions} current={style.fontSize ?? ""} onPick={(value) => { pickSize(value); close(); }} />}
          </Pop>
          <Pop label="Line spacing" chip={blockAttrs.lineHeight ? String(blockAttrs.lineHeight) : "Line spacing"} testId="rt-chip-line">
            {(close) => <OptionList label="Line spacing" options={lineOptions} current={String(blockAttrs.lineHeight ?? "")} onPick={(value) => { pickLine(value); close(); }} />}
          </Pop>
        </div>
      )}

      {inTable && <TableTools editor={editor} />}
      {onImage && <ImageTools editor={editor} />}

      <div className="relative">
        <EditorContent editor={editor} />
        {placeholderParts && (
          <p aria-hidden="true" className="pointer-events-none absolute left-0 top-0 px-3 py-2 text-body text-ink-faint" data-testid="rt-placeholder">
            {placeholderParts.map((part, index) => (
              <span key={index}>
                {index > 0 && <span className="font-medium text-primary-600">@mention</span>}
                {part}
              </span>
            ))}
          </p>
        )}
        {mention && mention.items.length > 0 && (
          <ul role="listbox" aria-label="Mention someone" className="absolute left-2 top-full z-popover mt-1 max-h-64 w-72 max-w-[85vw] overflow-y-auto rounded-md border border-line bg-raised py-1 shadow-overlay">
            {mention.items.map((person, index) => (
              <li
                key={person.id}
                role="option"
                aria-selected={index === mention.active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  mention.command(person);
                }}
                onMouseEnter={() => setMention({ ...mention, active: index })}
                className={`cursor-pointer px-3 py-1.5 ${index === mention.active ? "bg-primary-50 text-primary-700" : ""}`}
              >
                <span className="block text-label">{person.label}</span>
                {person.detail && <span className="block text-caption text-ink-muted">{person.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {reason ? (
        <div className="flex items-center gap-1 px-1.5 py-1" data-testid="rich-footer">
          <Pop label="Emoji" icon={<Smile aria-hidden="true" className={icon} />} side="up" testId="rt-emoji">
            {emojiPanel}
          </Pop>
          <span role="status" className="min-w-0 flex-1 truncate px-1 text-caption text-ink-muted">
            {status}
          </span>
          {/* v1.117.0: the real limit the server keeps (characters of text, as the server counts them). */}
          <span className={`shrink-0 px-1 text-caption tabular-nums ${words >= maxLength ? "text-danger-600" : "text-ink-faint"}`} data-testid="rt-counter" aria-label={`${words} of ${maxLength} characters used`}>
            {words} / {maxLength}
          </span>
        </div>
      ) : (
      <div className={`flex items-center gap-1 px-1.5 py-1 ${field ? "border-t border-line" : ""}`} data-testid="rich-footer">
        <div className="flex items-center gap-0.5" role="group" aria-label={field ? "Insert" : "Attach, mention or emoji"}>
          {attachButton}
          {field ? (
            <>
              <Btn label="Picture" onRun={choosePicture} testId="rt-picture">
                <ImageIcon aria-hidden="true" className={icon} />
              </Btn>
              <Pop label="Table" icon={<TableIcon aria-hidden="true" className={icon} />} side="up" testId="rt-table">
                {(close) => <TableForm editor={editor} close={close} />}
              </Pop>
              <Pop label="Link" icon={<Link2 aria-hidden="true" className={icon} />} side="up" testId="rt-link">
                {(close) => <LinkForm editor={editor} close={close} />}
              </Pop>
            </>
          ) : (
            <>
              {people.length > 0 && (
                <Btn label="Mention someone" onRun={mentionSomeone} testId="rt-mention">
                  <AtSign aria-hidden="true" className={icon} />
                </Btn>
              )}
              <Pop label="Emoji" icon={<Smile aria-hidden="true" className={icon} />} side="up" testId="rt-emoji">
                {emojiPanel}
              </Pop>
            </>
          )}
        </div>
        <span role="status" className="min-w-0 flex-1 truncate px-1 text-caption text-ink-muted">
          {status}
        </span>
        <span className="shrink-0 text-caption text-ink-faint">{left || (field ? "Rich text enabled" : enterSends && !discussion ? "Enter to send" : "")}</span>
        {sendButton}
      </div>
      )}
    </div>
  );
}

function StartAt({ editor, close }: { editor: Editor; close: () => void }) {
  const [start, setStart] = useState(String(editor.getAttributes("orderedList").start ?? 1));
  return (
    <div className="col-span-2 flex items-center gap-1 border-t border-line pt-1">
      <label htmlFor="rt-start" className="text-caption">
        Start at
      </label>
      <input id="rt-start" value={start} onChange={(event) => setStart(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" className="field-input field-compact w-16 py-0" />
      <button
        type="button"
        className="btn-secondary btn-compact"
        onClick={() => {
          if (!editor.isActive("orderedList")) editor.chain().focus().toggleOrderedList().run();
          editor.chain().focus().updateAttributes("orderedList", { start: Math.max(1, Number(start) || 1) }).run();
          close();
        }}
      >
        Set
      </button>
    </div>
  );
}

function LinkForm({ editor, close }: { editor: Editor; close: () => void }) {
  const current = editor.getAttributes("link") as { href?: string; target?: string | null };
  const [href, setHref] = useState(current.href ?? "https://");
  const [text, setText] = useState("");
  const [newTab, setNewTab] = useState(current.href ? current.target === "_blank" : true);
  const selected = !editor.state.selection.empty;
  const valid = SAFE_LINK.test(href.trim());
  return (
    <form
      className="w-72 space-y-2 text-label"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!valid) return;
        const attrs = { href: href.trim(), target: newTab ? "_blank" : null };
        if (selected || editor.isActive("link")) editor.chain().focus().extendMarkRange("link").setLink(attrs).run();
        else editor.chain().focus().insertContent({ type: "text", text: text.trim() || href.trim(), marks: [{ type: "link", attrs }] }).run();
        close();
      }}
    >
      <label className="block">
        <span className="field-label">Address (https://… or mailto:)</span>
        <input value={href} onChange={(event) => setHref(event.target.value)} className="field-input field-compact py-0" aria-invalid={!valid || undefined} />
      </label>
      {!selected && !editor.isActive("link") && (
        <label className="block">
          <span className="field-label">Text to show</span>
          <input value={text} onChange={(event) => setText(event.target.value)} className="field-input field-compact py-0" />
        </label>
      )}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={newTab} onChange={(event) => setNewTab(event.target.checked)} />
        Open in a new tab
      </label>
      <div className="flex gap-2">
        <button type="button" className="btn-primary btn-compact" disabled={!valid} onClick={(event) => event.currentTarget.form?.requestSubmit()}>
          {editor.isActive("link") ? "Update link" : "Add link"}
        </button>
        {editor.isActive("link") && (
          <button type="button" className="btn-ghost btn-compact" onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); close(); }}>
            Remove link
          </button>
        )}
      </div>
    </form>
  );
}

function TableForm({ editor, close }: { editor: Editor; close: () => void }) {
  const [rows, setRows] = useState("3");
  const [cols, setCols] = useState("3");
  const [header, setHeader] = useState(true);
  const n = (value: string, max: number) => Math.min(max, Math.max(1, Number(value) || 1));
  return (
    <div className="w-60 space-y-2 text-label">
      <div className="flex gap-2">
        <label className="block">
          <span className="field-label">Rows</span>
          <input value={rows} onChange={(event) => setRows(event.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className="field-input field-compact w-20 py-0" />
        </label>
        <label className="block">
          <span className="field-label">Columns</span>
          <input value={cols} onChange={(event) => setCols(event.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" className="field-input field-compact w-20 py-0" />
        </label>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={header} onChange={(event) => setHeader(event.target.checked)} />
        Header row
      </label>
      <button
        type="button"
        className="btn-primary btn-compact"
        onClick={() => {
          editor.chain().focus().insertTable({ rows: n(rows, 50), cols: n(cols, 12), withHeaderRow: header }).run();
          close();
        }}
      >
        Insert table
      </button>
    </div>
  );
}

function SourceForm({ editor, close }: { editor: Editor; close: () => void }) {
  const [html, setHtml] = useState(editor.getHTML());
  return (
    <div className="w-[min(32rem,85vw)] space-y-2 text-label">
      <label className="block">
        <span className="field-label">HTML source (only the formatting the editor supports is kept)</span>
        <textarea value={html} onChange={(event) => setHtml(event.target.value)} rows={10} className="field-input h-auto py-2 font-mono text-caption" spellCheck={false} />
      </label>
      <button type="button" className="btn-primary btn-compact" onClick={() => { editor.chain().focus().setContent(html).run(); close(); }}>
        Apply
      </button>
    </div>
  );
}

function TableTools({ editor }: { editor: Editor }) {
  const chain = () => editor.chain().focus();
  const cell = editor.isActive("tableHeader") ? editor.getAttributes("tableHeader") : editor.getAttributes("tableCell");
  const [borderStyle, setBorderStyle] = useState("solid");
  const [borderWidth, setBorderWidth] = useState("1px");
  const [borderColour, setBorderColour] = useState("#98a2b3");
  const border = () => (borderStyle === "none" ? "0px none" : `${borderWidth} ${borderStyle} ${borderColour}`);
  const tool = (label: string, run: () => void) => (
    <button type="button" className="rounded px-1.5 py-1 text-caption text-ink-muted hover:bg-surface-muted hover:text-ink" onMouseDown={(event) => event.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-line bg-surface-muted/40 px-1.5 py-1" role="toolbar" aria-label="Table" data-testid="rt-table-tools">
      {tool("+ Row above", () => chain().addRowBefore().run())}
      {tool("+ Row below", () => chain().addRowAfter().run())}
      {tool("− Row", () => chain().deleteRow().run())}
      {tool("+ Column left", () => chain().addColumnBefore().run())}
      {tool("+ Column right", () => chain().addColumnAfter().run())}
      {tool("− Column", () => chain().deleteColumn().run())}
      {tool("Merge cells", () => chain().mergeCells().run())}
      {tool("Split cell", () => chain().splitCell().run())}
      {tool("Header row", () => chain().toggleHeaderRow().run())}
      {tool(editor.getAttributes("table").fullWidth ? "Fit to columns" : "Full width", () => chain().updateAttributes("table", { fullWidth: !editor.getAttributes("table").fullWidth }).run())}
      <Pop label="Cell background" icon={<span className="text-caption">Fill</span>}>
        {(close) => <ColourGrid clearLabel="None" onPick={(colour) => { chain().setCellAttribute("backgroundColor", colour).run(); close(); }} onClear={() => { chain().setCellAttribute("backgroundColor", null).run(); close(); }} />}
      </Pop>
      <select aria-label="Cell padding" title="Cell padding" className="field-input field-compact w-[6.5rem] py-0 text-caption" value={String(cell.padding ?? "")} onChange={(event) => chain().setCellAttribute("padding", event.target.value || null).run()}>
        <option value="">Padding</option>
        {["2px", "4px", "8px", "12px", "16px"].map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <select aria-label="Vertical alignment" title="Vertical alignment" className="field-input field-compact w-[6.5rem] py-0 text-caption" value={String(cell.verticalAlign ?? "")} onChange={(event) => chain().setCellAttribute("verticalAlign", event.target.value || null).run()}>
        <option value="">Vertical</option>
        <option value="top">Top</option>
        <option value="middle">Middle</option>
        <option value="bottom">Bottom</option>
      </select>
      <select aria-label="Border style" title="Border style" className="field-input field-compact w-[5.5rem] py-0 text-caption" value={borderStyle} onChange={(event) => setBorderStyle(event.target.value)}>
        {["solid", "dashed", "dotted", "double", "none"].map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <select aria-label="Border width" title="Border width" className="field-input field-compact w-[4.5rem] py-0 text-caption" value={borderWidth} onChange={(event) => setBorderWidth(event.target.value)}>
        {["1px", "2px", "3px", "4px"].map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      <Pop label="Border colour" icon={<span className="inline-block h-3 w-3 rounded-sm border border-line" style={{ backgroundColor: borderColour }} />}>
        {(close) => <ColourGrid clearLabel="Grey" onPick={(colour) => { setBorderColour(colour); close(); }} onClear={() => { setBorderColour("#98a2b3"); close(); }} />}
      </Pop>
      {tool("Border: these cells", () => chain().setCellAttribute("border", border()).run())}
      {tool("Border: whole table", () => setAllCells(editor, { border: border() }))}
      {tool("Delete table", () => chain().deleteTable().run())}
    </div>
  );
}

function ImageTools({ editor }: { editor: Editor }) {
  const attrs = editor.getAttributes("image") as { alt?: string; size?: string; float?: string; href?: string };
  const [alt, setAlt] = useState(attrs.alt ?? "");
  const [href, setHref] = useState(attrs.href ?? "");
  const update = (next: Record<string, unknown>) => editor.chain().focus().updateAttributes("image", next).run();
  const tool = (label: string, run: () => void, active = false) => (
    <button type="button" aria-pressed={active} className={`rounded px-1.5 py-1 text-caption hover:bg-surface-muted ${active ? "bg-primary-50 text-primary-700" : "text-ink-muted"}`} onMouseDown={(event) => event.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-muted/40 px-1.5 py-1 text-caption" role="toolbar" aria-label="Picture" data-testid="rt-image-tools">
      {["25%", "50%", "75%", "100%"].map((size) => tool(size, () => update({ size }), attrs.size === size))}
      {tool("Original size", () => update({ size: null }), !attrs.size)}
      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-line" />
      {tool("Wrap left", () => update({ float: "left" }), attrs.float === "left")}
      {tool("In line", () => update({ float: null }), !attrs.float)}
      {tool("Wrap right", () => update({ float: "right" }), attrs.float === "right")}
      <label className="flex items-center gap-1">
        Alt text
        <input value={alt} maxLength={200} onChange={(event) => setAlt(event.target.value)} onBlur={() => update({ alt: alt.trim() || null })} className="field-input field-compact w-32 py-0" />
      </label>
      <label className="flex items-center gap-1">
        Link
        <input value={href} placeholder="https://" onChange={(event) => setHref(event.target.value)} onBlur={() => update({ href: SAFE_LINK.test(href.trim()) ? href.trim() : null })} className="field-input field-compact w-36 py-0" />
      </label>
      {tool("Add caption", () => {
        const { to } = editor.state.selection;
        editor.chain().focus().insertContentAt(to, { type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: alt || "Caption", marks: [{ type: "italic" }] }] }).run();
      })}
    </div>
  );
}
