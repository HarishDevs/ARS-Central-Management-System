import { Children } from "react";
import { ResumptionField } from "@/features/admin/ResumptionField";
import { RESUMPTION_LABEL } from "@/lib/approvals/resumption";
import { formatDate } from "@/lib/format/date";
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
import {
  AddApproverFields,
  AddStepFields,
} from "@/features/superadmin/ControlStepFields";
import {
  MoveStepFields,
  RemoveApproverFields,
  RemoveStepFields,
  RenameStepFields,
  RuleFields,
  StepDueFields,
  type ApproverStep,
  type ControlStep,
  type DueStep,
} from "@/features/superadmin/ControlRequestFields";
import { PeoplePicker } from "@/features/ui/PeoplePicker";
import { FileListInput } from "@/features/ui/FileListInput";
import { listAttachments } from "@/lib/db/repositories/attachments.repository";
import { listComments } from "@/lib/db/repositories/collab.repository";
import { activeWatcherIds, stepDue } from "@/server/approvals/sa-modify";
import { latestChangesTask, respondByOf } from "@/server/approvals/changes-task";
import { toIndiaLocal } from "@/server/approvals/respond-by";
import { formatDateTime } from "@/lib/format/date";
import { listApproverOptions } from "@/lib/db/repositories/approvers.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import {
  findRequest,
  findWorkflowVersion,
  userNames,
} from "@/lib/db/repositories/approvals.repository";
import { daysUntilPurge } from "@/lib/db/repositories/superadmin-bin.repository";
import { personLabel } from "@/lib/people/label";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import {
  ALL_TASK_PRIORITIES,
  TICKET_PRIORITIES,
} from "@/server/modules/settings";
import {
  loadControlItem,
  MODULE_LABEL,
  type ControlModule,
} from "@/server/superadmin/control/service";
import {
  addStepAnchors,
  lastDecision,
  restoreTarget,
  rollbackTargets,
  stepOptions,
  type RollbackTarget,
} from "@/server/engine";
import {
  rollbackImpact,
  type RollbackImpact,
} from "@/server/approvals/rollback-impact";

export const metadata: Metadata = { title: "Control panel item" };
export const dynamic = "force-dynamic";

const SLUG: Record<string, ControlModule> = {
  request: "REQUEST",
  task: "TASK",
  ticket: "TICKET",
};
// Fields the panel edits as plain values (the rest stay as they are).
const EDITABLE = new Set([
  "TEXT",
  "LONG_TEXT",
  "NUMBER",
  "CURRENCY",
  "DATE",
  "URL",
  "CHOICE",
  "RADIO",
]);

// v1.121.0 (D-714, D-716): the steps a rollback can go back to, and what was already set off.
const STEP_TONE: Partial<
  Record<
    RollbackTarget["status"],
    "success" | "warning" | "danger" | "neutral" | "info"
  >
