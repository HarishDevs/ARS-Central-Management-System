import Link from "next/link";
import { MessageSquareWarning } from "lucide-react";
import { RequestForm } from "@/features/requests/RequestForm";
import { RichText } from "@/features/work/RichText";
import { SafeText } from "@/features/ui/SafeText";
import { isRichHtml } from "@/lib/richtext/detect";
import { formatDateTime } from "@/lib/format/date";
import { loadRequestView } from "@/server/approvals/view";
import { loadFieldLookups } from "@/lib/db/repositories/lookups.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { personLabel } from "@/lib/people/label";
import { itemFlags } from "@/lib/db/repositories/archive.repository";
import { hasModule } from "@/server/modules/modules";
import type { AuthenticatedUser } from "@/types/auth";
import type { TaskRecord } from "@/lib/db/repositories/tasks.repository";

// v1.127.0 (D-765, owner: "the Changes provision should be provided in the task
// itself so the requestor can make the changes in the task itself and
// resubmit"). On a "Make changes" task: what the approver asked, the respond-by,
// and, for the requester while the request waits for their changes, the
// request's own edit form (the same RequestForm in resubmit mode, posting to the
// same resubmitAction → resubmitRequest as the request page: same checks,
// permissions, files, history, messages and audit). Resubmitting closes this
// task. Anyone else on the task (the approver, the requester's manager, IT) sees
// the request's state and a link to it. Shown only to people who may see the request.
export async function ChangesTaskPanel({ task, user }: { task: TaskRecord; user: AuthenticatedUser }) {
  if (!task.relatedRequestId) return null;
  const view = await loadRequestView(task.relatedRequestId, { id: user.id, roles: user.roles }).catch(() => null);
  if (!view) return null;
  const flags = await itemFlags("REQUEST", view.id);
  const waiting = view.status === "CHANGES_REQUIRED" && view.changesComment !== null;
  // As on the request page: without the Approvals module, or archived, it is read-only (D-434, D-456).
  const canResubmit = waiting && view.canResubmit && !flags.archivedAt && hasModule(user, "APPROVAL");
  const open = ["OPEN", "IN_PROGRESS", "BLOCKED"].includes(task.status);
  const [lookups, people] = canResubmit
    ? await Promise.all([
        view.form.some((field) => field.type === "LOOKUP") ? loadFieldLookups() : Promise.resolve(undefined),
        view.form.some((field) => field.type === "PERSON") ? listActiveUserOptions().then((rows) => rows.map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))) : Promise.resolve([]),
      ])
    : [undefined, []];
  const requestLink = (
    <Link href={`/users/requests/${view.id}`} className="link font-mono">
      {view.requestNo}
    </Link>
  );
  return (
    <section className="card border-warning-600/40" aria-labelledby="changes-requested" data-testid="changes-task-panel">
      <div className="space-y-2 px-5 py-4">
        <h2 id="changes-requested" className="flex items-center gap-2 font-semibold">
          <MessageSquareWarning aria-hidden="true" className="h-5 w-5 text-warning-600" />
          Changes requested
        </h2>
        {waiting ? (
          <>
            <div className="rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600">
              What to change: {isRichHtml(view.changesComment!) ? <RichText text={view.changesComment!} className="mt-1" /> : <SafeText text={view.changesComment!} />}
              {view.changesRespondBy && (
                <p className="mt-1 font-medium" data-testid="changes-task-respond-by">
                  Respond by {formatDateTime(view.changesRespondBy)}
                  {view.changesRespondByDefault ? " (the default: no date could be chosen where it was sent back)" : ""}
                </p>
              )}
            </div>
            <p className="text-label text-ink-muted" data-testid="changes-task-closes">
              {open ? "Closes when you resubmit. " : ""}
              {canResubmit ? (
                <>Change the details below and press Resubmit for approval, or open the request {requestLink} to do it there.</>
              ) : (
                <>Waiting for {view.requesterName} to make the changes and resubmit {requestLink}.</>
              )}
            </p>
          </>
        ) : (
          <p className="text-label text-ink-muted" data-testid="changes-task-closes">
            {task.status === "COMPLETED" ? "Done: the changes were resubmitted on " : task.status === "CANCELLED" ? "Cancelled: no changes are needed now on " : "The request is no longer waiting for changes: "}
            {requestLink}. The history below says why.
          </p>
        )}
      </div>
      {canResubmit && (
        <div className="border-t border-line" data-testid="changes-task-form">
          <RequestForm
            mode="resubmit"
            requestId={view.id}
            fields={view.form}
            people={people}
            initial={view.rawFields}
            lookups={lookups}
            existingFiles={Object.fromEntries(view.fields.filter((field) => field.files).map((field) => [field.key, field.files!.length]))}
            submitLabel="Resubmit for approval"
          />
        </div>
      )}
    </section>
  );
}
