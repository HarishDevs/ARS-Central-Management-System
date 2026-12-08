"use client";

import { useMemo, useState } from "react";
import { ArrowUpDown, Check, ChevronDown } from "lucide-react";
import { Menu } from "@/features/ui/Menu";
import { isRichHtml } from "@/lib/richtext/detect";
import { RichText } from "@/features/work/RichText";
import { RelativeTime } from "@/features/ui/RelativeTime";

// v1.52.1 (owner: "activity of the task shown separately", Asana's task
// page): Comments and All activity are two tabs over one card.
// v1.52.2 (owner: "shown like Asana activity"): All activity reads like
// Asana: a round badge with the person's initials, "Name did this · when",
// comments in full with their formatting, completion with a green tick, and
// runs of small updates folded under "Show N previous updates".
export interface ActivityEntry {
  id: number;
  when: string; // ISO
  who: string | null;
  what: string;
  detail: string | null;
  kind?: "comment" | "done" | "created" | "update";
}

// "Today at 2:27 pm", "Yesterday at 3:41 pm", "28 Oct at 9:05 am": <RelativeTime kind="daytime">
// draws it after mount (v1.89.0 D-425, ERR-01; the server and first paint show "28 Oct 2026, 9:05 am").

const initialsOf = (name: string | null) =>
  (name ?? "ARS")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

type Row = { kind: "entry"; entry: ActivityEntry } | { kind: "fold"; key: string; entries: ActivityEntry[] };

// Three or more updates in a row: the earlier ones fold, the last one shows.
function fold(entries: ActivityEntry[]): Row[] {
  const rows: Row[] = [];
  let run: ActivityEntry[] = [];
  const close = () => {
    if (run.length >= 3) {
      rows.push({ kind: "fold", key: `fold-${run[0]!.id}`, entries: run.slice(0, -1) });
      rows.push({ kind: "entry", entry: run.at(-1)! });
    } else for (const entry of run) rows.push({ kind: "entry", entry });
    run = [];
  };
  for (const entry of entries) {
    if ((entry.kind ?? "update") === "update") run.push(entry);
    else {
      close();
      rows.push({ kind: "entry", entry });
    }
  }
  close();
  return rows;
}

function Badge({ entry }: { entry: ActivityEntry }) {
  if (entry.kind === "done")
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-success-solid text-on-solid" aria-hidden="true">
        <Check className="h-4 w-4" />
      </span>
    );
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary-50 text-caption font-semibold text-primary-700" aria-hidden="true">
      {initialsOf(entry.who)}
    </span>
  );
}

function Entry({ entry }: { entry: ActivityEntry }) {
  const kind = entry.kind ?? "update";
  const verb = entry.what.charAt(0).toLowerCase() + entry.what.slice(1);
  const time = (
    <span className="text-caption text-ink-muted">
      {" "}
      · <RelativeTime at={entry.when} kind="daytime" />
    </span>
  );
  // v1.118.0 (D-687): a block / reopen / cancel / reassign reason written with
  // the editor is drawn formatted under the line, never as its tags.
  if (kind === "update" && entry.detail && isRichHtml(entry.detail))
    return (
      <div className="pl-10 text-caption text-ink-muted">
        <p>
          <span className="font-semibold text-ink">{entry.who ?? "ARS"}</span> {verb}
          {time}
        </p>
        <RichText text={entry.detail} className="mt-0.5 text-label" />
      </div>
    );
  if (kind === "update")
    return (
      <p className="pl-10 text-caption text-ink-muted">
        <span className="font-semibold text-ink">{entry.who ?? "ARS"}</span> {verb}
        {entry.detail ? `: ${entry.detail}` : ""}
        {time}
      </p>
    );
  return (
    <div className="flex gap-3">
      <Badge entry={entry} />
      <div className="min-w-0 flex-1">
        <p className="text-label">
          <span className={`font-semibold ${kind === "done" ? "text-success-600" : ""}`}>{entry.who ?? "ARS"}</span> <span className={kind === "done" ? "text-success-600" : ""}>{kind === "comment" ? "commented" : kind === "created" ? "created this task" : verb}</span>
          {time}
        </p>
        {kind === "comment" && entry.detail && <RichText text={entry.detail} className="mt-1 text-body" />}
        {kind !== "comment" && entry.detail && <RichText text={entry.detail} className="mt-0.5 text-label text-ink-muted" />}
      </div>
    </div>
  );
}

