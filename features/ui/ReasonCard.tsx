"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Smile, Undo2, type LucideIcon } from "lucide-react";
import { EMOJI } from "@/features/ui/rich/emoji";

// v1.117.0 (owner's mockup, D-685): every action that asks for a reason or a
// remark (cancel / block / reopen / complete a task, an approval decision in
// its drawer or dialog, withdraw / reopen / recall a request, reopen or
// resolve a ticket, cancel or return a meeting, withdraw a notice) shows the
// same card: a round icon badge, a bold title, a muted subtitle, the reason
// box (the rich editor's "reason" layout, or PlainReasonBox where the server
// keeps plain text) with a counter of the server's own limit, and the
// buttons on the right. The safe choice is the primary button; a
// destructive action is the secondary button with a danger icon and text.

export type ReasonTone = "primary" | "danger" | "warning" | "success";

const BADGE: Record<ReasonTone, string> = {
  primary: "bg-primary-50 text-primary-700",
  danger: "bg-danger-50 text-danger-600",
  warning: "bg-warning-50 text-warning-600",
  success: "bg-success-50 text-success-600",
};

export function ReasonCard({
  icon: Icon,
  tone = "primary",
  title,
  subtitle,
  children,
  actions,
  onBack,
  embedded = false,
  frame = true,
  titleId: givenTitleId,
  testId = "reason-card",
}: {
  icon: LucideIcon;
  tone?: ReasonTone;
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  /** Escape (outside the box's own menus) does the same as Back. */
  onBack?: () => void;
  /** Inside a dialog or drawer that already shows the title: no header of its own. */
  embedded?: boolean;
  /** false: the host is already a card (a side panel on the request page): no border of its own. */
  frame?: boolean;
  /** The host's own heading id (a section labelled by it). */
  titleId?: string;
  testId?: string;
}) {
  const ownTitleId = useId();
  const titleId = givenTitleId ?? ownTitleId;
  const subtitleId = useId();
  return (
    <div
      role="group"
      aria-labelledby={embedded ? undefined : titleId}
      aria-label={embedded ? title : undefined}
      aria-describedby={subtitleId}
      data-testid={testId}
      data-tone={tone}
      className={embedded || !frame ? "w-full space-y-3" : "w-full space-y-3 rounded-xl border border-line bg-surface p-4 shadow-sm"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !onBack || event.defaultPrevented) return;
        // The box's own menus, pickers and mention list close first.
        if ((event.target as Element).closest?.('[role="menu"], [role="dialog"], [role="listbox"]')) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      {embedded ? (
        <p id={subtitleId} className="text-label text-ink-muted">
          {subtitle}
        </p>
      ) : (
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${BADGE[tone]}`}>
            <Icon className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            {frame ? (
              <h3 id={titleId} className="font-semibold leading-snug">
                {title}
              </h3>
            ) : (
              <h2 id={titleId} className="font-semibold leading-snug">
                {title}
              </h2>
            )}
            <p id={subtitleId} className="text-label text-ink-muted">
              {subtitle}
            </p>
          </div>
        </div>
      )}
      {children}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3" data-testid="reason-actions">
        {actions}
      </div>
    </div>
  );
}

/** Back: the primary button when the action is destructive (the safe choice), else secondary. */
export function BackButton({ onBack, primary, label = "Back" }: { onBack: () => void; primary: boolean; label?: string }) {
  return (
    <button type="button" className={`${primary ? "btn-primary" : "btn-secondary"} btn-compact inline-flex items-center gap-1.5`} onClick={onBack} data-testid="reason-back">
      <Undo2 aria-hidden="true" className="h-4 w-4" />
      {label}
    </button>
  );
}

/** Opens a reason card from its button, and puts the focus back on that button when Back (or Escape) closes it. */
export function useReasonPanel(initial = false) {
  const [open, setOpen] = useState(initial);
  const opener = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (!open && returning.current) {
      returning.current = false;
      opener.current?.focus();
    }
  }, [open]);
  return {
    open,
    opener,
    show: () => setOpen(true),
    back: () => {
      returning.current = true;
      setOpen(false);
    },
  };
}

/** The reason box for a reason the server keeps as plain text: the same card look, an Emoji picker and the counter. */
export function PlainReasonBox({
  id,
  name,
  label,
  placeholder,
  maxLength,
  required = false,
  minLength,
  rows = 4,
  autoFocus = false,
  invalid = false,
  describedBy,
}: {
  id: string;
  name: string;
  label: string;
  placeholder: string;
  maxLength: number;
  required?: boolean;
  minLength?: number;
  rows?: number;
  autoFocus?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [value, setValue] = useState("");
  const [emoji, setEmoji] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const counterId = useId();
  useEffect(() => {
    if (autoFocus) area.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    // The box empties with its form (after a successful action).
    const form = area.current?.form;
    if (!form) return;
    const reset = () => setValue("");
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);
  useEffect(() => {
    if (!emoji) return;
    const outside = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node) && !emojiButton.current?.contains(event.target as Node)) setEmoji(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [emoji]);
  const insert = (item: string) => {
    const box = area.current;
    if (!box) return;
    const start = box.selectionStart ?? value.length;
    const end = box.selectionEnd ?? value.length;
    const next = (value.slice(0, start) + item + value.slice(end)).slice(0, maxLength);
    setValue(next);
    setEmoji(false);
    requestAnimationFrame(() => {
      box.focus();
      const at = Math.min(start + item.length, next.length);
      box.setSelectionRange(at, at);
    });
  };
  const closeEmoji = () => {
    setEmoji(false);
    emojiButton.current?.focus();
  };
  return (
    <div className="rt-card rounded-lg border border-line bg-surface focus-within:border-primary-600 focus-within:ring-1 focus-within:ring-primary-600" data-testid="plain-reason" data-variant="reason">
      <textarea
        ref={area}
        id={id}
        name={name}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={[counterId, describedBy].filter(Boolean).join(" ")}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        rows={rows}
        maxLength={maxLength}
        minLength={minLength}
        required={required}
        placeholder={placeholder}
        className="block w-full resize-y rounded-t-lg border-0 bg-transparent px-3 py-2 text-body text-ink placeholder:italic placeholder:text-ink-faint focus:outline-none focus:ring-0"
      />
      <div className="relative flex items-center gap-1 px-1.5 py-1">
        <button
          ref={emojiButton}
          type="button"
          title="Emoji"
          aria-label="Emoji"
          aria-haspopup="dialog"
          aria-expanded={emoji}
          data-testid="rt-emoji"
          onClick={() => setEmoji((current) => !current)}
          className={`grid h-8 min-w-8 place-items-center rounded-md px-1 ${emoji ? "bg-surface-muted text-ink" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
        >
          <Smile aria-hidden="true" className="h-4 w-4" />
        </button>
        {emoji && (
          <div
            ref={panel}
            role="dialog"
            aria-label="Emoji"
            className="pop-in popover-surface absolute bottom-full left-0 z-popover mb-1 w-max max-w-[min(22rem,90vw)] p-2"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeEmoji();
              }
            }}
          >
            <div className="grid w-64 max-w-full grid-cols-8 gap-0.5">
              {EMOJI.map((item) => (
                <button key={item} type="button" aria-label={`Insert ${item}`} className="grid h-7 w-7 place-items-center rounded text-[15px] hover:bg-surface-muted" onClick={() => insert(item)}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        )}
        <span className="min-w-0 flex-1" />
        <span id={counterId} className={`shrink-0 px-1 text-caption tabular-nums ${value.length >= maxLength ? "text-danger-600" : "text-ink-faint"}`} data-testid="rt-counter" aria-label={`${value.length} of ${maxLength} characters used`}>
          {value.length} / {maxLength}
        </span>
      </div>
    </div>
  );
}
