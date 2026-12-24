import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { PageHeader } from "@/features/shell/PageHeader";
import { BackLink } from "@/features/ui/BackLink";
import { Badge } from "@/features/ui/Display";
import { SafeText } from "@/features/ui/SafeText";
import { RichEditor } from "@/features/ui/RichEditor";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { DateField } from "@/features/ui/DateField";
import { ControlActionForm } from "@/features/superadmin/ControlForms";
import { AddApproverFields, AddStepFields } from "@/features/superadmin/ControlStepFields";
import { listApproverOptions } from "@/lib/db/repositories/approvers.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { findRequest, findWorkflowVersion, userNames } from "@/lib/db/repositories/approvals.repository";
import { daysUntilPurge } from "@/lib/db/repositories/superadmin-bin.repository";
import { personLabel } from "@/lib/people/label";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { ALL_TASK_PRIORITIES, TICKET_PRIORITIES } from "@/server/modules/settings";
import { loadControlItem, MODULE_LABEL, type ControlModule } from "@/server/superadmin/control/service";
import { addStepAnchors, lastDecision, rollbackTargets, type RollbackTarget } from "@/server/engine";
import { rollbackImpact, type RollbackImpact } from "@/server/approvals/rollback-impact";

export const metadata: Metadata = { title: "Control panel item" };
export const dynamic = "force-dynamic";

const SLUG: Record<string, ControlModule> = {
  request: "REQUEST",
  task: "TASK",
  ticket: "TICKET",
};
// Fields the panel edits as plain values (the rest stay as they are).
const EDITABLE = new Set(["TEXT", "LONG_TEXT", "NUMBER", "CURRENCY", "DATE", "URL", "CHOICE", "RADIO"]);

