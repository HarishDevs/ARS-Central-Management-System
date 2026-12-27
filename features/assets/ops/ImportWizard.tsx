"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/features/ui/Display";
import { guardCall, ResultMessage } from "@/features/ui/form";
import type { ActionResult } from "@/lib/http/action-result";

// v1.128.0 (spec §13): the Excel import wizard. Upload -> sheet -> column
// mapping -> preview (every row with its problems) -> import -> summary.
// The file stays in the browser and is sent again with each step; the server
// reads, checks and (on import) checks everything again in one transaction.

type Action = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

interface PreviewRow {
  line: number;
  action: "create" | "update" | "error";
  assetTag: string | null;
  name: string;
  problems: string[];
  flags: string[];
  assign: boolean;
}
interface PreviewData {
  fileName: string;
  sheets: string[];
  sheet: number;
  header: string[];
  mapping: Record<string, number | null>;
  targets: { key: string; label: string; required: boolean; hint: string | null }[];
  counts: { total: number; create: number; update: number; error: number; flagged: number };
  alreadyImported: string | null;
  rows: PreviewRow[];
}

const ACCEPT = ".xlsx,.xlsm,.csv,.tsv,.txt";
const SHOWN = 300;

export function ImportWizard({ preview, run }: { preview: Action; run: Action }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [data, setData] = useState<PreviewData | null>(null);
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [busy, setBusy] = useState<"preview" | "import" | "report" | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [done, setDone] = useState<Record<string, unknown> | null>(null);
  const [only, setOnly] = useState<"all" | "error" | "flagged">("all");
  const [mapped, setMapped] = useState(false);

  const form = (sheet: number, withMapping: Record<string, number | null> | null) => {
    const body = new FormData();
    if (file) body.set("file", file);
    body.set("sheet", String(sheet));
    if (withMapping) body.set("mapping", JSON.stringify(withMapping));
    return body;
  };

  async function check(sheet: number, withMapping: Record<string, number | null> | null) {
    if (!file) return;
    setBusy("preview");
    setDone(null);
    const answer = await guardCall(() => preview(null, form(sheet, withMapping)));
    setBusy(null);
    if (!answer.ok || !answer.data) {
      setResult(answer);
      return;
    }
    setResult(null);
    const next = answer.data as unknown as PreviewData;
    setData(next);
    setMapping(next.mapping);
    setMapped(true); // the preview shown matches these columns
  }

  async function importNow() {
    if (!file || !data) return;
    setBusy("import");
    const answer = await guardCall(() => run(null, form(data.sheet, mapping)));
    setBusy(null);
    setResult(answer);
    if (answer.ok) {
      setDone(answer.data ?? {});
      router.refresh();
    }
  }

  async function report() {
    if (!file || !data) return;
    setBusy("report");
    try {
      const response = await fetch("/api/it-assets/import", { method: "POST", body: form(data.sheet, mapping) });
      if (!response.ok) {
        setResult({ ok: false, message: "The error report couldn't be made. Try again." });
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${data.fileName.replace(/\.[^.]+$/, "")}-error-report.xlsx`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(null);
    }
  }

  const rows = data ? data.rows.filter((row) => (only === "all" ? true : only === "error" ? row.action === "error" : row.flags.length > 0)) : [];
  const importable = data ? data.counts.create + data.counts.update : 0;

  return (
    <div className="space-y-4" data-testid="import-wizard">
      <section className="card space-y-3 px-4 py-4" aria-labelledby="step1">
        <h2 id="step1" className="text-body font-semibold">
          1. Choose the file
        </h2>
        <p className="text-label text-ink-muted">Excel (.xlsx) or CSV, at most 2 MB and 2,000 rows. The first row holds the column names.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="file"
            accept={ACCEPT}
            aria-label="Import file"
            data-testid="import-file"
            className="field-input max-w-md"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setData(null);
              setDone(null);
              setResult(null);
            }}
          />
          <button type="button" className="btn-primary btn-compact" disabled={!file || busy !== null} onClick={() => void check(0, null)} data-testid="import-check">
            {busy === "preview" ? "Checking…" : "Check file"}
          </button>
        </div>
      </section>

      {!done && <ResultMessage result={result} />}

      {data && !done && (
        <>
          {data.sheets.length > 1 && (
            <section className="card space-y-2 px-4 py-4" aria-labelledby="step2">
              <h2 id="step2" className="text-body font-semibold">
                2. Choose the sheet
              </h2>
              <select className="field-input max-w-sm" value={data.sheet} aria-label="Sheet" onChange={(event) => void check(Number(event.target.value), null)} disabled={busy !== null} data-testid="import-sheet">
                {data.sheets.map((sheet, index) => (
                  <option key={sheet} value={index}>
                    {sheet}
                  </option>
                ))}
              </select>
            </section>
          )}

          <section className="card space-y-3 px-4 py-4" aria-labelledby="step3">
            <h2 id="step3" className="text-body font-semibold">
              {data.sheets.length > 1 ? "3." : "2."} Match the columns
            </h2>
            <p className="text-label text-ink-muted">Columns are matched by their names. Change any match, then check again.</p>
            <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.targets.map((target) => (
                <label key={target.key} className="text-label">
                  <span className="field-label">
                    {target.label}
                    {target.required && <span className="text-danger-600"> *</span>}
                  </span>
                  <select
                    className="field-input"
                    value={mapping[target.key] ?? ""}
                    onChange={(event) => {
                      setMapping((current) => ({ ...current, [target.key]: event.target.value === "" ? null : Number(event.target.value) }));
                      setMapped(false);
                    }}
                    title={target.hint ?? undefined}
                    data-testid={`map-${target.key}`}
                  >
                    <option value="">Not imported</option>
                    {data.header.map((name, index) => (
                      <option key={index} value={index}>
                        {name || `Column ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            {!mapped && (
              <button type="button" className="btn-secondary btn-compact" disabled={busy !== null} onClick={() => void check(data.sheet, mapping)} data-testid="import-recheck">
                {busy === "preview" ? "Checking…" : "Check again with these columns"}
              </button>
            )}
          </section>

          <section className="card space-y-3 px-4 py-4" aria-labelledby="step4">
            <h2 id="step4" className="text-body font-semibold">
              {data.sheets.length > 1 ? "4." : "3."} Preview
            </h2>
            <p className="text-label" data-testid="import-counts">
              {data.counts.total} rows: <strong>{data.counts.create}</strong> new, <strong>{data.counts.update}</strong> updates, <strong className={data.counts.error ? "text-danger-600" : ""}>{data.counts.error}</strong> with problems (not imported)
              {data.counts.flagged ? `, ${data.counts.flagged} imported without assignment for verification` : ""}.
            </p>
            {data.alreadyImported && (
              <p className="rounded-md border border-warning-200 bg-warning-50 px-3 py-2 text-label text-warning-700" role="alert">
                This file was already imported as {data.alreadyImported}. Reverse that batch first, or import a corrected file.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap gap-1" role="group" aria-label="Show rows">
                {(
                  [
                    ["all", "All rows"],
                    ["error", "With problems"],
                    ["flagged", "For verification"],
                  ] as const
                ).map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={only === key} onClick={() => setOnly(key)} className={`rounded-full border px-3 py-1 text-label ${only === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
                    {label}
                  </button>
                ))}
              </div>
              {(data.counts.error > 0 || data.counts.flagged > 0) && (
                <button type="button" className="btn-secondary btn-compact" disabled={busy !== null} onClick={() => void report()} data-testid="import-error-report">
                  {busy === "report" ? "Preparing…" : "Download error report"}
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="data-table" data-testid="import-preview">
                <caption className="sr-only">Rows of the file and what happens to each</caption>
                <thead>
                  <tr>
                    <th scope="col">Row</th>
                    <th scope="col">Result</th>
                    <th scope="col">Asset ID</th>
                    <th scope="col">Name</th>
                    <th scope="col">Problems / notes</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((row) => (
                    <tr key={row.line}>
                      <td className="tabular-nums">{row.line}</td>
                      <td>{row.action === "error" ? <Badge tone="danger">Not imported</Badge> : row.action === "update" ? <Badge tone="info">Update</Badge> : <Badge tone="success">New</Badge>}</td>
                      <td className="font-mono">{row.assetTag ?? (row.action === "create" ? "(new)" : "—")}</td>
                      <td>{row.name || "—"}</td>
                      <td>
                        {row.problems.length > 0 && (
                          <ul className="list-disc pl-4 text-danger-600">
                            {row.problems.map((problem, index) => (
                              <li key={index}>{problem}</li>
                            ))}
                          </ul>
                        )}
                        {row.flags.length > 0 && <p className="text-warning-700">{row.flags.join(" ")}</p>}
                        {row.assign && <p className="text-ink-muted">Allocated to the employee on import.</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > SHOWN && <p className="text-caption text-ink-muted">Showing the first {SHOWN} of {rows.length} rows. The error report lists every row with a problem.</p>}
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <button type="button" className="btn-primary" disabled={busy !== null || importable === 0 || !mapped || Boolean(data.alreadyImported)} onClick={() => void importNow()} data-testid="import-run">
                {busy === "import" ? "Importing…" : `Import ${importable} row${importable === 1 ? "" : "s"}`}
              </button>
              <span className="text-caption text-ink-muted">{!mapped ? "Check again with the changed columns first." : "All valid rows are imported together, or none if anything fails."}</span>
            </div>
          </section>
        </>
      )}

      {done && (
        <section className="card space-y-2 px-4 py-4" aria-live="polite" data-testid="import-summary">
          <h2 className="text-body font-semibold">Imported</h2>
          <p className="text-body">{result?.message}</p>
          {typeof done.batchId === "number" && (
            <a href={`/api/it-assets/import?type=report&batch=${done.batchId}`} className="btn-secondary btn-compact">
              Download the batch&apos;s error report
            </a>
          )}
        </section>
      )}
    </div>
  );
}
