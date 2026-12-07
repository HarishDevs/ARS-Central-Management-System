"use client";

import { formatDateTime } from "@/lib/format/date";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { BackgroundColor, Color, FontFamily, FontSize, TextStyle } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TableRow } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, AtSign, Baseline, Bold, CalendarClock, CaseSensitive, ChevronDown, ClipboardPaste, Code2, Eye, Highlighter, Image as ImageIcon, Indent, Italic, LayoutTemplate, Link2, List, ListChecks, ListOrdered, Minus, MoreHorizontal, Omega, Outdent, Paintbrush, Quote, Redo2, RemoveFormatting, Smile, Strikethrough, Subscript as SubIcon, Superscript as SupIcon, Table as TableIcon, Underline, Undo2,
} from "lucide-react";
import { ParagraphFormat, RichImage, StyledBulletList, StyledCell, StyledHeader, StyledOrderedList, StyledRule, StyledTable, TokenMention } from "@/features/ui/rich/extensions";
import { convertCase, editorValue, type CaseMode, type DocNode } from "@/features/ui/rich/serialize";
import { RICH_TEMPLATES } from "@/features/ui/rich/templates";
import { RichText } from "@/features/work/RichText";
import type { MentionPerson } from "@/features/ui/RichEditor";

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
const EMOJI = ["👍", "👏", "🙏", "✅", "❌", "⚠️", "🔥", "🎉", "😊", "🙂", "😀", "🤔", "👀", "📌", "📎", "⏰", "📅", "💡", "❗", "➡️", "⭐", "📈", "📉", "💰", "🏭", "🚚", "🛠️", "📞", "✉️", "🔒"];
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
      className={`grid h-8 min-w-8 place-items-center rounded px-1 disabled:opacity-40 ${active ? "bg-primary-50 text-primary-700" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

function Pop({ label, icon, children, align = "left", testId }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; testId?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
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
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-8 items-center gap-0.5 rounded px-1 ${open ? "bg-surface-muted text-ink" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
      >
        {icon}
        <ChevronDown aria-hidden="true" className="h-3 w-3" />
      </button>
      {open && (
        <div role="dialog" aria-label={label} className={`pop-in popover-surface absolute top-full z-popover mt-1 w-max max-w-[min(22rem,90vw)] p-2 ${align === "right" ? "right-0" : "left-0"}`}>
          {children(() => setOpen(false))}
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
  const { editorId, label, placeholder, initialHtml, people, mentionToken, minHeight, autoFocus, maxLength, onValue, onPasteFiles, submit, ariaInvalid, ariaDescribedBy, ariaRequired } = props;
  const [more, setMore] = useState(false);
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
  const fileInput = useRef<HTMLInputElement>(null);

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
      Placeholder.configure({ placeholder }),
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
        addKeyboardShortcuts: () => ({
          "Mod-Enter": () => {
            submitRef.current();
            return true;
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
        "aria-keyshortcuts": "Control+Enter",
        spellcheck: "true",
        class: "rt-content max-h-[60vh] overflow-y-auto px-3 py-2 text-body",
        style: `min-height: ${minHeight}px`,
      },
      // Escape belongs to the window around the box (a dialog or drawer
      // closes) unless the mention list is open: the editor never takes it.
      handleDOMEvents: {
        keydown: (_view, event) => event.key === "Escape" && !mentionRef.current,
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
  const style = editor.getAttributes("textStyle") as { fontFamily?: string; fontSize?: string };
  const setBlock = (attrs: Record<string, unknown>) => {
    chain().updateAttributes(editor.isActive("heading") ? "heading" : "paragraph", attrs).run();
  };
  const moreClass = more ? "flex" : "hidden md:flex";

  return (
    <div className="rt-editor">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-1.5 py-1" role="toolbar" aria-label="Formatting" data-testid="rich-toolbar">
        {/* Always shown */}
        <Btn label="Undo (Ctrl+Z)" disabled={!editor.can().undo()} onRun={() => chain().undo().run()}>
          <Undo2 aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Redo (Ctrl+Y)" disabled={!editor.can().redo()} onRun={() => chain().redo().run()}>
          <Redo2 aria-hidden="true" className={icon} />
        </Btn>
        {sep}
        <Btn label="Bold (Ctrl+B)" active={editor.isActive("bold")} onRun={() => chain().toggleBold().run()}>
          <Bold aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Italic (Ctrl+I)" active={editor.isActive("italic")} onRun={() => chain().toggleItalic().run()}>
          <Italic aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Underline (Ctrl+U)" active={editor.isActive("underline")} onRun={() => chain().toggleUnderline().run()}>
          <Underline aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Bulleted list" active={editor.isActive("bulletList")} onRun={() => chain().toggleBulletList().run()}>
          <List aria-hidden="true" className={icon} />
        </Btn>
        <Btn label="Numbered list" active={editor.isActive("orderedList")} onRun={() => chain().toggleOrderedList().run()}>
          <ListOrdered aria-hidden="true" className={icon} />
        </Btn>
        <button
          type="button"
          title={more ? "Fewer formatting options" : "All formatting options"}
          aria-label="All formatting options"
          aria-expanded={more}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setMore((value) => !value)}
          className={`grid h-8 w-8 place-items-center rounded md:hidden ${more ? "bg-surface-muted text-ink" : "text-ink-muted hover:bg-surface-muted"}`}
        >
          <MoreHorizontal aria-hidden="true" className={icon} />
        </button>

        {/* Text */}
        <div className={`${moreClass} flex-wrap items-center gap-0.5`} data-testid="rich-toolbar-more">
          {sep}
          <select
            aria-label="Paragraph style"
            title="Paragraph style"
            className="field-input field-compact w-[7.5rem] py-0 text-caption"
            value={level ? `h${level}` : "p"}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "p") chain().setParagraph().run();
              else chain().setHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
            }}
          >
            <option value="p">Normal</option>
            {[1, 2, 3, 4, 5, 6].map((value) => (
              <option key={value} value={`h${value}`}>
                Heading {value}
              </option>
            ))}
          </select>
          <select
            aria-label="Font"
            title="Font"
            className="field-input field-compact w-[7.5rem] py-0 text-caption"
            value={FONTS.find((font) => font.value === style.fontFamily)?.value ?? ""}
            onChange={(event) => (event.target.value ? chain().setFontFamily(event.target.value).run() : chain().unsetFontFamily().run())}
          >
            <option value="">Default font</option>
            {FONTS.map((font) => (
              <option key={font.label} value={font.value}>
                {font.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Font size"
            title="Font size"
            className="field-input field-compact w-[4.75rem] py-0 text-caption"
            value={style.fontSize ?? ""}
            onChange={(event) => (event.target.value ? chain().setFontSize(event.target.value).run() : chain().unsetFontSize().run())}
          >
            <option value="">Size</option>
            {SIZES.map((size) => (
              <option key={size} value={`${size}pt`}>
                {size}
              </option>
            ))}
          </select>
          <Btn label="Strikethrough" active={editor.isActive("strike")} onRun={() => chain().toggleStrike().run()}>
            <Strikethrough aria-hidden="true" className={icon} />
          </Btn>
          <Btn label="Superscript" active={editor.isActive("superscript")} onRun={() => chain().toggleSuperscript().run()}>
            <SupIcon aria-hidden="true" className={icon} />
          </Btn>
          <Btn label="Subscript" active={editor.isActive("subscript")} onRun={() => chain().toggleSubscript().run()}>
            <SubIcon aria-hidden="true" className={icon} />
          </Btn>
          <Pop label="Font colour" icon={<Baseline aria-hidden="true" className={icon} style={{ color: (editor.getAttributes("textStyle") as { color?: string }).color }} />}>
            {(close) => (
              <ColourGrid
                clearLabel="Automatic"
                onPick={(colour) => {
                  chain().setColor(colour).run();
                  close();
                }}
                onClear={() => {
                  chain().unsetColor().run();
                  close();
                }}
              />
            )}
          </Pop>
          <Pop label="Highlight colour" icon={<Highlighter aria-hidden="true" className={icon} />}>
            {(close) => (
              <ColourGrid
                clearLabel="No highlight"
                onPick={(colour) => {
                  chain().setHighlight({ color: colour }).run();
                  close();
                }}
                onClear={() => {
                  chain().unsetHighlight().run();
                  close();
                }}
              />
            )}
          </Pop>
          <Pop label="Change case" icon={<CaseSensitive aria-hidden="true" className={icon} />}>
            {(close) => (
              <div className="flex flex-col">
                {(
                  [
                    ["upper", "UPPER CASE"],
                    ["lower", "lower case"],
                    ["title", "Title Case"],
                    ["sentence", "Sentence case"],
                  ] as [CaseMode, string][]
                ).map(([mode, text]) => (
                  <button key={mode} type="button" className="rounded px-2 py-1 text-left text-label hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { changeCase(editor, mode); close(); }}>
                    {text}
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <Btn label="Clear formatting" onRun={() => chain().unsetAllMarks().clearNodes().run()}>
            <RemoveFormatting aria-hidden="true" className={icon} />
          </Btn>
          <Btn label={painting ? "Format painter: select the text to paint" : "Format painter (copy formatting)"} active={painting} onRun={() => {
            if (painting) {
              painter.current = null;
              setPainting(false);
              return;
            }
            const { $from } = editor.state.selection;
            painter.current = (editor.state.storedMarks ?? $from.marks()).map((mark) => ({ name: mark.type.name, attrs: mark.attrs as Record<string, unknown> }));
            setPainting(true);
          }}>
            <Paintbrush aria-hidden="true" className={icon} />
          </Btn>
        </div>

        {/* Paragraph */}
        <div className={`${moreClass} flex-wrap items-center gap-0.5`}>
          {sep}
          <Btn label="Align left" active={editor.isActive({ textAlign: "left" })} onRun={() => chain().setTextAlign("left").run()}>
            <AlignLeft aria-hidden="true" className={icon} />
          </Btn>
          <Btn label="Align centre" active={editor.isActive({ textAlign: "center" })} onRun={() => chain().setTextAlign("center").run()}>
            <AlignCenter aria-hidden="true" className={icon} />
          </Btn>
          <Btn label="Align right" active={editor.isActive({ textAlign: "right" })} onRun={() => chain().setTextAlign("right").run()}>
            <AlignRight aria-hidden="true" className={icon} />
          </Btn>
          <Btn label="Justify" active={editor.isActive({ textAlign: "justify" })} onRun={() => chain().setTextAlign("justify").run()}>
            <AlignJustify aria-hidden="true" className={icon} />
          </Btn>
          <Pop label="List style" icon={<span className="text-caption">List</span>}>
            {(close) => (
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
                    className="rounded px-2 py-1 text-left hover:bg-surface-muted"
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
            )}
          </Pop>
          <Btn label="Checklist" active={editor.isActive("taskList")} onRun={() => chain().toggleTaskList().run()}>
            <ListChecks aria-hidden="true" className={icon} />
          </Btn>
          <Btn
            label="Decrease indent"
            onRun={() => {
              if (editor.isActive("listItem")) chain().liftListItem("listItem").run();
              else if (editor.isActive("taskItem")) chain().liftListItem("taskItem").run();
              else setBlock({ indent: Math.max(0, Number(blockAttrs.indent ?? 0) - 1) || null });
            }}
          >
            <Outdent aria-hidden="true" className={icon} />
          </Btn>
          <Btn
            label="Increase indent"
            onRun={() => {
              if (editor.isActive("listItem")) chain().sinkListItem("listItem").run();
              else if (editor.isActive("taskItem")) chain().sinkListItem("taskItem").run();
              else setBlock({ indent: Math.min(8, Number(blockAttrs.indent ?? 0) + 1) });
            }}
          >
            <Indent aria-hidden="true" className={icon} />
          </Btn>
          <select aria-label="Line spacing" title="Line spacing" className="field-input field-compact w-[8.25rem] py-0 text-caption" value={String(blockAttrs.lineHeight ?? "")} onChange={(event) => setBlock({ lineHeight: event.target.value || null })}>
            <option value="">Line spacing</option>
            {["1.0", "1.15", "1.5", "2.0"].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <select aria-label="Paragraph spacing" title="Space after paragraph" className="field-input field-compact w-[9rem] py-0 text-caption" value={String(blockAttrs.spaceAfter ?? "")} onChange={(event) => setBlock({ spaceAfter: event.target.value || null })}>
            <option value="">Spacing after</option>
            {["0pt", "6pt", "12pt", "18pt", "24pt"].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <Btn label="Quote" active={editor.isActive("blockquote")} onRun={() => chain().toggleBlockquote().run()}>
            <Quote aria-hidden="true" className={icon} />
          </Btn>
          <Pop label="Horizontal line" icon={<Minus aria-hidden="true" className={icon} />}>
            {(close) => (
              <div className="flex flex-col text-label">
                {["solid", "dashed", "dotted"].map((lineStyle) => (
                  <button key={lineStyle} type="button" className="rounded px-2 py-1 text-left capitalize hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent({ type: "horizontalRule", attrs: { lineStyle: lineStyle === "solid" ? null : lineStyle } }).run(); close(); }}>
                    <span className="mr-2 inline-block w-16 align-middle" style={{ borderTop: `2px ${lineStyle} currentColor` }} />
                    {lineStyle}
                  </button>
                ))}
              </div>
            )}
          </Pop>
        </div>

        {/* Insert */}
        <div className={`${moreClass} flex-wrap items-center gap-0.5`}>
          {sep}
          <Pop label="Link" icon={<Link2 aria-hidden="true" className={icon} />} testId="rt-link">
            {(close) => <LinkForm editor={editor} close={close} />}
          </Pop>
          <Pop label="Picture" icon={<ImageIcon aria-hidden="true" className={icon} />}>
            {(close) => (
              <div className="w-64 space-y-2 text-label">
                <p>Add a PNG, JPG or WEBP picture (up to 5 MB). It is kept in ARS-CMS and shown only to people signed in.</p>
                <button type="button" className="btn-secondary btn-compact" onClick={() => { fileInput.current?.click(); close(); }}>
                  Choose a picture…
                </button>
                <p className="text-caption text-ink-muted">You can also paste a picture into the box.</p>
              </div>
            )}
          </Pop>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            aria-label="Choose a picture"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void insertPictures(editor, files);
            }}
          />
          <Pop label="Table" icon={<TableIcon aria-hidden="true" className={icon} />} testId="rt-table">
            {(close) => <TableForm editor={editor} close={close} />}
          </Pop>
          <Pop label="Templates" icon={<LayoutTemplate aria-hidden="true" className={icon} />} testId="rt-templates">
            {(close) => (
              <div className="flex w-56 flex-col text-label">
                <p className="px-2 pb-1 text-caption text-ink-muted">Insert a ready-made table</p>
                {RICH_TEMPLATES.map((template) => (
                  <button key={template.key} type="button" className="rounded px-2 py-1 text-left hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(template.html).run(); close(); }}>
                    {template.label}
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <Pop label="Special characters" icon={<Omega aria-hidden="true" className={icon} />}>
            {(close) => (
              <div className="grid w-64 grid-cols-9 gap-0.5">
                {SPECIAL.map((char) => (
                  <button key={char} type="button" aria-label={`Insert ${char}`} className="grid h-7 w-7 place-items-center rounded hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(char).run(); close(); }}>
                    {char}
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <Pop label="Emoji" icon={<Smile aria-hidden="true" className={icon} />}>
            {(close) => (
              <div className="grid w-64 grid-cols-10 gap-0.5">
                {EMOJI.map((item) => (
                  <button key={item} type="button" aria-label={`Insert ${item}`} className="grid h-6 w-6 place-items-center rounded text-[15px] hover:bg-surface-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => { chain().insertContent(item).run(); close(); }}>
                    {item}
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <Btn label="Insert the date and time" onRun={() => chain().insertContent(nowText()).run()}>
            <CalendarClock aria-hidden="true" className={icon} />
          </Btn>
          {people.length > 0 && (
            <Btn label="Mention someone" onRun={() => chain().insertContent(" @").run()}>
              <AtSign aria-hidden="true" className={icon} />
            </Btn>
          )}
          {sep}
          <Btn
            label="Paste as plain text"
            onRun={() => {
              if (!navigator.clipboard?.readText) {
                setStatus("Your browser does not allow this button; press Ctrl+Shift+V to paste as plain text.");
                return;
              }
              navigator.clipboard
                .readText()
                .then((text) => chain().insertContent(text.split(/\r?\n/).map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] }))).run())
                .catch(() => setStatus("Allow clipboard access, or press Ctrl+Shift+V to paste as plain text."));
            }}
          >
            <ClipboardPaste aria-hidden="true" className={icon} />
          </Btn>
          <Pop label="HTML source" icon={<Code2 aria-hidden="true" className={icon} />} align="right">
            {(close) => <SourceForm editor={editor} close={close} />}
          </Pop>
          <Pop label="Preview" icon={<Eye aria-hidden="true" className={icon} />} align="right">
            {() => (
              <div className="max-h-[50vh] w-[min(32rem,85vw)] overflow-auto">
                <RichText text={editor.isEmpty ? "" : editor.getHTML()} className="text-body" />
              </div>
            )}
          </Pop>
        </div>
      </div>

      {inTable && <TableTools editor={editor} />}
      {onImage && <ImageTools editor={editor} />}

      <div className="relative">
        <EditorContent editor={editor} />
        {mention && mention.items.length > 0 && (
          <ul role="listbox" aria-label="Mention someone" className="absolute left-2 top-full z-popover mt-1 max-h-64 w-72 overflow-y-auto rounded-md border border-line bg-raised py-1 shadow-overlay">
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
      <div className="flex items-center justify-between gap-2 px-2 pb-1">
        <span role="status" className="text-caption text-ink-muted">
          {status}
        </span>
        <span className="text-caption text-ink-faint">{words > maxLength - 200 ? `${Math.max(0, maxLength - words)} left` : ""}</span>
      </div>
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