// v1.121.0 (D-714, D-716): the steps a rollback can go back to, and what was already set off.
const STEP_TONE: Partial<Record<RollbackTarget["status"], "success" | "warning" | "danger" | "neutral" | "info">> = { APPROVED: "success", ACTIVE: "info", BLOCKED: "warning", REJECTED: "danger", SKIPPED: "neutral", CANCELLED: "neutral" };
const DECISION_WORD: Record<string, string> = { APPROVED: "Approved", REJECTED: "Rejected", CHANGES_REQUESTED: "Sent back" };
function stepStatus(target: RollbackTarget): string {
  if (target.status === "APPROVED") return target.work ? "Done" : "Approved";
  return { ACTIVE: "Waiting now", BLOCKED: "Blocked", REJECTED: "Rejected", SKIPPED: "Skipped", CANCELLED: "Closed", WAITING: "Not reached" }[target.status];
}
const TASK_WORD: Record<string, string> = { OPEN: "open", IN_PROGRESS: "in progress", BLOCKED: "blocked", COMPLETED: "done", CANCELLED: "cancelled" };
function ImpactList({ impact }: { impact: RollbackImpact }) {
  const lines = [
    ...impact.workTasks.map((task) => `Work task ${task.taskNo} (${TASK_WORD[task.status] ?? task.status}${task.assignee ? `, ${task.assignee}` : ""}): ${task.status === "COMPLETED" ? "stays done" : task.kind === "STEP" ? "carried over if the same person is asked again; otherwise cancelled if untouched, kept if work started" : "kept as it is"}`),
    ...impact.amendments.map((entry) => `Amendment ${entry.requestNo} (${entry.status.toLowerCase().replace(/_/g, " ")}): a separate request, not changed`),
    ...impact.followUps.map((entry) => `Follow-up ${entry.requestNo} (${entry.status.toLowerCase().replace(/_/g, " ")}): a separate request, not changed`),
    ...(impact.validUntil ? [`Valid until ${formatIndiaTime(impact.validUntil)}: cleared while it is open; set again when it is approved again`] : []),
    ...(impact.approvedNoticeSent ? ["The \u201capproved\u201d message was already sent; it is sent again only if it is approved again"] : []),
    ...(impact.automationSends ? [`${impact.automationSends} automation message${impact.automationSends === 1 ? "" : "s"} already sent: not sent again`] : []),
  ];
  return (
    <div className="rounded-md border border-line bg-surface px-3 py-2" data-testid="rollback-impact">
      <p className="text-label font-semibold">Already set off by this request</p>
      {lines.length === 0 ? (
        <p className="text-caption text-ink-muted">Nothing yet: no work tasks, amendments, follow-ups or approval notices.</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5 text-caption text-ink-muted">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-caption text-ink-muted">A rollback undoes none of this, and approving again repeats none of it.</p>
    </div>
  );
}

// v1.94.0 (D-451..D-457): one item in the Super Admin control panel: what it
// is, then Modify (logged override), Archive / Un-archive and Move to the bin,
// each with a required reason. Every check runs again on the server.
export default async function ControlItemPage({ params }: { params: Promise<{ module: string; id: string }> }) {
  const { user } = await requireArea("superadmin");
  const { module: slug, id: rawId } = await params;
  const kind = SLUG[slug];
  const id = /^\d{1,12}$/.test(rawId) ? Number(rawId) : null;
  if (!kind || !id) notFound();
  const item = await loadControlItem(kind, id, user);
  if (!item) notFound();
  const people = (await listActiveUserOptions()).map((person) => ({
    id: person.id,
    label: personLabel(person),
    detail: person.departmentName ?? undefined,
  }));
  const hidden = { module: kind, id: item.id };
  const locked = Boolean(item.binned || item.deleted);
  const ownRequest = kind === "REQUEST" && item.ownerId === user.id;

  // Requests: the open approvals and steps, and the form, for the override forms.
  const request = kind === "REQUEST" && !locked ? await findRequest(item.id) : null;
  const version = request ? await findWorkflowVersion(request.workflowVersionId) : null;
  const labelOf = (nodeId: string) => version?.definition.nodes.find((node) => node.id === nodeId)?.label ?? nodeId;
  const pending = request ? request.state.tasks.filter((task) => task.status === "PENDING") : [];
  const names = await userNames(pending.map((task) => task.approverId));
  const activeSteps = request
    ? Object.entries(request.state.nodes)
        .filter(([nodeId, node]) => (node.status === "ACTIVE" || node.status === "BLOCKED") && version?.definition.nodes.find((candidate) => candidate.id === nodeId)?.kind === "APPROVAL")
        .map(([nodeId]) => nodeId)
    : [];
  // v1.124.0 (D-735): Add an approver offers, per step, only people the server
  // accepts: approver-eligible for an approval step (anyone active for a work
  // step), never the requester or someone already on that step this round.
  const approverPeople = request
    ? (await listApproverOptions()).filter((person) => person.id !== item.ownerId).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))
    : [];
  const everyone = people.filter((person) => person.id !== item.ownerId);
  const addApproverSteps = request
    ? activeSteps.map((nodeId) => {
        const node = version?.definition.nodes.find((candidate) => candidate.id === nodeId);
        return {
          nodeId,
          label: labelOf(nodeId),
          work: node?.kind === "APPROVAL" && node.mode === "WORK",
          blocked: request.state.nodes[nodeId]?.status === "BLOCKED",
          onStep: [
            ...new Set(
              request.state.tasks
                .filter((task) => task.nodeId === nodeId && task.round === request.state.round && task.status !== "CANCELLED" && task.status !== "NOT_REQUIRED")
                .flatMap((task) => [task.approverId, ...(task.decidedBy ? [task.decidedBy] : [])]),
            ),
          ],
        };
      })
    : [];
  // v1.124.0 (D-736, D-737): where a new step can go (steps not decided yet).
  const anchors = request && version ? addStepAnchors(version.definition, request.state) : [];
  const editable = version ? version.form.filter((field) => EDITABLE.has(field.type)) : [];
  // v1.121.0 (D-714, D-715): Roll back to step / Undo last decision, with what it already set off.
  const targets = request && version ? rollbackTargets(version.definition, request.state) : [];
  const last = request ? lastDecision(request.state) : null;
  const impact = request && !ownRequest && !item.archivedAt ? await rollbackImpact(item.id) : null;
  const deciders = await userNames([...targets.flatMap((target) => target.decisions.flatMap((entry) => [entry.approverId, ...(entry.decidedBy ? [entry.decidedBy] : [])])), ...(last ? [last.approverId, last.decidedBy ?? last.approverId] : [])]);
  const who = (id: number | undefined) => (id === undefined ? "" : (deciders.get(id) ?? `#${id}`));
  const lastWork = last ? version?.definition.nodes.some((node) => node.id === last.nodeId && node.kind === "APPROVAL" && node.mode === "WORK") : false;
  const raw = (key: string) => {
    const value = request?.formData[key];
    return value === undefined || value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  };

  return (
    <>
      <BackLink fallback="/superadmin/control" label="Control panel" />
      <PageHeader
        title={`${MODULE_LABEL[kind]} ${item.number}`}
        description="Every change needs a reason, is recorded in the item's own history as changed by Super Admin and in the audit log, and the people involved are told."
      />
      <div className="space-y-6" data-testid="control-item">
        <section className="card space-y-2 px-5 py-4" aria-label="The item">
          <p className="text-heading font-semibold">
            <SafeText text={item.title} />
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="primary">{item.statusLabel}</Badge>
            {item.archivedAt && <Badge tone="neutral">Archived</Badge>}
            {item.binned && <Badge tone="danger">In Deleted items</Badge>}
            {item.deleted && !item.binned && <Badge tone="warning">Deleted by its creator</Badge>}
            {item.onBehalfByName && <Badge tone="info">Created by Super Admin on behalf of {item.ownerName}</Badge>}
          </div>
          <p className="text-label text-ink-muted">
            {kind === "REQUEST" ? "Raised by" : kind === "TASK" ? "Created by" : "Raised by"} {item.ownerName}
            {item.assigneeName ? ` · assigned to ${item.assigneeName}` : ""} · {formatIndiaTime(item.createdAt)}
          </p>
          {item.linkedTo && <p className="text-label text-ink-muted">This task is {item.linkedTo}: its status and assignee change there.</p>}
          {!locked && (
            <p>
              <Link href={item.href} className="link text-label" data-testid="open-item">
                Open its page (history, comments, files)
              </Link>
            </p>
          )}
          {item.binned && (
            <p className="text-label">
              In the bin since {formatIndiaTime(item.binned.binnedAt)} ({item.binned.reason}).{" "}
              {daysUntilPurge(item.binned) > 0 ? `Delete permanently is possible in ${daysUntilPurge(item.binned)} days.` : "It can be deleted permanently now."}{" "}
              <Link href={`/superadmin/control/bin?q=${encodeURIComponent(item.number)}`} className="link">
                Open Deleted items
              </Link>
            </p>
          )}
        </section>

        {!locked && (
          <section className="card space-y-4 px-5 py-4" aria-labelledby="modify-heading">
            <h2 id="modify-heading" className="font-semibold">
              Modify
            </h2>
            {item.archivedAt ? (
              <p className="text-label text-ink-muted">It is archived, so it is read-only. Un-archive it first to change it.</p>
            ) : ownRequest ? (
              <p className="text-label text-ink-muted">You raised this request, so you can&apos;t override it (nobody approves or overrides their own request). Ask another Super Admin.</p>
            ) : kind === "REQUEST" ? (
              <div className="grid gap-4 md:grid-cols-2">
                {pending.length > 0 && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "CHANGE_APPROVER",
                      version: item.rowVersion,
                    }}
                    label="Change an approver"
                    title="Change who an open approval waits for"
                    submitLabel="Change approver"
                    testId="change-approver"
                  >
                    <label className="field-label" htmlFor="approval-task">
                      Approval
                    </label>
                    <select id="approval-task" name="taskKey" className="field-input" required>
                      {pending.map((task) => (
                        <option key={task.id} value={task.id}>
                          {labelOf(task.nodeId)}: {names.get(task.approverId) ?? `#${task.approverId}`}
                        </option>
                      ))}
                    </select>
                    <PersonSelect name="userId" options={people.filter((person) => person.id !== item.ownerId)} ariaLabel="New approver" placeholder="New approver…" required />
                  </ControlActionForm>
                )}
                {activeSteps.length > 0 && (item.status === "IN_PROGRESS" || item.status === "ON_HOLD") && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "ADD_APPROVER",
                      version: item.rowVersion,
                    }}
                    label="Add an approver"
                    title="Add an approver to a step that is waiting"
                    note="One more person on a step waiting now: an any-one step gains a choice; an all-must-approve step waits for them too. To add a whole new step, use Add a step."
                    submitLabel="Add approver"
                    testId="add-approver"
                  >
                    <AddApproverFields steps={addApproverSteps} approvers={approverPeople} everyone={everyone} />
                  </ControlActionForm>
                )}
                {(item.status === "IN_PROGRESS" || item.status === "ON_HOLD") && anchors.length > 0 && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "ADD_STEP",
                      version: item.rowVersion,
                    }}
                    label="Add a step"
                    title="Add an approval step to this request"
                    note="A new approval step on this request's route only (its approval type is not changed). The new approvers are told when it reaches them; the requester is told now."
                    submitLabel="Add step"
                    testId="add-step"
                  >
                    <AddStepFields anchors={anchors} approvers={approverPeople} onHold={item.status === "ON_HOLD"} />
                  </ControlActionForm>
                )}
                {item.status === "CHANGES_REQUIRED" && (
                  <p className="text-label text-ink-muted md:col-span-2" data-testid="add-step-not-now">
                    It is with the requester for changes, so steps and approvers can&apos;t be added now. Add them after it is sent again, or roll it back to a step first.
                  </p>
                )}
                {activeSteps.length > 0 && item.status === "IN_PROGRESS" && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "SKIP_STEP",
                      version: item.rowVersion,
                    }}
                    label="Skip a step"
                    title="Skip a step that is waiting (its open approvals close as not needed)"
                    submitLabel="Skip step"
                    testId="skip-step"
                  >
                    <label className="field-label" htmlFor="skip-step">
                      Step
                    </label>
                    <select id="skip-step" name="nodeId" className="field-input" required>
                      {activeSteps.map((nodeId) => (
                        <option key={nodeId} value={nodeId}>
                          {labelOf(nodeId)}
                        </option>
                      ))}
                    </select>
                  </ControlActionForm>
                )}
                {!item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "FORCE_STATUS",
                      version: item.rowVersion,
                    }}
                    label="Force the status"
                    title="Force the status (approvals already given stay on record)"
                    submitLabel="Set status"
                    danger
                    testId="force-status"
                  >
                    <label className="field-label" htmlFor="force-status">
                      New status
                    </label>
                    <select id="force-status" name="status" className="field-input" required>
                      <option value="APPROVED">Approved</option>
                      <option value="REJECTED">Rejected</option>
                      <option value="CANCELLED">Cancelled</option>
                    </select>
                  </ControlActionForm>
                )}
                {item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "REOPEN",
                      version: item.rowVersion,
                    }}
                    label="Reopen"
                    title="Reopen from the first step (a new round; earlier decisions stay on record)"
                    submitLabel="Reopen"
                    testId="reopen"
                  />
                )}
                {targets.length > 0 && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "ROLLBACK_TO_STEP",
                      version: item.rowVersion,
                    }}
                    label="Roll back to step…"
                    title="Roll back to a step"
                    note="A new round starts from the step you choose: it and every step after it are asked again; steps before it keep their decisions. Approvals waiting now are withdrawn. Earlier decisions stay on the timeline, marked rolled back. The requester and the approvers involved are told."
                    submitLabel="Roll back"
                    danger
                    testId="rollback"
                  >
                    <fieldset className="space-y-2">
                      <legend className="field-label">Roll back to</legend>
                      {targets.map((target, index) => (
                        <label key={target.nodeId} className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-label" data-testid="rollback-step">
                          <input type="radio" name="nodeId" value={target.nodeId} required defaultChecked={index === 0} className="mt-1" />
                          <span className="min-w-0">
                            <span className="font-semibold">
                              {index + 1}. {target.label}
                            </span>{" "}
                            <Badge tone={STEP_TONE[target.status] ?? "neutral"}>{stepStatus(target)}</Badge>
                            {target.decisions.length > 0 && (
                              <span className="block text-caption text-ink-muted">
                                {target.decisions
                                  .map((entry) => `${DECISION_WORD[entry.status] ?? entry.status} by ${who(entry.decidedBy ?? entry.approverId)}${entry.decidedBy && entry.decidedBy !== entry.approverId ? ` for ${who(entry.approverId)}` : ""}${entry.decidedAt ? `, ${formatIndiaTime(entry.decidedAt)}` : ""}`)
                                  .join(" · ")}
                              </span>
                            )}
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    {impact && <ImpactList impact={impact} />}
                  </ControlActionForm>
                )}
                {last && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "UNDO_DECISION",
                      taskKey: last.id,
                      version: item.rowVersion,
                    }}
                    label="Undo last decision"
                    title="Undo the last decision"
                    note="That person's approval goes back to waiting and they decide again; whatever the decision set off on the route (the next steps opened, the request finished) is withdrawn. The decision stays on the timeline, marked rolled back."
                    submitLabel="Undo decision"
                    danger
                    testId="undo-decision"
                  >
                    <p className="rounded-md border border-line bg-surface px-3 py-2 text-label" data-testid="undo-decision-summary">
                      <span className="font-semibold">{last.status === "APPROVED" ? (lastWork ? "Marked done" : "Approved") : last.status === "REJECTED" ? "Rejected" : "Sent back for changes"}</span> by {who(last.decidedBy ?? last.approverId)}
                      {last.decidedBy && last.decidedBy !== last.approverId ? ` for ${who(last.approverId)}` : ""} at &ldquo;{labelOf(last.nodeId)}&rdquo;
                      {last.decidedAt ? `, ${formatIndiaTime(last.decidedAt)}` : ""}
                    </p>
                    {impact && <ImpactList impact={impact} />}
                  </ControlActionForm>
                )}
                <ControlActionForm
                  kind="override"
                  hidden={{
                    ...hidden,
                    action: "EDIT_FIELDS",
                    version: item.rowVersion,
                  }}
                  label="Edit the details"
                  title="Edit the title and details"
                  note="The route is not run again; to change who approves, use the approver changes."
                  submitLabel="Save changes"
                  testId="edit-fields"
                >
                  <label className="field-label" htmlFor="edit-title">
                    Title
                  </label>
                  <input id="edit-title" name="title" defaultValue={item.title} maxLength={200} className="field-input" required />
                  {editable.map((field) => (
                    <div key={field.key}>
                      <label className="field-label" htmlFor={`field-${field.key}`}>
                        {field.label}
                      </label>
                      {field.type === "LONG_TEXT" ? (
                        <RichEditor id={`field-${field.key}`} name={`field:${field.key}`} label={field.label} initialText={raw(field.key)} maxLength={4000} minHeight={72} placeholder="" />
                      ) : field.type === "CHOICE" || field.type === "RADIO" ? (
                        <select id={`field-${field.key}`} name={`field:${field.key}`} defaultValue={raw(field.key)} className="field-input">
                          <option value="">—</option>
                          {(field.options ?? []).map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : field.type === "DATE" ? (
                        <DateField id={`field-${field.key}`} name={`field:${field.key}`} label={field.label} defaultValue={raw(field.key)} />
                      ) : (
                        <input id={`field-${field.key}`} name={`field:${field.key}`} defaultValue={raw(field.key)} className="field-input" />
                      )}
                    </div>
                  ))}
                </ControlActionForm>
              </div>
            ) : kind === "TASK" ? (
              <div className="grid gap-4 md:grid-cols-2">
                <ControlActionForm
                  kind="override"
                  hidden={{
                    ...hidden,
                    action: "EDIT",
                    version: item.rowVersion,
                  }}
                  label="Edit the task"
                  title="Edit the task"
                  submitLabel="Save changes"
                  testId="edit-task"
                >
                  <label className="field-label" htmlFor="task-title">
                    Title
                  </label>
                  <input id="task-title" name="title" defaultValue={item.title} maxLength={200} className="field-input" required />
                  <label className="field-label" htmlFor="task-description">
                    Description
                  </label>
                  <RichEditor id="task-description" name="description" label="Description" initialText={item.description ?? ""} maxLength={4000} minHeight={72} placeholder="" />
                  <label className="field-label" htmlFor="task-priority">
                    Priority
                  </label>
                  <select id="task-priority" name="priority" defaultValue={item.priority ?? "NORMAL"} className="field-input">
                    {ALL_TASK_PRIORITIES.map((value) => (
                      <option key={value} value={value}>
                        {value.charAt(0) + value.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <label className="field-label" htmlFor="task-due">
                    Due date
                  </label>
                  <DateField id="task-due" name="dueDay" label="Due date" defaultValue={item.dueDay ?? ""} />
                  {!item.linkedTo && <PersonSelect name="userId" options={people} defaultValue={item.assigneeId} ariaLabel="Assignee" placeholder="Assignee…" />}
                </ControlActionForm>
                {!item.linkedTo && !item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "FORCE_STATUS",
                      version: item.rowVersion,
                    }}
                    label="Force the status"
                    title="Set the task's status"
                    submitLabel="Set status"
                    testId="task-status"
                  >
                    <label className="field-label" htmlFor="task-status">
                      New status
                    </label>
                    <select id="task-status" name="status" className="field-input" required>
                      <option value="OPEN">Open</option>
                      <option value="IN_PROGRESS">In progress</option>
                      <option value="BLOCKED">Blocked</option>
                      <option value="COMPLETED">Completed</option>
                      <option value="CANCELLED">Cancelled</option>
                    </select>
                  </ControlActionForm>
                )}
                {!item.linkedTo && item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "REOPEN",
                      version: item.rowVersion,
                    }}
                    label="Reopen"
                    title="Reopen the task"
                    submitLabel="Reopen"
                    testId="task-reopen"
                  />
                )}
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <ControlActionForm
                  kind="override"
                  hidden={{
                    ...hidden,
                    action: "EDIT",
                    version: item.rowVersion,
                  }}
                  label="Edit the ticket"
                  title="Edit the ticket"
                  submitLabel="Save changes"
                  testId="edit-ticket"
                >
                  <label className="field-label" htmlFor="ticket-title">
                    Subject
                  </label>
                  <input id="ticket-title" name="title" defaultValue={item.title} maxLength={200} className="field-input" required />
                  <label className="field-label" htmlFor="ticket-description">
                    Description
                  </label>
                  <RichEditor id="ticket-description" name="description" label="Description" initialText={item.description ?? ""} maxLength={20000} minHeight={72} placeholder="" />
                  <label className="field-label" htmlFor="ticket-priority">
                    Priority
                  </label>
                  <select id="ticket-priority" name="priority" defaultValue={item.priority ?? "NORMAL"} className="field-input">
                    {TICKET_PRIORITIES.map((value) => (
                      <option key={value} value={value}>
                        {value.charAt(0) + value.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <label className="field-label" htmlFor="ticket-required">
                    Required by
                  </label>
                  <DateField id="ticket-required" name="requiredOn" label="Required by" defaultValue={item.dueDay ?? ""} />
                </ControlActionForm>
                {!item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "REASSIGN",
                      version: item.rowVersion,
                    }}
                    label="Assign or reassign"
                    title="Assign the ticket"
                    submitLabel="Assign"
                    testId="ticket-assign"
                  >
                    <PersonSelect name="userId" options={people} defaultValue={item.assigneeId} ariaLabel="Assignee" placeholder="Assignee…" required />
                    <label className="field-label" htmlFor="ticket-target">
                      Target date
                    </label>
                    <DateField id="ticket-target" name="targetDay" label="Target date" required />
                  </ControlActionForm>
                )}
                {!item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "FORCE_STATUS",
                      version: item.rowVersion,
                    }}
                    label="Force the status"
                    title="Set the ticket's status"
                    submitLabel="Set status"
                    testId="ticket-status"
                  >
                    <label className="field-label" htmlFor="ticket-status">
                      New status
                    </label>
                    <select id="ticket-status" name="status" className="field-input" required>
                      <option value="IN_PROGRESS">In progress</option>
                      <option value="CLOSED">Closed</option>
                    </select>
                  </ControlActionForm>
                )}
                {item.final && (
                  <ControlActionForm
                    kind="override"
                    hidden={{
                      ...hidden,
                      action: "REOPEN",
                      version: item.rowVersion,
                    }}
                    label="Reopen"
                    title="Reopen the ticket"
                    submitLabel="Reopen"
                    testId="ticket-reopen"
                  />
                )}
              </div>
            )}
          </section>
        )}

        {!locked && (
          <section className="card space-y-4 px-5 py-4" aria-labelledby="archive-heading">
            <h2 id="archive-heading" className="font-semibold">
              Archive or delete
            </h2>
            <div className="grid gap-4 md:grid-cols-2">
              {item.archivedAt ? (
                <ControlActionForm
                  kind="archive"
                  hidden={{ ...hidden, mode: "unarchive" }}
                  label="Un-archive"
                  title="Un-archive (it can be changed again)"
                  submitLabel="Un-archive"
                  testId="unarchive"
                />
              ) : item.final ? (
                <ControlActionForm
                  kind="archive"
                  hidden={{ ...hidden, mode: "archive" }}
                  label="Archive"
                  title="Archive: read-only for everyone, still visible under Archived"
                  submitLabel="Archive"
                  testId="archive"
                />
              ) : (
                <p className="text-label text-ink-muted">Archive is for finished items: force its status first if it should end now.</p>
              )}
              {!item.archivedAt && (
                <ControlActionForm
                  kind="bin"
                  hidden={hidden}
                  label="Move to Deleted items"
                  title={`Move ${item.number} to Deleted items?`}
                  note={
                    kind === "REQUEST"
                      ? "It disappears from every screen, list, count and search for everyone. An open request is cancelled and the people waiting on it are told. You can restore it from Deleted items; after 30 days you can delete it permanently."
                      : "It disappears from every screen, list, count and search for everyone, with its subtasks. You can restore it from Deleted items; after 30 days you can delete it permanently."
                  }
                  submitLabel="Move to Deleted items"
                  danger
                  testId="bin"
                />
              )}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
