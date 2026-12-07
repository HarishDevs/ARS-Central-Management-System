import { FieldLink } from "@/features/ui/FieldLink";
import { displayValue, OPTION_TYPES, type FormField } from "@/server/forms/fields";
import { optionColor } from "@/server/forms/option-colors";
import { ChoicePills } from "@/features/ui/ChoicePill";
import { formatSize } from "@/server/attachments/files";
import { indiaDateTimeText } from "@/server/modules/settings";
import type { RecordFile } from "@/server/modules/files";
import { RichText } from "@/features/work/RichText";

// v1.9.0: shared pieces of the task and information pages (server-rendered).
export function FieldValues({ form, data, names, lookupNames }: { form: readonly FormField[]; data: Record<string, unknown>; names: ReadonlyMap<number, string>; lookupNames: ReadonlyMap<string, string> }) {
  const shown = form.filter((field) => field.type !== "SECTION" && field.type !== "ATTACHMENT" && data[field.key] !== undefined && data[field.key] !== "");
  if (shown.length === 0) return null;
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2" data-testid="field-values">
      {shown.map((field) => (
        <div key={field.key} className="min-w-0">
          <dt className="text-caption font-semibold text-ink-faint">{field.label}</dt>
          <dd className="break-words">
            {field.type === "URL" ? (
              // v1.113.0 (D-659): only a safe http / https value becomes a link (never javascript: etc.).
              <FieldLink value={data[field.key]} />
            ) : OPTION_TYPES.includes(field.type) && field.optionColors ? (
              // v1.47.0: coloured choice values (Form Designer option colours).
              <ChoicePills values={choiceValues(field, data[field.key])} />
            ) : field.type === "LONG_TEXT" && typeof data[field.key] === "string" ? (
              // v1.114.0 (owner): long text shows its formatting.
              <RichText text={String(data[field.key])} />
            ) : (
              <span className="whitespace-pre-wrap">{displayValue(field, data[field.key], names, lookupNames)}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// v1.47.0: a choice field's stored value(s) with each option's colour.
export function choiceValues(field: FormField, value: unknown): { label: string; color: string | null }[] {
  return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string" && item !== "").map((item) => ({ label: item, color: optionColor(field, item) }));
}

export function FileLinks({ files, label = "Files" }: { files: readonly RecordFile[]; label?: string }) {
  if (files.length === 0) return null;
  return (
    <div>
      {label && <h3 className="mb-1 text-label font-semibold">{label}</h3>}
      <ul className="space-y-1" data-testid="record-files">
        {files.map((file) => (
          <li key={file.id} className="text-label">
            <a href={`/api/files/${file.id}`} className="link">
              {file.name}
            </a>
            <span className="text-ink-muted">
              {" "}
              · {formatSize(file.size)} · {file.uploadedByName}
              {file.purpose === "EVIDENCE" ? " · completion evidence" : ""}
              {file.purpose === "INTERNAL" ? " · internal (not shown to the requester)" : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface HistoryEntry {
  id: number;
  when: Date;
  who: string | null;
  what: string;
  detail?: string | null;
}

export function HistoryList({ entries }: { entries: readonly HistoryEntry[] }) {
  if (entries.length === 0) return <p className="text-label text-ink-muted">Nothing yet.</p>;
  return (
    <ol className="space-y-3" data-testid="record-history">
      {entries.map((entry) => (
        <li key={entry.id} className="border-l-2 border-line pl-3">
          <p className="text-label">
            <span className="font-medium">{entry.what}</span>
            <span className="text-ink-muted">
              {" "}
              · {entry.who ?? "System"} · {indiaDateTimeText(entry.when)}
            </span>
          </p>
          {entry.detail && <RichText text={entry.detail} className="text-label text-ink-muted" />}
        </li>
      ))}
    </ol>
  );
}
