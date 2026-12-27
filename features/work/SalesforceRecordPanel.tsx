import { Cloud, ExternalLink, UserX } from "lucide-react";
import { SafeText } from "@/features/ui/SafeText";
import { recordPanelFor } from "@/server/work/salesforce-rules";

// v1.130.0 (D-825): a task a Salesforce rule made shows its record: the key
// fields the rule chose (read live as the integration user, cached 5
// minutes, secrets never read), "Open in Salesforce", and "Assignee not
// matched" when the rule fell back to its fallback person. Shown to anyone
// who may see the task (the task page checks first); read-only.
export async function SalesforceRecordPanel({ taskId }: { taskId: number }) {
  const panel = await recordPanelFor(taskId).catch(() => null);
  if (!panel) return null;
  return (
    <section className="card space-y-3 px-5 py-4" aria-labelledby="salesforce-record" data-testid="salesforce-record-panel">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="salesforce-record" className="flex flex-1 items-center gap-2 font-semibold">
          <Cloud aria-hidden="true" className="h-5 w-5 text-primary-600" />
          Salesforce {panel.objectLabel}
        </h2>
        {panel.url && (
          <a href={panel.url} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-compact inline-flex items-center gap-1" data-testid="open-in-salesforce">
            Open in Salesforce <ExternalLink aria-hidden="true" className="h-4 w-4" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </div>
      <p className="text-caption text-ink-muted">
        Made by the project rule {panel.ruleName ? <>“<SafeText text={panel.ruleName} />”</> : "(since deleted)"} from record <span className="font-mono">{panel.recordId}</span>. Read-only: change the record in Salesforce.
      </p>
      {!panel.assigneeMatched && (
        <p className="flex items-start gap-2 rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600" data-testid="assignee-not-matched">
          <UserX aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          Assignee not matched: no ARS-CMS user matched the record&apos;s person, so the rule&apos;s fallback person got this task.
        </p>
      )}
      {panel.rows.length > 0 && (
        <dl className="grid gap-x-6 gap-y-2 text-label sm:grid-cols-2">
          {panel.rows.map((row) => (
            <div key={row.label} className="min-w-0">
              <dt className="text-caption text-ink-muted">{row.label}</dt>
              <dd className="break-words">
                <SafeText text={row.value} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {panel.note && (
        <p className="text-caption text-ink-muted" role="status" data-testid="salesforce-panel-note">
          {panel.note}
        </p>
      )}
    </section>
  );
}