export function TaskActivity({ comments, commentCount, activity }: { comments: React.ReactNode; commentCount: number; activity: ActivityEntry[] }) {
  const [tab, setTab] = useState<"comments" | "activity">("comments");
  const [oldest, setOldest] = useState(true);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const rows = useMemo(() => fold([...activity].sort((a, b) => (oldest ? 1 : -1) * (new Date(a.when).getTime() - new Date(b.when).getTime() || a.id - b.id))), [activity, oldest]);
  const tabClass = (on: boolean) => `rounded-md px-3 py-1.5 text-label font-medium ${on ? "bg-primary-50 text-primary-700" : "text-ink-muted hover:text-ink"}`;
  return (
    <div className="space-y-3" data-testid="task-activity">
      <div className="flex flex-wrap items-center gap-1 border-b border-line pb-2">
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Comments and activity">
        <button type="button" role="tab" aria-selected={tab === "comments"} className={tabClass(tab === "comments")} onClick={() => setTab("comments")}>
          Comments{commentCount > 0 ? ` (${commentCount})` : ""}
        </button>
        <button type="button" role="tab" aria-selected={tab === "activity"} className={tabClass(tab === "activity")} onClick={() => setTab("activity")}>
          All activity
        </button>
      </div>
        {/* v1.72.0 (D-387, spec PV §13.2 "Oldest" sort options): a dropdown. */}
        {tab === "activity" && (
          <span className="ml-auto">
            <Menu
              label={`Order of activity: ${oldest ? "oldest first" : "newest first"}`}
              trigger={
                <span className="inline-flex items-center gap-1 text-ink-muted">
                  <ArrowUpDown aria-hidden="true" className="h-4 w-4" /> {oldest ? "Oldest first" : "Newest first"} <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                </span>
              }
              buttonClass="rounded px-2 py-1 text-label hover:bg-surface-muted"
              menuClass="w-44"
              testId="activity-order"
              items={[
                { kind: "radio", label: "Oldest first", checked: oldest, onSelect: () => setOldest(true) },
                { kind: "radio", label: "Newest first", checked: !oldest, onSelect: () => setOldest(false) },
              ]}
            />
          </span>
        )}
      </div>
      <div role="tabpanel" hidden={tab !== "comments"}>
        {comments}
      </div>
      <div role="tabpanel" hidden={tab !== "activity"} className="card px-5 py-4">
        {rows.length === 0 ? (
          <p className="text-label text-ink-muted">Nothing yet.</p>
        ) : (
          <ol className="space-y-3" data-testid="record-history">
            {rows.map((row) =>
              row.kind === "entry" ? (
                <li key={row.entry.id}>
                  <Entry entry={row.entry} />
                </li>
              ) : opened.has(row.key) ? (
                row.entries.map((entry) => (
                  <li key={entry.id}>
                    <Entry entry={entry} />
                  </li>
                ))
              ) : (
                <li key={row.key} className="pl-10">
                  <button type="button" className="link text-label font-medium" onClick={() => setOpened((current) => new Set([...current, row.key]))}>
                    Show {row.entries.length} previous update{row.entries.length === 1 ? "" : "s"}
                  </button>
                </li>
              ),
            )}
          </ol>
        )}
        {tab === "activity" && (
          <button type="button" onClick={() => setTab("comments")} className="link mt-4 text-label">
            Add a comment
          </button>
        )}
      </div>
    </div>
  );
}
