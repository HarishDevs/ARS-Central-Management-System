"use client";

import { useState } from "react";
import { sendOverduePreviewAction, sendOverdueWhatsAppPreviewAction } from "@/app/superadmin/security/general/actions";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { Hint } from "@/features/ui/Hint";
import { SafeText } from "@/features/ui/SafeText";

// v1.100.0 (D-520): check the daily overdue report before switching it on.
// Pick a person: Show in the browser, Download the PDF, or Email it to me
// (only to the Super Admin's own address; the person and their manager get nothing).
export function OverduePreviewPanel({ people, email }: { people: { id: number; label: string }[]; email: string }) {
  const [userId, setUserId] = useState("");
  const { result, pending, onSubmit } = useActionForm(sendOverduePreviewAction);
  // v1.110.0 (D-640): the WhatsApp messages, to the Super Admin's own number only.
  const wa = useActionForm(sendOverdueWhatsAppPreviewAction);
  const href = (format: "html" | "pdf" | "team-pdf") => `/api/superadmin/overdue-report/preview?userId=${encodeURIComponent(userId)}&format=${format}`;
  return (
    <section className="card" data-testid="overdue-preview">
      <div className="flex items-center gap-1.5 border-b border-line px-5 py-4">
        <h2 className="font-semibold">Daily overdue report: send me a preview</h2>
        <Hint text="Builds the report a person would get today (their own overdue items only, as the email and the PDF show them). Nothing is sent to the person or their manager, and nothing is logged as sent." align="start" />
      </div>
      <form onSubmit={onSubmit} className="space-y-3 px-5 py-5">
        <label className="block text-label font-medium" htmlFor="overdue-preview-user">
          Person
        </label>
        <select id="overdue-preview-user" name="userId" className="field-input w-full max-w-md" value={userId} onChange={(event) => setUserId(event.target.value)} required>
          <option value="">Choose a person…</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.label}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap items-center gap-3">
          <a className={`btn-secondary btn-compact${userId ? "" : " pointer-events-none opacity-50"}`} aria-disabled={!userId} href={userId ? href("html") : undefined} target="_blank" rel="noopener" data-testid="overdue-preview-html">
            Show in the browser
          </a>
          <a className={`btn-secondary btn-compact${userId ? "" : " pointer-events-none opacity-50"}`} aria-disabled={!userId} href={userId ? href("pdf") : undefined} data-testid="overdue-preview-pdf">
            Download the PDF
          </a>
          <a className={`btn-secondary btn-compact${userId ? "" : " pointer-events-none opacity-50"}`} aria-disabled={!userId} href={userId ? href("team-pdf") : undefined} data-testid="overdue-preview-team-pdf">
            Download their team PDF
          </a>
          <SubmitButton pending={pending} variant="secondary" className="btn-compact">
            Email it to me
          </SubmitButton>
          <span className="text-label text-ink-muted">
            to <SafeText text={email} />
          </span>
        </div>
        <ResultMessage result={result} inline />
      </form>
      <form onSubmit={wa.onSubmit} className="space-y-3 border-t border-line px-5 py-5" data-testid="overdue-preview-whatsapp">
        <input type="hidden" name="userId" value={userId} />
        <fieldset className="space-y-2">
          <legend className="text-label font-medium">WhatsApp preview (to your own WhatsApp number, with the templates set in Connections → WhatsApp)</legend>
          <label className="flex items-center gap-2 text-label">
            <input type="radio" name="kind" value="SELF" defaultChecked /> The person&apos;s own overdue report
          </label>
          <label className="flex items-center gap-2 text-label">
            <input type="radio" name="kind" value="TEAM" /> Their team summary (everyone below them)
          </label>
        </fieldset>
        <SubmitButton pending={wa.pending} variant="secondary" className="btn-compact">
          WhatsApp it to me
        </SubmitButton>
        <ResultMessage result={wa.result} inline />
      </form>
    </section>
  );
}