> = {
  APPROVED: "success",
  ACTIVE: "info",
  BLOCKED: "warning",
  REJECTED: "danger",
  SKIPPED: "neutral",
  CANCELLED: "neutral",
};
const DECISION_WORD: Record<string, string> = {
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CHANGES_REQUESTED: "Sent back",
};
function stepStatus(target: RollbackTarget): string {
  if (target.status === "APPROVED") return target.work ? "Done" : "Approved";
  return {
    ACTIVE: "Waiting now",
    BLOCKED: "Blocked",
    REJECTED: "Rejected",
    SKIPPED: "Skipped",
    CANCELLED: "Closed",
    WAITING: "Not reached",
  }[target.status];
}
const TASK_WORD: Record<string, string> = {
  OPEN: "open",
  IN_PROGRESS: "in progress",
  BLOCKED: "blocked",
  COMPLETED: "done",
  CANCELLED: "cancelled",
};
function ImpactList({ impact }: { impact: RollbackImpact }) {
  const lines = [
    ...impact.workTasks.map(
      (task) =>
        `Work task ${task.taskNo} (${TASK_WORD[task.status] ?? task.status}${task.assignee ? `, ${task.assignee}` : ""}): ${task.status === "COMPLETED" ? "stays done" : task.kind === "STEP" ? "carried over if the same person is asked again; otherwise cancelled if untouched, kept if work started" : "kept as it is"}`,
    ),
    ...impact.amendments.map(
      (entry) =>
        `Amendment ${entry.requestNo} (${entry.status.toLowerCase().replace(/_/g, " ")}): a separate request, not changed`,
    ),
    ...impact.followUps.map(
      (entry) =>
        `Follow-up ${entry.requestNo} (${entry.status.toLowerCase().replace(/_/g, " ")}): a separate request, not changed`,
    ),
    ...(impact.validUntil
      ? [
          `Valid until ${formatIndiaTime(impact.validUntil)}: cleared while it is open; set again when it is approved again`,
        ]
      : []),
    ...(impact.approvedNoticeSent
      ? [
          "The “approved” message was already sent; it is sent again only if it is approved again",
        ]
      : []),
    ...(impact.automationSends
      ? [
          `${impact.automationSends} automation message${impact.automationSends === 1 ? "" : "s"} already sent: not sent again`,
        ]
      : []),
  ];
  return (
    <div
      className="rounded-md border border-line bg-surface px-3 py-2"
      data-testid="rollback-impact"
    >
      <p className="text-label font-semibold">
        Already set off by this request
      </p>
      {lines.length === 0 ? (
        <p className="text-caption text-ink-muted">
          Nothing yet: no work tasks, amendments, follow-ups or approval
          notices.
        </p>
      ) : (
        <ul className="list-disc space-y-1 pl-5 text-caption text-ink-muted">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-caption text-ink-muted">
        A rollback undoes none of this, and approving again repeats none of it.
      </p>
    </div>
  );
}

// v1.125.0 (D-752): the request's changes, grouped (Steps, Approvers, Dates,
// Details, Status, Files & comments); a group with nothing to offer says so.
function ControlGroup({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={`group-${id}`}
      className="space-y-3 border-t border-line pt-4 first:border-t-0 first:pt-0"
      data-testid={`group-${id}`}
    >
      <div>
        <h3
          id={`group-${id}`}
          className="text-label font-semibold"
        >
          {title}
        </h3>
        <p className="text-caption text-ink-muted">{intro}</p>
      </div>
      {Children.toArray(children).length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2">{children}</div>
      ) : (
        <p className="text-label text-ink-muted">Nothing to change here now.</p>
      )}
    </section>
  );
}
const STATUS_WORD: Record<string, string> = {
  ACTIVE: "Waiting now",
  BLOCKED: "Blocked",
  WAITING: "Not reached",
};
const dayWords = (date: Date) => formatDate(date);

// v1.94.0 (D-451..D-457): one item in the Super Admin control panel: what it
// is, then Modify (logged override), Archive / Un-archive and Move to the bin,
// each with a required reason. Every check runs again on the server.
export default async function ControlItemPage({
  params,
}: {
  params: Promise<{ module: string; id: string }>;
}) {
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
  const request =
    kind === "REQUEST" && !locked ? await findRequest(item.id) : null;
  const version = request
    ? await findWorkflowVersion(request.workflowVersionId)
    : null;
  const labelOf = (nodeId: string) =>
    version?.definition.nodes.find((node) => node.id === nodeId)?.label ??
    nodeId;
  const pending = request
    ? request.state.tasks.filter((task) => task.status === "PENDING")
    : [];
  const names = await userNames(pending.map((task) => task.approverId));
  const activeSteps = request
    ? Object.entries(request.state.nodes)
        .filter(
          ([nodeId, node]) =>
            (node.status === "ACTIVE" || node.status === "BLOCKED") &&
            version?.definition.nodes.find(
              (candidate) => candidate.id === nodeId,
            )?.kind === "APPROVAL",
        )
        .map(([nodeId]) => nodeId)
    : [];
  // v1.124.0 (D-735): Add an approver offers, per step, only people the server
  // accepts: approver-eligible for an approval step (anyone active for a work
  // step), never the requester or someone already on that step this round.
  const approverPeople = request
    ? (await listApproverOptions())
        .filter((person) => person.id !== item.ownerId)
        .map((person) => ({
          id: person.id,
          label: personLabel(person),
          detail: person.departmentName ?? undefined,
        }))
    : [];
  const everyone = people.filter((person) => person.id !== item.ownerId);
  const addApproverSteps = request
    ? activeSteps.map((nodeId) => {
        const node = version?.definition.nodes.find(
          (candidate) => candidate.id === nodeId,
        );
        return {
          nodeId,
          label: labelOf(nodeId),
          work: node?.kind === "APPROVAL" && node.mode === "WORK",
          blocked: request.state.nodes[nodeId]?.status === "BLOCKED",
          onStep: [
            ...new Set(
              request.state.tasks
                .filter(
                  (task) =>
                    task.nodeId === nodeId &&
                    task.round === request.state.round &&
                    task.status !== "CANCELLED" &&
                    task.status !== "NOT_REQUIRED",
                )
                .flatMap((task) => [
                  task.approverId,
                  ...(task.decidedBy ? [task.decidedBy] : []),
                ]),
            ),
          ],
        };
      })
    : [];
  // v1.124.0 (D-736, D-737): where a new step can go (steps not decided yet).
  const anchors =
    request && version ? addStepAnchors(version.definition, request.state) : [];
  const editable = version
    ? version.form.filter((field) => EDITABLE.has(field.type))
    : [];
  // v1.121.0 (D-714, D-715): Roll back to step / Undo last decision, with what it already set off.
  const targets =
    request && version
      ? rollbackTargets(version.definition, request.state)
      : [];
  const last = request ? lastDecision(request.state) : null;
  const impact =
    request && !ownRequest && !item.archivedAt
      ? await rollbackImpact(item.id)
      : null;
  const deciders = await userNames([
    ...targets.flatMap((target) =>
      target.decisions.flatMap((entry) => [
        entry.approverId,
        ...(entry.decidedBy ? [entry.decidedBy] : []),
      ]),
    ),
    ...(last ? [last.approverId, last.decidedBy ?? last.approverId] : []),
  ]);
  const who = (id: number | undefined) =>
    id === undefined ? "" : (deciders.get(id) ?? `#${id}`);
  const lastWork = last
    ? version?.definition.nodes.some(
        (node) =>
          node.id === last.nodeId &&
          node.kind === "APPROVAL" &&
          node.mode === "WORK",
      )
    : false;
  // v1.125.0 (D-743..D-751): what the grouped changes can offer (the server checks all of it again).
  const open = item.status === "IN_PROGRESS" || item.status === "ON_HOLD";
  const working = Boolean(
    request && version && !ownRequest && !item.archivedAt,
  );
  const options = working
    ? stepOptions(version!.definition, request!.state)
    : [];
  const controlSteps: ControlStep[] = options.map((option) => ({
    nodeId: option.nodeId,
    label: option.label,
    statusWord: STATUS_WORD[option.status] ?? option.status,
    completion: option.completion as ControlStep["completion"],
    remove: option.remove,
    rule: option.rule,
    earlier: option.earlier,
    later: option.later,
    people: option.people,
    work: option.work,
  }));
  const removable = controlSteps.filter((step) => step.remove === null);
  const ruleSteps = controlSteps.filter((step) => step.rule === null);
  const movable = controlSteps.some(
    (step, index) =>
      (step.earlier === null && index > 0) ||
      (step.later === null && index + 1 < controlSteps.length),
  );
  const stepPeople = await userNames(
    options.flatMap((option) => option.namedPeople),
  );
  const choice = (id: number, map: Map<number, string>) =>
    people.find((person) => person.id === id) ?? {
      id,
      label: map.get(id) ?? `#${id}`,
    };
  const approverSteps: ApproverStep[] = working
    ? options
        .filter((option) => !option.work)
        .map((option) => {
          const node = version!.definition.nodes.find(
            (candidate) => candidate.id === option.nodeId,
          );
          const sources = node?.kind === "APPROVAL" ? node.approvers.length : 0;
          if (option.status === "ACTIVE") {
            const waiting = [
              ...new Set(
                pending
                  .filter((task) => task.nodeId === option.nodeId)
                  .map((task) => task.approverId),
              ),
            ];
            return option.people > 1 && waiting.length > 0
              ? {
                  nodeId: option.nodeId,
                  label: option.label,
                  people: waiting.map((userId) => choice(userId, names)),
                  why: null,
                }
              : {
                  nodeId: option.nodeId,
                  label: option.label,
                  people: [],
                  why: "its only approver; use Change an approver instead",
                };
          }
          if (option.status === "BLOCKED")
            return {
              nodeId: option.nodeId,
              label: option.label,
              people: [],
              why: "blocked: nobody to remove",
            };
          return option.namedPeople.length > 0 && sources > 1
            ? {
                nodeId: option.nodeId,
                label: option.label,
                people: option.namedPeople.map((userId) =>
                  choice(userId, stepPeople),
                ),
                why: null,
              }
            : {
                nodeId: option.nodeId,
                label: option.label,
                people: [],
                why: "it has one approver set; change the step's approvers when it is reached",
              };
        })
    : [];
  const dueSteps: DueStep[] = [];
  if (working && open)
    for (const nodeId of activeSteps) {
      const keys = pending
        .filter(
          (task) =>
            task.nodeId === nodeId && task.round === request!.state.round,
        )
        .map((task) => task.id);
      if (
        keys.length === 0 ||
        request!.state.nodes[nodeId]?.status !== "ACTIVE"
      )
        continue;
      const due = await stepDue(item.id, keys);
      dueSteps.push({
        nodeId,
        label: labelOf(nodeId),
        dueText: due ? dayWords(due) : null,
      });
    }
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  // v1.127.0 (D-766): with the requester for changes: the respond-by (the "Make changes" task's due follows it).
  const changes = item.status === "CHANGES_REQUIRED" && request?.state.changesRequested && request.state.changesRequested.by !== request.requesterId ? request.state.changesRequested : null;
  const respondBy = changes ? await respondByOf(changes) : null;
  const changesTask = item.status === "CHANGES_REQUIRED" ? await latestChangesTask(item.id) : null;
  const neededBy =
    version?.form.find(
      (field) =>
        field.type === "DATE" && (field as { neededBy?: boolean }).neededBy,
    )?.label ?? null;
  const requesterChoices = working
    ? people.filter(
        (person) => person.id !== item.ownerId && person.id !== user.id,
      )
    : [];
  const attachments = working ? await listAttachments(item.id) : [];
  const watcherIds = working ? await activeWatcherIds(item.id) : [];
  const watcherNames = await userNames(watcherIds);
  const watchers = watcherIds.map((userId) => choice(userId, watcherNames));
  const watcherChoices = working
    ? people.filter(
        (person) =>
          person.id !== item.ownerId && !watcherIds.includes(person.id),
      )
    : [];
  const comments = working
    ? (await listComments(item.id, { seeHidden: true }))
        .filter((comment) => !comment.deleted && !comment.hidden)
        .map((comment) => {
          const text = comment.body
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          return {
            id: comment.id,
            authorName: comment.authorName,
            snippet: text.length > 70 ? `${text.slice(0, 69)}…` : text,
          };
        })
    : [];
  const restore =
    request && version
      ? restoreTarget(version.definition, request.state)
      : null;
  const raw = (key: string) => {
    const value = request?.formData[key];
    return value === undefined || value === null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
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
            {item.deleted && !item.binned && (
              <Badge tone="warning">Deleted by its creator</Badge>
            )}
            {item.onBehalfByName && (
              <Badge tone="info">
                Created by Super Admin on behalf of {item.ownerName}
              </Badge>
            )}
          </div>
          <p className="text-label text-ink-muted">
            {kind === "REQUEST"
              ? "Raised by"
              : kind === "TASK"
                ? "Created by"
                : "Raised by"}{" "}
            {item.ownerName}
            {item.assigneeName
              ? ` · assigned to ${item.assigneeName}`
              : ""} · {formatIndiaTime(item.createdAt)}
          </p>
          {item.linkedTo && (
            <p className="text-label text-ink-muted">
              This task is {item.linkedTo}: its status and assignee change
              there.
            </p>
          )}
          {!locked && (
            <p>
              <Link
                href={item.href}
                className="link text-label"
                data-testid="open-item"
              >
                Open its page (history, comments, files)
              </Link>
            </p>
          )}
          {item.binned && (
            <p className="text-label">
              In the bin since {formatIndiaTime(item.binned.binnedAt)} (
              {item.binned.reason}).{" "}
              {daysUntilPurge(item.binned) > 0
                ? `Delete permanently is possible in ${daysUntilPurge(item.binned)} days.`
                : "It can be deleted permanently now."}{" "}
              <Link
                href={`/superadmin/control/bin?q=${encodeURIComponent(item.number)}`}
                className="link"
              >
                Open Deleted items
              </Link>
            </p>
          )}
        </section>

        {!locked && (
          <section
            className="card space-y-4 px-5 py-4"
            aria-labelledby="modify-heading"
          >
            <h2 id="modify-heading" className="font-semibold">
              Modify
            </h2>
            {item.archivedAt ? (
              <p className="text-label text-ink-muted">
                It is archived, so it is read-only. Un-archive it first to
                change it.
              </p>
            ) : ownRequest ? (
              <p className="text-label text-ink-muted">
                You raised this request, so you can&apos;t override it (nobody
                approves or overrides their own request). Ask another Super
                Admin.
              </p>
            ) : kind === "REQUEST" ? (
              <div className="space-y-6" data-testid="control-groups">
                <ControlGroup
                  id="steps"
                  title="Steps"
                  intro="Add, remove, rename, reorder or skip steps, or change how one decides. Only this request’s route changes."
                >
                  {(item.status === "IN_PROGRESS" ||
                    item.status === "ON_HOLD") &&
                    anchors.length > 0 && (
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
                        <AddStepFields
                          anchors={anchors}
                          approvers={approverPeople}
                          onHold={item.status === "ON_HOLD"}
                        />
                      </ControlActionForm>
                    )}
                  {item.status === "CHANGES_REQUIRED" && (
                    <p
                      className="text-label text-ink-muted md:col-span-2"
                      data-testid="add-step-not-now"
                    >
                      It is with the requester for changes, so steps and
                      approvers can&apos;t be added now. Add them after it is
                      sent again, or roll it back to a step first.
                    </p>
                  )}
                  {removable.length > 0 && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "REMOVE_STEP",
                        version: item.rowVersion,
                      }}
                      label="Remove a step"
                      title="Remove a step from this request's route"
                      note="Unlike Skip, the step leaves this request's route (its approval type is not changed). A step waiting now has its open approvals withdrawn and the request moves on; the last step can't be removed."
                      submitLabel="Remove step"
                      danger
                      testId="remove-step"
                    >
                      <RemoveStepFields steps={controlSteps} />
                    </ControlActionForm>
                  )}
                  {controlSteps.length > 0 && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "RENAME_STEP",
                        version: item.rowVersion,
                      }}
                      label="Rename a step"
                      title="Rename a step on this request"
                      submitLabel="Rename step"
                      testId="rename-step"
                    >
                      <RenameStepFields steps={controlSteps} />
                    </ControlActionForm>
                  )}
                  {ruleSteps.length > 0 && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "CHANGE_RULE",
                        version: item.rowVersion,
                      }}
                      label="Change how a step decides"
                      title="Change how a step decides (All / Any one / N of M)"
                      submitLabel="Change rule"
                      testId="change-rule"
                    >
                      <RuleFields steps={controlSteps} />
                    </ControlActionForm>
                  )}
                  {movable && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "MOVE_STEP",
                        version: item.rowVersion,
                      }}
                      label="Move a step"
                      title="Change the order of two steps not decided yet"
                      submitLabel="Move step"
                      testId="move-step"
                    >
                      <MoveStepFields steps={controlSteps} />
                    </ControlActionForm>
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
                      <select
                        id="skip-step"
                        name="nodeId"
                        className="field-input"
                        required
                      >
                        {activeSteps.map((nodeId) => (
                          <option key={nodeId} value={nodeId}>
                            {labelOf(nodeId)}
                          </option>
                        ))}
                      </select>
                    </ControlActionForm>
                  )}
                  {controlSteps.length === 0 && !anchors.length && (
                    <p className="text-label text-ink-muted md:col-span-2">
                      No step is left to decide, so the route can&apos;t change.
                      Roll it back or reopen it first (Status).
                    </p>
                  )}
                </ControlGroup>
                <ControlGroup
                  id="approvers"
                  title="Approvers"
                  intro="Who a step waits for."
                >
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
                      <select
                        id="approval-task"
                        name="taskKey"
                        className="field-input"
                        required
                      >
                        {pending.map((task) => (
                          <option key={task.id} value={task.id}>
                            {labelOf(task.nodeId)}:{" "}
                            {names.get(task.approverId) ??
                              `#${task.approverId}`}
                          </option>
                        ))}
                      </select>
                      <PersonSelect
                        name="userId"
                        options={people.filter(
                          (person) => person.id !== item.ownerId,
                        )}
                        ariaLabel="New approver"
                        placeholder="New approver…"
                        required
                      />
                    </ControlActionForm>
                  )}
                  {activeSteps.length > 0 &&
                    (item.status === "IN_PROGRESS" ||
                      item.status === "ON_HOLD") && (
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
                        <AddApproverFields
                          steps={addApproverSteps}
                          approvers={approverPeople}
                          everyone={everyone}
                        />
                      </ControlActionForm>
                    )}
                  {approverSteps.some((step) => step.why === null) && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "REMOVE_APPROVER",
                        version: item.rowVersion,
                      }}
                      label="Remove an approver"
                      title="Remove an approver from a step not decided yet"
                      note="A step always keeps at least one approver; to replace the only one, use Change an approver."
                      submitLabel="Remove approver"
                      danger
                      testId="remove-approver"
                    >
                      <RemoveApproverFields steps={approverSteps} />
                    </ControlActionForm>
                  )}
                </ControlGroup>
                <ControlGroup
                  id="dates"
                  title="Dates"
                  intro="When the step waiting now is due, or (sent back for changes) when the requester should respond by."
                >
                  {dueSteps.length > 0 && open && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "SET_STEP_DUE",
                        version: item.rowVersion,
                      }}
                      label="Change a step’s due date"
                      title="Change the due date of the step waiting now"
                      submitLabel="Change due date"
                      testId="step-due"
                    >
                      <StepDueFields steps={dueSteps} today={today} />
                    </ControlActionForm>
                  )}
                  {dueSteps.length === 0 && !respondBy && (
                    <p className="text-label text-ink-muted">
                      No step is waiting now, so there is no due date to change.
                    </p>
                  )}
                  {respondBy && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "SET_RESPOND_BY",
                        version: item.rowVersion,
                      }}
                      label="Change the respond-by"
                      title="Change when the requester should respond by"
                      note={`Now ${formatDateTime(respondBy)}.${changesTask?.open ? ` The requester's task ${changesTask.taskNo} moves to the new date and time.` : ""}`}
                      submitLabel="Change respond-by"
                      testId="respond-by"
                    >
                      <div>
                        <label htmlFor="sa-respond-by" className="field-label">
                          Respond by (India time)
                        </label>
                        <DateField
                          id="sa-respond-by"
                          name="respondBy"
                          label="Respond by"
                          defaultValue={toIndiaLocal(respondBy)}
                          withTime
                          defaultTime="18:00"
                          required
                          min={today}
                        />
                      </div>
                    </ControlActionForm>
                  )}
                  {/* v1.132.0 (D-866): this request's own Approval resumption behaviour (what its next resubmit does). */}
                  {item.resubmitPolicy && ["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED"].includes(item.status) && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "SET_RESUMPTION",
                        version: item.rowVersion,
                      }}
                      label="Change the resumption behaviour"
                      title="Change what happens after this request is resubmitted"
                      note={`Now: ${RESUMPTION_LABEL[item.resubmitPolicy]}. Only this request changes; its approval type and other requests keep theirs. Approvals already given stay on record.`}
                      submitLabel="Change behaviour"
                      testId="set-resumption"
                    >
                      <ResumptionField value={item.resubmitPolicy} idPrefix="sa-resumption" note="What this request does at its next resubmission after changes are asked." />
                    </ControlActionForm>
                  )}
                  <p
                    className="text-label text-ink-muted md:col-span-2"
                    data-testid="needed-by-note"
                  >
                    {neededBy ? (
                      <>
                        The request&apos;s needed-by date is its form field
                        &ldquo;{neededBy}&rdquo;: change it under Details &rarr;
                        Edit the details (before and after are kept).
                      </>
                    ) : (
                      "This approval type has no needed-by date on its form."
                    )}
                  </p>
                </ControlGroup>
                <ControlGroup
                  id="details"
                  title="Details"
                  intro="The title, the form’s values and who raised it."
                >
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
                    changesOnly
                  >
                    <label className="field-label" htmlFor="edit-title">
                      Title
                    </label>
                    <input
                      id="edit-title"
                      name="title"
                      defaultValue={item.title}
                      maxLength={200}
                      className="field-input"
                      required
                    />
                    {editable.map((field) => (
                      <div key={field.key}>
                        <label
                          className="field-label"
                          htmlFor={`field-${field.key}`}
                        >
                          {field.label}
                        </label>
                        {field.type === "LONG_TEXT" ? (
                          <RichEditor
                            id={`field-${field.key}`}
                            name={`field:${field.key}`}
                            label={field.label}
                            initialText={raw(field.key)}
                            maxLength={4000}
                            minHeight={72}
                            placeholder=""
                          />
                        ) : field.type === "CHOICE" ||
                          field.type === "RADIO" ? (
                          <select
                            id={`field-${field.key}`}
                            name={`field:${field.key}`}
                            defaultValue={raw(field.key)}
                            className="field-input"
                          >
                            <option value="">—</option>
                            {(field.options ?? []).map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : field.type === "DATE" ? (
                          <DateField
                            id={`field-${field.key}`}
                            name={`field:${field.key}`}
                            label={field.label}
                            defaultValue={raw(field.key)}
                          />
                        ) : (
                          <input
                            id={`field-${field.key}`}
                            name={`field:${field.key}`}
                            defaultValue={raw(field.key)}
                            className="field-input"
                          />
                        )}
                      </div>
                    ))}
                  </ControlActionForm>
                  {requesterChoices.length > 0 && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "CHANGE_REQUESTER",
                        version: item.rowVersion,
                      }}
                      label="Change the requester"
                      title="Change who raised this request"
                      note="The new requester owns it from now on (they see it, get its messages and can withdraw it). Never someone who approves a step not decided yet, or who already approved it: nobody approves their own request."
                      submitLabel="Change requester"
                      testId="change-requester"
                    >
                      <PersonSelect
                        name="userId"
                        options={requesterChoices}
                        ariaLabel="New requester"
                        placeholder="New requester…"
                        required
                        testId="new-requester"
                      />
                      <p className="text-caption text-ink-muted">
                        Both people are told. Priority and other details are
                        form fields: change them with Edit the details.
                      </p>
                    </ControlActionForm>
                  )}
                </ControlGroup>
                <ControlGroup
                  id="status"
                  title="Status"
                  intro="Hold, resume, cancel, restore, roll back or undo."
                >
                  {item.status === "IN_PROGRESS" && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "HOLD",
                        version: item.rowVersion,
                      }}
                      label="Put on hold"
                      title="Put the request on hold"
                      note="Nothing new starts waiting until it is resumed; the approvers waiting now can’t decide meanwhile. The requester and the approvers are told."
                      submitLabel="Put on hold"
                      testId="sa-hold"
                    />
                  )}
                  {item.status === "ON_HOLD" && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "RESUME",
                        version: item.rowVersion,
                      }}
                      label="Resume"
                      title="Resume the request"
                      note="It carries on where it stopped (a question to the requester is closed). The requester and the approvers are told."
                      submitLabel="Resume"
                      testId="sa-resume"
                    />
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
                      <select
                        id="force-status"
                        name="status"
                        className="field-input"
                        required
                      >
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
                  {restore && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "RESTORE_TO_PROGRESS",
                        version: item.rowVersion,
                      }}
                      label="Restore to in progress"
                      title="Restore this request to in progress"
                      note="A new round from where it stopped; earlier decisions stay on record, marked rolled back. The requester and the approvers involved are told."
                      submitLabel="Restore"
                      testId="sa-restore"
                    >
                      <p
                        className="rounded-md border border-line bg-surface px-3 py-2 text-label"
                        data-confirm-line
                        data-testid="restore-summary"
                      >
                        It was{" "}
                        {item.status === "REJECTED" ? "rejected" : "cancelled"};
                        it goes back to &ldquo;{restore.label}&rdquo;, which
                        asks its approvers again.
                      </p>
                    </ControlActionForm>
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
                          <label
                            key={target.nodeId}
                            className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-label"
                            data-testid="rollback-step"
                          >
                            <input
                              type="radio"
                              name="nodeId"
                              value={target.nodeId}
                              required
                              defaultChecked={index === 0}
                              className="mt-1"
                            />
                            <span className="min-w-0">
                              <span className="font-semibold">
                                {index + 1}. {target.label}
                              </span>{" "}
                              <Badge
                                tone={STEP_TONE[target.status] ?? "neutral"}
                              >
                                {stepStatus(target)}
                              </Badge>
                              {target.decisions.length > 0 && (
                                <span className="block text-caption text-ink-muted">
                                  {target.decisions
                                    .map(
                                      (entry) =>
                                        `${DECISION_WORD[entry.status] ?? entry.status} by ${who(entry.decidedBy ?? entry.approverId)}${entry.decidedBy && entry.decidedBy !== entry.approverId ? ` for ${who(entry.approverId)}` : ""}${entry.decidedAt ? `, ${formatIndiaTime(entry.decidedAt)}` : ""}`,
                                    )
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
                      <p
                        className="rounded-md border border-line bg-surface px-3 py-2 text-label"
                        data-confirm-line data-testid="undo-decision-summary"
                      >
                        <span className="font-semibold">
                          {last.status === "APPROVED"
                            ? lastWork
                              ? "Marked done"
                              : "Approved"
                            : last.status === "REJECTED"
                              ? "Rejected"
                              : "Sent back for changes"}
                        </span>{" "}
                        by {who(last.decidedBy ?? last.approverId)}
                        {last.decidedBy && last.decidedBy !== last.approverId
                          ? ` for ${who(last.approverId)}`
                          : ""}{" "}
                        at &ldquo;{labelOf(last.nodeId)}&rdquo;
                        {last.decidedAt
                          ? `, ${formatIndiaTime(last.decidedAt)}`
                          : ""}
                      </p>
                      {impact && <ImpactList impact={impact} />}
                    </ControlActionForm>
                  )}
                </ControlGroup>
                <ControlGroup
                  id="files"
                  title="Files & comments"
                  intro="Files, watchers and comments."
                >
                  {open || item.final ? (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "ADD_ATTACHMENT",
                        version: item.rowVersion,
                      }}
                      label="Add a file"
                      title="Add files to this request"
                      note="Up to 10 files of 10 MB each (PDF, images, Office files); 20 files on a request at most. They show as added by Super Admin."
                      submitLabel="Add files"
                      testId="sa-add-file"
                    >
                      <FileListInput
                        name="files"
                        ariaLabel="Files"
                        testId="sa-files"
                      />
                    </ControlActionForm>
                  ) : null}
                  {attachments.length > 0 && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "REMOVE_ATTACHMENT",
                        version: item.rowVersion,
                      }}
                      label="Remove a file"
                      title="Remove a file (hidden, kept in storage and on record)"
                      submitLabel="Remove file"
                      danger
                      testId="sa-remove-file"
                    >
                      <label className="field-label" htmlFor="sa-file">
                        File
                      </label>
                      <select
                        id="sa-file"
                        name="attachmentId"
                        className="field-input"
                        required
                      >
                        {attachments.map((file) => (
                          <option key={file.id} value={file.id}>
                            {file.name}
                          </option>
                        ))}
                      </select>
                    </ControlActionForm>
                  )}
                  {watcherChoices.length > 0 && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "ADD_WATCHER",
                        version: item.rowVersion,
                      }}
                      label="Add a watcher"
                      title="Add people who follow this request"
                      note="Watchers see the request, comment and are told how it goes; they never approve."
                      submitLabel="Add watchers"
                      testId="sa-add-watcher"
                    >
                      <PeoplePicker
                        name="userIds"
                        options={watcherChoices}
                        label="People to add"
                        max={20}
                      />
                    </ControlActionForm>
                  )}
                  {watchers.length > 0 && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "REMOVE_WATCHER",
                        version: item.rowVersion,
                      }}
                      label="Remove a watcher"
                      title="Remove a person who follows this request"
                      submitLabel="Remove watcher"
                      testId="sa-remove-watcher"
                    >
                      <label className="field-label" htmlFor="sa-watcher">
                        Watcher
                      </label>
                      <select
                        id="sa-watcher"
                        name="userId"
                        className="field-input"
                        required
                      >
                        {watchers.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.label}
                          </option>
                        ))}
                      </select>
                    </ControlActionForm>
                  )}
                  {comments.length > 0 && (
                    <ControlActionForm
                      kind="override"
                      hidden={{
                        ...hidden,
                        action: "HIDE_COMMENT",
                        version: item.rowVersion,
                      }}
                      label="Hide a comment"
                      title="Hide a comment (never deleted)"
                      note="Everyone else sees “Hidden by Super Admin” instead of the text; Super Admin and the audit log still see it. Its author is told."
                      submitLabel="Hide comment"
                      danger
                      testId="sa-hide-comment"
                    >
                      <label className="field-label" htmlFor="sa-comment">
                        Comment
                      </label>
                      <select
                        id="sa-comment"
                        name="commentId"
                        className="field-input"
                        required
                      >
                        {comments.map((comment) => (
                          <option key={comment.id} value={comment.id}>
                            {comment.authorName}: {comment.snippet}
                          </option>
                        ))}
                      </select>
                    </ControlActionForm>
                  )}
                </ControlGroup>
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
                  <input
                    id="task-title"
                    name="title"
                    defaultValue={item.title}
                    maxLength={200}
                    className="field-input"
                    required
                  />
                  <label className="field-label" htmlFor="task-description">
                    Description
                  </label>
                  <RichEditor
                    id="task-description"
                    name="description"
                    label="Description"
                    initialText={item.description ?? ""}
                    maxLength={4000}
                    minHeight={72}
                    placeholder=""
                  />
                  <label className="field-label" htmlFor="task-priority">
                    Priority
                  </label>
                  <select
                    id="task-priority"
                    name="priority"
                    defaultValue={item.priority ?? "NORMAL"}
                    className="field-input"
                  >
                    {ALL_TASK_PRIORITIES.map((value) => (
                      <option key={value} value={value}>
                        {value.charAt(0) + value.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <label className="field-label" htmlFor="task-due">
                    Due date
                  </label>
                  <DateField
                    id="task-due"
                    name="dueDay"
                    label="Due date"
                    defaultValue={item.dueDay ?? ""}
                  />
                  {!item.linkedTo && (
                    <PersonSelect
                      name="userId"
                      options={people}
                      defaultValue={item.assigneeId}
                      ariaLabel="Assignee"
                      placeholder="Assignee…"
                    />
                  )}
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
                    <select
                      id="task-status"
                      name="status"
                      className="field-input"
                      required
                    >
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
                  <input
                    id="ticket-title"
                    name="title"
                    defaultValue={item.title}
                    maxLength={200}
                    className="field-input"
                    required
                  />
                  <label className="field-label" htmlFor="ticket-description">
                    Description
                  </label>
                  <RichEditor
                    id="ticket-description"
                    name="description"
                    label="Description"
                    initialText={item.description ?? ""}
                    maxLength={20000}
                    minHeight={72}
                    placeholder=""
                  />
                  <label className="field-label" htmlFor="ticket-priority">
                    Priority
                  </label>
                  <select
                    id="ticket-priority"
                    name="priority"
                    defaultValue={item.priority ?? "NORMAL"}
                    className="field-input"
                  >
                    {TICKET_PRIORITIES.map((value) => (
                      <option key={value} value={value}>
                        {value.charAt(0) + value.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <label className="field-label" htmlFor="ticket-required">
                    Required by
                  </label>
                  <DateField
                    id="ticket-required"
                    name="requiredOn"
                    label="Required by"
                    defaultValue={item.dueDay ?? ""}
                  />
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
                    <PersonSelect
                      name="userId"
                      options={people}
                      defaultValue={item.assigneeId}
                      ariaLabel="Assignee"
                      placeholder="Assignee…"
                      required
                    />
                    <label className="field-label" htmlFor="ticket-target">
                      Target date
                    </label>
                    <DateField
                      id="ticket-target"
                      name="targetDay"
                      label="Target date"
                      required
                    />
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
                    <select
                      id="ticket-status"
                      name="status"
                      className="field-input"
                      required
                    >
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
          <section
            className="card space-y-4 px-5 py-4"
            aria-labelledby="archive-heading"
          >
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
                <p className="text-label text-ink-muted">
                  Archive is for finished items: force its status first if it
                  should end now.
                </p>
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
