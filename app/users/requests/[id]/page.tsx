import { formatDate } from "@/lib/format/date";
import { countPendingTasksFor, listPendingTasksFor } from "@/lib/db/repositories/approvals.repository";
import type { Metadata } from "next";
import Link from "next/link";
import { Badge, Breadcrumbs } from "@/features/ui/Display";
import { itemFlags } from "@/lib/db/repositories/archive.repository";
import { NavOwner } from "@/features/shell/nav-owner";
import { RequestTaskForm } from "@/features/requests/RequestTaskForm";
import { pendingWithFor } from "@/lib/db/repositories/approvals.repository";
import { hasModule } from "@/server/modules/modules";
import { notFound, redirect } from "next/navigation";
import { NextFlash } from "@/features/requests/NextFlash";
import { nextWaitingHref } from "@/features/requests/next-waiting";
import { MessagesSquare, Paperclip, Repeat2, ShieldCheck, Copy, ListChecks, CornerDownRight } from "lucide-react";
import { TASK_STATUS_LABEL } from "@/server/modules/task-rules";
import { requireArea } from "@/server/authorization/guards";
import { returnToFor } from "@/server/authorization/return-to";
import { OriginLink } from "@/features/ui/OriginLink";
import { PageHeader } from "@/features/shell/PageHeader";
import { Hint } from "@/features/ui/Hint";
import { RequestStatusPill } from "@/features/requests/StatusPill";
import { ApprovalLevels } from "@/features/requests/ApprovalLevels";
import { RequestDetails } from "@/features/requests/RequestDetails";
import { ItemChecklist } from "@/features/modules/ItemChecklist";
import { checklistsFor, mayTickRequest } from "@/server/records/item-checks";
import { RequestTimeline } from "@/features/requests/RequestTimeline";
import { ReviewCycles } from "@/features/requests/ReviewCycles";
import { indiaDateTime, processFigures } from "@/features/requests/request-page";
import { loadJourney } from "@/server/journey/load";
import { ARSApprovalJourney } from "@/features/journey/ARSApprovalJourney";
import {
  AnswerQuestionForm,
  BlockedStepForm,
  DecisionForm,
  DecisionShortcuts,
  DelegateTaskForm,
  MobileDecisionBar,
  RecallForm,
  ReopenForm,
  ResumeForm,
  MobileResumeBar,
  WithdrawForm,
} from "@/features/requests/ActionPanel";
import { Advice, Links } from "@/features/requests/Collaboration";
import { STATUS_WORD } from "@/features/ui/labels";
import { listApproverOptions } from "@/lib/db/repositories/approvers.repository";
import { RequestForm } from "@/features/requests/RequestForm";
import { CommentForm } from "@/features/requests/Discussion";
import { EditableComment } from "@/features/comments/EditableComment";
import { AddFilesForm } from "@/features/requests/Attachments";
import { AttachmentList } from "@/features/requests/AttachmentList";
import { hasAnyApproval } from "@/lib/db/repositories/attachments.repository";
import { attachmentDeleteBlock } from "@/server/attachments/files";
import { SubmissionChecks } from "@/features/requests/SubmissionChecks";
import { SaveTemplateForm } from "@/features/requests/Templates";
import { CollaboratorsCard } from "@/features/requests/CollaboratorsCard";
import { canManageCollaborators as mayManageCollaborators, listCollaborators } from "@/server/approvals/collaborators";
import { AmendmentsCard } from "@/features/requests/Amendments";
import { amendmentPlan } from "@/server/approvals/amendments";
import { featureOn } from "@/server/settings/features";
import { SectionBoundary } from "@/features/ui/SectionBoundary";
import { loadRequestView } from "@/server/approvals/view";
import { recordView } from "@/lib/db/repositories/recent.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { DeleteRequestButton } from "@/features/superadmin/DeleteRequestButton";
import { loadFieldLookups } from "@/lib/db/repositories/lookups.repository";
import { SafeText } from "@/features/ui/SafeText";
import { RichText } from "@/features/work/RichText";
import { isRichHtml } from "@/lib/richtext/detect";
import { listMentionable } from "@/lib/db/repositories/collab.repository";
import { expiryState } from "@/server/approvals/expiry-rules";
import { personProfile } from "@/lib/db/repositories/profile.repository";
import { BrandAnimation } from "@/features/ui/BrandAnimation";
import { CommenterBadge } from "@/features/collaborating/CommenterBadge";
import { RequestPriorityBadge } from "@/features/ui/ChoicePill";
import { personLabel } from "@/lib/people/label";
import { defaultRespondBy } from "@/server/approvals/changes-task";
import { loadTaskFor } from "@/server/modules/tasks";
import { formatDateTime } from "@/lib/format/date";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Request" };

// F-14 request page. loadRequestView applies the record-level check
// (D-057); anyone else gets the same 404 as a request that doesn't exist.
export default async function RequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ submitted?: string; files?: string; act?: string; decided?: string; nextwaiting?: string; after?: string; flow?: string; from?: string }>;
}) {
  const { user } = await requireArea("users");
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const found = await loadRequestView(Number(id), { id: user.id, roles: user.roles });
  const journey = found ? await loadJourney(found.id, { id: user.id, roles: user.roles }).catch(() => null) : null;
  const road = journey ? { road: journey.road } : null;
  if (!found) notFound();
  // v1.91.0 (D-434, owner: "if I am added as a collaborator I should be able to
  // open and access that approval" / "in this case I am a commenter. If I have
  // the module access then I have my same privileges."): without the Approvals
  // module the person reached this page only as an active collaborator on it
  // (server/authorization/page-access.ts). They read it and comment; every
  // other control is left out here, and the actions refuse them anyway.
  const commenter = !hasModule(user, "APPROVAL");
  // v1.94.0 (D-456): an archived request is read-only for everyone (its actions are refused on the server too).
  const flags = await itemFlags("REQUEST", found.id);
  const view =
    commenter || flags.archivedAt
      ? { ...found, myTasks: [], canResume: false, canWithdraw: false, canReopen: false, canRecall: false, canAddFiles: false, canResubmit: false, canConsult: false, canFollowUp: false, canAnswerQuestion: false, approvedByMe: false }
      : found;
  // v1.57.0 (D-335): Item list fields, ticked as provided (confidential ones the viewer can't see are left out).
  const checklists = view.form.some((field) => field.type === "ITEM_LIST") ? await checklistsFor("REQUEST", view.id, view.form, view.rawFields) : [];
  const canTickItems = !commenter && checklists.length > 0 && (await mayTickRequest(view.id, user));
  // WS-04: remember the visit (only after the access check passed).
  await recordView(user.id, view.id).catch(() => undefined);
  const query = await searchParams;
  const mentionable = (await listMentionable(view.id)).filter((person) => person.loginId !== user.loginId);
  const submitted = query.submitted === "1";
  const afterDecision =
    query.decided === "1"
      ? await Promise.all([listPendingTasksFor(user.id, { limit: 5, offset: 0 }), countPendingTasksFor(user.id)])
          .then(([items, left]) => ({ next: items.find((item) => item.requestId !== view.id) ?? null, left }))
          .catch(() => null)
      : null;
  // v1.80.0 (D-407, motion review point 13): "Next waiting for you" is the
  // default flow when working through Waiting for me: after a decision there
  // the person lands on the next request waiting for them, with a short
  // highlight. Opened from anywhere else (an email, a search) the page stays.
  if (afterDecision?.next && query.flow === "next") redirect(nextWaitingHref(afterDecision.next.requestId, view.id));
  const arrivedNext = query.nextwaiting === "1" && view.myTasks.length > 0;
  const decidedBefore = arrivedNext && /^\d{1,12}$/.test(query.after ?? "") ? Number(query.after) : null;
  const leftWaiting = arrivedNext ? await countPendingTasksFor(user.id).catch(() => null) : null;
  // v1.127.0 (D-766): the Ask for changes dialog's prefill; D-765: the requester's task, linked when this person may open it.
  const respondBy = view.myTasks.length > 0 ? await defaultRespondBy() : "";
  const changesTaskLink = view.changesTask ? Boolean(await loadTaskFor(view.changesTask.id, user).catch(() => null)) : false;
  const lookups = view.canResubmit && view.form.some((field) => field.type === "LOOKUP") ? await loadFieldLookups() : undefined;
  const people =
    view.canResubmit && view.form.some((field) => field.type === "PERSON") ? (await listActiveUserOptions()).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })) : [];
  // v1.6.0: colleagues to pass an approval to (approver-eligible) or to ask for advice (anyone active).
  const colleagues =
    view.myTasks.length > 0
      ? {
          approvers: (await listApproverOptions())
            .filter((person) => person.id !== user.id && person.id !== view.requesterId)
            .map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })),
          anyone: (await listActiveUserOptions())
            .filter((person) => person.id !== user.id && person.id !== view.requesterId)
            .map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })),
        }
      : null;
  const templatesOn = await featureOn("templates", user);
  // v1.6.1 collaborators: the requester and IT manage them; v1.96.0 (D-481):
  // the request's approvers and an active delegate covering a pending step too.
  // The same server rule the actions use (archived: nobody; a Commenter: no).
  const collaborators = await listCollaborators(view.id);
  const canManageCollaborators = !commenter && !flags.archivedAt && (await mayManageCollaborators(view.id, { id: user.id, roles: user.roles }));
  const collaboratorOptions = canManageCollaborators
    ? (await listActiveUserOptions()).filter((person) => person.id !== view.requesterId).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))
    : [];
  // FN5: the requester may amend an approved request when the type allows it.
  const canAmend = !commenter && view.requesterId === user.id && view.status === "APPROVED" && (await amendmentPlan(view.id, { id: user.id, roles: user.roles })).ok;
  // Blocked steps (IT): approval steps take approver-eligible people; work any active person.
  const assignable = view.blockedSteps.length
    ? {
        approvers: (await listApproverOptions()).filter((person) => person.id !== view.requesterId).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })),
        anyone: (await listActiveUserOptions()).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })),
      }
    : null;

  // D-263 (owner): the requester's details sit in the Details card.
  const requester = await personProfile(view.requesterId).catch(() => null);
  const raisedAt = road?.road.checkpoints[0]?.finishedAt ?? null;
  // v1.49 (owner's layout): the Approval levels figures and the footer's actions.
  const figures = processFigures({ status: view.status, road: road?.road ?? null, tracker: view.tracker, timeline: view.timeline, raisedAt });
  const isSuperAdmin = user.roles.includes("SUPER_ADMIN");
  // D-234: a custom request can be raised again (approvers included). v1.54.0
  // (D-309): IT's approval types are gone, so only custom requests offer it.
  const raiseAgainHref = !commenter && view.requesterId === user.id && view.isCustom ? `/users/custom?from=${view.id}` : null;
  // v1.54.0 (D-309): the requester saves this request's levels as their own approval template.
  const reuse: "template" | null = !commenter && templatesOn && view.requesterId === user.id && view.isCustom ? "template" : null;

  // v1.52.3 (owner): a file can be deleted until the first approval, or while changes are asked for.
  const anyApproval = await hasAnyApproval(view.id).catch(() => true);
  const liveComments = view.comments.filter((comment) => !comment.deleted).length;
  const fileRows = view.attachments.map((file) => ({
    deletable: attachmentDeleteBlock({ requestStatus: view.status, anyApproval, actorId: user.id, uploadedBy: file.uploadedBy, requesterId: view.requesterId }) === null,
    id: file.id,
    name: file.name,
    size: file.size,
    preview: file.preview,
    meta: `${file.fieldLabel ? `${file.fieldLabel} · ` : ""}${file.uploaderName} · ${formatIndiaTime(file.createdAt)}${view.round > 1 ? ` · round ${file.round}` : ""}`,
  }));

  // v1.49.5 (owner: "opened from Waiting for me but it highlights My pending
  // requests"): the list this request belongs to for this person. The
  // breadcrumb, Back and the highlighted tab (NavOwner) all follow it.
  // v1.50.3 (owner: follow-up management): follow-ups raised from this request
  // (with who has them now), and follow-up tasks from the Work tasks card for
  // people with the Task module.
  const followUps = view.links.filter((link) => link.kind === "FOLLOW_UP" && link.direction === "to");
  const followUpWith = await pendingWithFor(followUps.map((link) => link.id)).catch(() => new Map<number, string>());
  const followUpHref = view.canFollowUp ? (view.isCustom ? `/users/custom?followUp=${view.id}` : `/users/new?followUp=${view.id}`) : null;
  const canAddTask = !commenter && view.status !== "CANCELLED" && hasModule(user, "TASK") && (await featureOn("tasks", user).catch(() => false));
  const taskPeople = canAddTask ? (await listActiveUserOptions()).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })) : [];
  const backTo =
    view.myTasks.length > 0
      ? { href: "/users/queue", label: "Waiting for me" }
      : view.requesterId === user.id
        ? view.status === "APPROVED"
          ? { href: "/users/approved", label: "My approved requests" }
          : { href: "/users/requests", label: "My pending requests" }
        : view.approvedByMe
          ? { href: "/users/approved-by-me", label: "Approved by me" }
          : commenter || collaborators.some((row) => row.userId === user.id)
            ? { href: commenter ? "/users/collaborating?tab=approvals" : "/users/collaborating", label: "Collaborating" }
            : { href: "/users/search", label: "Search" };
  // v1.87.0 (D-417, audit gap 19): opened from another area's list (Admin →
  // Records' Open full page), the way back is named after it and keeps its
  // query. ?from= is validated (same site, allow-listed path, an area this
  // person may open: checked here on the server); otherwise ignored.
  const returnTo = returnToFor(user, query.from);
  const way = returnTo ? { href: returnTo.href, label: returnTo.label } : backTo;
  return (
    <>
      {/* D-234 (Jakob): ← Back goes to the list the breadcrumb names. */}
      {/* v1.89.0 (D-423, UIQA-CON-11 / CON-12): the way back on the breadcrumb's line; status and validity beside the title. */}
      <Breadcrumbs
        items={[{ href: "/users", label: "Home" }, way, { label: view.requestNo }]}
        back={
          returnTo ? (
            <Link href={returnTo.href} className="link text-label" data-testid="return-to">
              ← Back to {returnTo.label}
            </Link>
          ) : (
            <OriginLink href={backTo.href} className="link text-label" testId="back-to-list" crossList label={backTo.label} prefix="← Back to " />
          )
        }
      />
      <NavOwner href={backTo.href} />
      {/* v1.42.1 (owner's sketch): the title and number across the top; D-273: the approval journey below them, full width. */}
      <div className="mb-6 grid items-center gap-4" data-testid="request-top">
        <div className="min-w-0 [&>div]:mb-0">
          <PageHeader
            title={view.title}
            badge={
              <>
                {view.priority && !view.priority.hidden && <RequestPriorityBadge priority={view.priority} />}
                <RequestStatusPill status={view.status} validUntil={view.validUntil} />
                <ValidityBadge validUntil={view.validUntil} />
                {flags.archivedAt && <Badge tone="neutral">Archived (read-only)</Badge>}
                {flags.onBehalfByName && <Badge tone="info">Created by Super Admin on behalf of {view.requesterName}</Badge>}
                {commenter && <CommenterBadge module="Approvals" />}
              </>
            }
            meta={`${view.requestNo} · ${view.workflowName} · raised by ${view.requesterName}${view.round > 1 ? ` · round ${view.round}` : ""}`}
          >
            {/* #10: a plain download, not a page (no prefetch). */}
            <a href={`/api/requests/${view.id}/summary.pdf`} className="link text-label" download>
              Download PDF
            </a>
          </PageHeader>
        </div>
        {journey && (
          <section className="min-w-0" aria-label="Approval journey">
            <ARSApprovalJourney journey={journey} serverNow={new Date().toISOString()} fresh={query.submitted === "1"} />
          </section>
        )}
      </div>
      {arrivedNext && (
        <NextFlash continueFlow={view.id}>
          <p role="status" data-testid="next-waiting-arrived" className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-success-50 px-3 py-2 text-label text-success-600">
            <BrandAnimation name="approved" className="h-6 w-6" />
            <span className="font-semibold">Your decision is recorded. Next waiting for you:</span>
            <span className="text-ink">{view.requestNo}</span>
            {leftWaiting !== null && <span className="text-ink-muted">· {leftWaiting.toLocaleString("en-IN")} still waiting</span>}
            {decidedBefore !== null && (
              <Link href={`/users/requests/${decidedBefore}?decided=1`} className="link ml-auto">
                Back to the one you decided
              </Link>
            )}
          </p>
        </NextFlash>
      )}
      {afterDecision && (
        // D-234 (Peak-end, Parkinson): after a decision, the next thing waiting.
        <p role="status" data-testid="next-waiting" className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-success-50 px-3 py-2 text-label text-success-600">
          {/* The whole request approved: the celebration; otherwise the approval seal. */}
          <BrandAnimation name={view.status === "APPROVED" ? "celebrate" : "approved"} className={view.status === "APPROVED" ? "h-10 w-10" : "h-6 w-6"} />
          <span className="font-semibold">Your decision is recorded.</span>
          {afterDecision.next ? (
            <>
              <Link href={`/users/requests/${afterDecision.next.requestId}`} className="btn-primary btn-compact w-auto">
                Next waiting for you →
              </Link>
              <span className="text-ink-muted">
                {afterDecision.next.requestNo}: {afterDecision.next.title} · {afterDecision.left.toLocaleString("en-IN")} still waiting
              </span>
            </>
          ) : (
            <span>Nothing else is waiting for you. All done.</span>
          )}
        </p>
      )}
      {submitted && (
        <p role="status" className="flex items-center gap-2 mb-4 rounded-md bg-success-50 px-3 py-2 text-label text-success-600">
          <BrandAnimation name="success" className="h-6 w-6" />
          <span>Submitted as {view.requestNo}. The first approvers have been told.</span>
        </p>
      )}
      {submitted && query.files === "failed" && (
        <p role="alert" className="mb-4 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600">
          The request was submitted, but the files couldn&apos;t be stored on the server. If file storage is the cause, IT has been told; add the files again under Attachments once it&apos;s fixed.
        </p>
      )}
      {view.changesComment && (
        <div className="mb-4 rounded-md border border-warning-600/30 bg-warning-50 px-3 py-2 text-label text-warning-600">
          Changes asked: {isRichHtml(view.changesComment) ? <RichText text={view.changesComment} className="mt-1" /> : <SafeText text={view.changesComment} />}
          {view.changesRespondBy && (
            <p className="mt-1 font-medium" data-testid="changes-respond-by">
              Respond by {formatDateTime(view.changesRespondBy)}
              {view.changesRespondByDefault ? " (the default: no date could be chosen where it was sent back)" : ""}
            </p>
          )}
        </div>
      )}
      {view.changesTask && (
        <p className="mb-4 rounded-md border border-line bg-surface px-3 py-2 text-label text-ink-muted" data-testid="changes-task-link">
          Task{" "}
          {changesTaskLink ? (
            <Link href={`/users/tasks/${view.changesTask.id}`} className="link font-mono">
              {view.changesTask.taskNo}
            </Link>
          ) : (
            <span className="font-mono">{view.changesTask.taskNo}</span>
          )}{" "}
          {view.changesTask.open ? "created for the requester to make the changes. It closes when the request is resubmitted." : view.changesTask.status === "COMPLETED" ? "for the requester's changes: done (resubmitted)." : "for the requester's changes: cancelled (no longer needed)."}
        </p>
      )}
      {view.holdReason && !view.question && (
        <div className="mb-4 rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600">
          On hold: {isRichHtml(view.holdReason) ? <RichText text={view.holdReason} className="mt-1" /> : <SafeText text={view.holdReason} />}
        </div>
      )}
      {view.question && !view.canAnswerQuestion && (
        <div className="mb-4 rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600">
          Waiting for the requester to answer {view.question.byName}: {isRichHtml(view.question.text) ? <RichText text={view.question.text} className="mt-1" /> : <SafeText text={view.question.text} />}
        </div>
      )}

      {/* v1.49 (owner's layout, 2 Nov 2026): under the journey, the main
          column (Request details, Approval levels) and the side column (the
          decision first for approvers, then the request's actions,
          Attachments, Collaborators, Discussion). On a phone everything
          stacks in the owner's order: the approval visual (journey), then
          Request details, then the rest (Approval levels, the side cards). */}
      <div className="request-layout grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]" data-testid="request-layout">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="order-1 min-w-0">
            <RequestDetails view={view} requester={requester} raisedOn={indiaDateTime(raisedAt ?? figures.startIso, true)} files={fileRows} />
            {checklists.length > 0 && (
              <section className="card mt-6 px-5 py-4" aria-labelledby="items-provided">
                <h2 id="items-provided" className="mb-3 text-body font-semibold">
                  Items to provide
                </h2>
                <ItemChecklist entityType="REQUEST" entityId={view.id} lists={checklists} canTick={canTickItems} />
              </section>
            )}
          </div>
          <div className="order-2 min-w-0">
            <ApprovalLevels status={view.status} tracker={view.tracker} stages={view.stages} figures={figures} />
          </div>
          <div className="order-3 min-w-0 space-y-6 empty:hidden">
            {view.blockedSteps.length > 0 && assignable && (
              <section className="card divide-y divide-line border-warning-600">
                <h2 className="px-5 py-4 font-semibold">Stuck: needs IT</h2>
                {view.blockedSteps.map((step) => (
                  <BlockedStepForm key={step.nodeId} requestId={view.id} step={step} people={step.work ? assignable.anyone : assignable.approvers} />
                ))}
              </section>
            )}
            {view.canAnswerQuestion && view.question && (
              <section className="card divide-y divide-line border-warning-600" aria-label="A question for you">
                <h2 className="px-5 py-4 font-semibold">A question for you</h2>
                <AnswerQuestionForm requestId={view.id} question={view.question.text} byName={view.question.byName} />
              </section>
            )}
            {/* D-234 (Banner blindness, Proximity): an approver sees the budget
                and submission warnings beside their decision, not far below it. */}
            {view.myTasks.length > 0 && <SubmissionChecks check={view.submissionCheck} department={view.budgetDepartment} />}
            {/* v1.48.1: on hold, the phone bar is Resume (nothing can be decided until then). */}
            {view.status === "ON_HOLD" && view.canResume && <MobileResumeBar requestId={view.id} />}
            {view.status !== "ON_HOLD" && view.myTasks[0] && (
              <MobileDecisionBar
                requestId={view.id}
                taskKey={view.myTasks[0].taskKey}
                work={view.myTasks[0].work}
                label={view.myTasks[0].forName ? `${view.myTasks[0].label} (for ${view.myTasks[0].forName})` : view.myTasks[0].label}
                respondBy={respondBy}
              />
            )}
            {view.status !== "ON_HOLD" && view.myTasks[0] && (
              <DecisionShortcuts
                requestId={view.id}
                taskKey={view.myTasks[0].taskKey}
                work={view.myTasks[0].work}
                initial={query.act}
                label={view.myTasks[0].forName ? `${view.myTasks[0].label} (for ${view.myTasks[0].forName})` : view.myTasks[0].label}
                respondBy={respondBy}
              />
            )}
            {view.canResubmit && (
              <section id="resubmit" className="scroll-mt-20">
                <h2 className="mb-3 font-semibold">Update and resubmit</h2>
                {/* v1.132.0 (D-864): what resubmitting will do, by this request's Approval resumption behaviour. */}
                {view.review.outcome && (
                  <p className="mb-3 text-label text-ink-muted" data-testid="resubmit-outcome">
                    {view.review.outcome}
                  </p>
                )}
                <RequestForm
                  mode="resubmit"
                  requestId={view.id}
                  fields={view.form}
                  people={people}
                  initial={view.rawFields}
                  lookups={lookups}
                  existingFiles={Object.fromEntries(view.fields.filter((field) => field.files).map((field) => [field.key, field.files!.length]))}
                />
              </section>
            )}
            {view.changes === "unrecorded" && (
              <p className="card px-5 py-3 text-label text-ink-muted">This request was resubmitted before changes were recorded, so what changed in round {view.round} can&apos;t be shown.</p>
            )}
            {view.changes && view.changes !== "unrecorded" && (
              <section className="card px-5 py-4" aria-labelledby="changes">
                <h2 id="changes" className="mb-1 font-semibold">
                  What changed in round {view.changes.round}
                </h2>
                {view.changes.fields.length === 0 && view.changes.files.length === 0 ? (
                  <p className="text-label text-ink-muted">{view.changes.rolledBack ? "Rolled back by Super Admin; the details didn't change." : "Resubmitted without changing the details."}</p>
                ) : (
                  <dl className="mt-2 divide-y divide-line text-label">
                    {view.changes.fields.map((change) => (
                      <div key={change.key} className="grid gap-1 py-2 sm:grid-cols-3 sm:gap-4">
                        <dt className="text-ink-muted">
                          {change.label} <span className="text-caption">({change.kind === "added" ? "added" : change.kind === "removed" ? "removed" : "changed"})</span>
                        </dt>
                        <dd className="sm:col-span-2">
                          {change.kind !== "added" && (
                            <del className="mr-2 text-ink-muted">
                              <span className="sr-only">Before: </span>
                              <SafeText text={change.before} />
                            </del>
                          )}
                          {change.kind !== "removed" && (
                            <ins className="font-medium no-underline">
                              <span className="sr-only">Now: </span>
                              <SafeText text={change.after} />
                            </ins>
                          )}
                        </dd>
                      </div>
                    ))}
                    {view.changes.files.length > 0 && (
                      <div className="grid gap-1 py-2 sm:grid-cols-3 sm:gap-4">
                        <dt className="text-ink-muted">Files added</dt>
                        <dd className="break-all sm:col-span-2">{view.changes.files.join(", ")}</dd>
                      </div>
                    )}
                  </dl>
                )}
              </section>
            )}
            {/* v1.132.0 (D-864): the review cycle: behaviour, round, resubmissions, change requests, history by round. */}
            <SectionBoundary label="Review cycle">
              <ReviewCycles view={view} />
            </SectionBoundary>
            {view.myTasks.length === 0 && <SubmissionChecks check={view.submissionCheck} department={view.budgetDepartment} />}
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          {/* D-263: the decision leads the side column for approvers. */}
          {(view.myTasks.length > 0 || view.canResume) && (
            <section className="card action-compact divide-y divide-line border-primary-600" aria-labelledby="your-action">
              <h2 id="your-action" className="px-4 py-2.5 text-label font-semibold">
                Needs your action
              </h2>
              {/* v1.48.1 (owner): on hold, Resume comes first and the decisions wait for it. */}
              {view.canResume && <ResumeForm requestId={view.id} reason={view.holdReason} />}
              {view.status === "ON_HOLD" && !view.canResume && view.myTasks.length > 0 && (
                <p className="px-5 py-4 text-label text-ink-muted">This request is on hold. You can decide once it is resumed.</p>
              )}
              {view.status !== "ON_HOLD" && view.myTasks.map((task) => (
                <div key={task.taskKey}>
                  <DecisionForm requestId={view.id} taskKey={task.taskKey} work={task.work} label={task.forName ? `${task.label} (for ${task.forName}, as their delegate)` : task.label} respondBy={respondBy} />
                  {colleagues && <DelegateTaskForm requestId={view.id} taskKey={task.taskKey} people={task.work ? colleagues.anyone : colleagues.approvers} />}
                </div>
              ))}
            </section>
          )}
          {(view.canWithdraw || view.canReopen || view.canRecall) && (
            <div id="request-actions" className="scroll-mt-20 space-y-4">
              {view.canRecall && (
                <section className="card" aria-labelledby="recall-title">
                  <RecallForm requestId={view.id} />
                </section>
              )}
              {view.canWithdraw && (
                <section className="card" aria-labelledby="withdraw-title">
                  <WithdrawForm requestId={view.id} />
                </section>
              )}
              {view.canReopen && (
                <section className="card" aria-labelledby="reopen-title">
                  <ReopenForm requestId={view.id} />
                </section>
              )}
            </div>
          )}
          <SectionBoundary label="Attachments">
            <section className="card px-5 py-4" aria-labelledby="attachments-title">
              <h2 id="attachments-title" className="mb-3 flex items-center gap-2 font-semibold">
                <Paperclip aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                Attachments
              </h2>
              {view.attachments.length === 0 ? <p className="mb-3 text-label text-ink-muted">No files attached.</p> : <AttachmentList files={fileRows} />}
              {view.canAddFiles && <AddFilesForm requestId={view.id} />}
            </section>
          </SectionBoundary>
          <SectionBoundary label="Collaborators">
            <CollaboratorsCard
              requestId={view.id}
              viewerId={commenter ? 0 : user.id}
              canManage={canManageCollaborators}
              options={collaboratorOptions}
              rows={collaborators.map((row) => ({ userId: row.userId, name: row.name, loginId: row.loginId, addedByName: row.addedByName, addedAt: formatIndiaTime(row.addedAt) }))}
            />
          </SectionBoundary>
          <SectionBoundary label="Discussion">
            <section className="card px-5 py-4" aria-labelledby="discussion-title">
              {/* v1.116.0 (owner's mockup C, D-683): the header carries the count, or "No comments yet". */}
              <div className="mb-3 flex items-center gap-2">
                <h2 id="discussion-title" className="flex items-center gap-2 font-semibold">
                  <MessagesSquare aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                  Discussion
                </h2>
                <span className="ml-auto rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-caption text-ink-muted" data-testid="discussion-count">
                  {liveComments === 0 ? "No comments yet" : `${liveComments} ${liveComments === 1 ? "comment" : "comments"}`}
                </span>
              </div>
              {view.comments.length === 0 ? null : (
                <ul className="mb-4 space-y-3">
                  {view.comments.map((comment) => (
                    <li key={comment.id} className="text-label" data-testid="request-comment">
                      <p>
                        <span className="font-medium">{comment.authorName}</span> <span className="text-caption text-ink-muted">· {formatIndiaTime(comment.createdAt)}</span>
                      </p>
                      {/* v1.52.2 (owner): comments show their formatting. v1.60.0 (D-365): the author and IT edit or delete; earlier versions kept. */}
                      {/* v1.125.0 (D-751): hidden by Super Admin, never deleted: others see only that it was hidden. */}
                      {comment.hidden === true ? (
                        <p className="text-label italic text-ink-muted" data-testid="comment-hidden">
                          Hidden by Super Admin.
                        </p>
                      ) : (
                        <>
                          {comment.hidden && (
                            <p className="text-caption text-warning-700" data-testid="comment-hidden-note">
                              Hidden from everyone else by {comment.hidden.byName}, {formatIndiaTime(comment.hidden.at)}: {comment.hidden.reason}
                            </p>
                          )}
                          <EditableComment
                            target="REQUEST"
                            commentId={comment.id}
                            body={comment.body}
                            edited={comment.edited}
                            deleted={comment.deleted}
                            canChange={!comment.hidden && (comment.authorId === user.id || user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN"))}
                            maxLength={2000}
                          />
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <CommentForm requestId={view.id} people={mentionable} canAttach={view.canAddFiles} />
            </section>
          </SectionBoundary>
          <SectionBoundary label="Amendments">
            <AmendmentsCard hideConfidential={view.confidentialHidden} requestId={view.id} form={view.form} canAmend={canAmend} />
          </SectionBoundary>
          <SectionBoundary label="Advice">
            <Advice
              requestId={view.id}
              canAsk={view.canConsult}
              people={colleagues?.anyone ?? []}
              rows={view.consultations.map((row) => ({
                id: row.id,
                byName: row.requestedByName,
                consulteeName: row.consulteeName,
                question: row.question,
                answer: row.answer,
                status: row.status,
                askedAt: formatIndiaTime(row.createdAt),
                mine: !commenter && row.consulteeId === user.id && row.status === "OPEN",
              }))}
            />
          </SectionBoundary>
        </div>
      </div>

      {/* v1.49: the bottom row: Linked requests, Timeline, Reuse (a phone shows the Timeline first). */}
      <div className="request-bottom mt-6 grid items-stretch gap-6 md:grid-cols-2 xl:grid-cols-3" data-testid="request-bottom">
        <div className="order-2 min-w-0 space-y-6 xl:order-1">
          {/* v1.50.0 (owner): work tasks raised from this request (work steps and linked work) show here too. */}
          {(followUpHref || followUps.length > 0) && (
            <section className="card px-5 py-4" aria-labelledby="follow-ups" data-testid="follow-ups">
              <h2 id="follow-ups" className="mb-3 flex items-center gap-2 font-semibold">
                <CornerDownRight aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                Follow-ups{followUps.length > 0 ? ` (${followUps.length})` : ""}
              </h2>
              {followUps.length === 0 ? (
                <p className="text-label text-ink-muted">None yet. A follow-up is a new request linked to this one.</p>
              ) : (
                <ul className="space-y-2 text-label">
                  {followUps.map((link) => (
                    <li key={link.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="min-w-0">
                        <Link href={`/users/requests/${link.id}`} className="link font-mono text-caption">
                          {link.requestNo}
                        </Link>{" "}
                        <SafeText text={link.title} />
                        {followUpWith.get(link.id) && <span className="block text-caption text-ink-muted">With {followUpWith.get(link.id)}</span>}
                      </span>
                      <span className="shrink-0"><RequestStatusPill status={link.status as Parameters<typeof RequestStatusPill>[0]["status"]} /></span>
                    </li>
                  ))}
                </ul>
              )}
              {followUpHref && (
                <Link href={followUpHref} className="btn-secondary btn-compact mt-3 inline-flex" data-testid="raise-follow-up">
                  Raise a follow-up
                </Link>
              )}
            </section>
          )}
          {journey && (journey.tasks.length > 0 || canAddTask) && (
            <section className="card px-5 py-4" aria-labelledby="request-tasks" data-testid="request-tasks">
              <h2 id="request-tasks" className="mb-3 flex items-center gap-2 font-semibold">
                <ListChecks aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                Work tasks
              </h2>
              <ul className="space-y-2 text-label">
                {journey.tasks.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="min-w-0">
                      <Link href={`/users/tasks/${task.id}`} className="link font-mono text-caption">
                        {task.taskNo}
                      </Link>{" "}
                      <SafeText text={task.title} />
                      <span className="block text-caption text-ink-muted">
                        {task.assignee}
                        {task.dueAt ? ` · due ${formatIndiaTime(new Date(task.dueAt))}` : ""}
                      </span>
                    </span>
                    <span className={`shrink-0 text-caption font-semibold ${task.overdue ? "text-danger-600" : task.status === "COMPLETED" ? "text-success-600" : "text-ink-muted"}`}>
                      {task.overdue ? "Overdue" : TASK_STATUS_LABEL[task.status]}
                    </span>
                  </li>
                ))}
              </ul>
              {journey.tasks.length === 0 && <p className="text-label text-ink-muted">No tasks yet. Add one to follow this request up.</p>}
              {canAddTask && <RequestTaskForm requestId={view.id} people={taskPeople} meId={user.id} />}
            </section>
          )}
          <SectionBoundary label="Linked requests">
            <Links
              requestId={view.id}
              canLink={!commenter}
              followUpHref={null}
              rows={view.links.filter((link) => !(link.kind === "FOLLOW_UP" && link.direction === "to")).map((link) => ({
                id: link.id,
                requestNo: link.requestNo,
                title: link.title,
                status: STATUS_WORD[link.status] ?? link.status,
                relation: link.kind === "RELATED" ? "Related" : link.direction === "to" ? "Follow-up" : "Follow-up of",
              }))}
            />
          </SectionBoundary>
        </div>
        <div className="order-1 min-w-0 xl:order-2">
          <SectionBoundary label="History">
            {/* Owner: the latest 3 events, newest first; "Show more" opens the rest in a scrolling box. */}
            <RequestTimeline entries={view.timeline} />
          </SectionBoundary>
        </div>
        {reuse === "template" && (
          <div className="order-3 min-w-0 md:col-span-2 xl:col-span-1">
            <section className="card h-full px-5 py-4" aria-labelledby="reuse-request">
              <h2 id="reuse-request" className="mb-3 flex items-center gap-2 font-semibold">
                <Copy aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                Save as an approval template
              </h2>
              <SaveTemplateForm requestId={view.id} />
            </section>
          </div>
        )}
      </div>

      {/* v1.49: the footer: raise again on the left; the Super Admin's actions on the right. */}
      {(raiseAgainHref || isSuperAdmin) && (
        <div className="request-footer card mt-6 flex flex-wrap items-center justify-between gap-3 px-5 py-3" data-testid="request-footer" aria-label="Request actions" role="group">
          {raiseAgainHref ? (
            <Link href={raiseAgainHref} className="link inline-flex min-h-11 items-center gap-2 text-label">
              <Repeat2 aria-hidden="true" className="h-4 w-4 shrink-0" />
              Raise again like this
            </Link>
          ) : (
            <span />
          )}
          {isSuperAdmin && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Link href={`/superadmin/data/danger-zone/requests?q=${encodeURIComponent(view.requestNo)}`} className="btn-secondary btn-compact inline-flex items-center gap-1.5">
                <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                Super Admin
              </Link>
              <Link href={`/superadmin/control/request/${view.id}`} className="btn-secondary btn-compact" data-testid="control-panel-link">
                Change, archive or delete
              </Link>
              <Hint text="Remove this request from every screen." align="end" />
              <DeleteRequestButton requestId={view.id} requestNo={view.requestNo} redirectTo="/superadmin/data/danger-zone/requests?tab=deleted" />
            </div>
          )}
        </div>
      )}
      {/* Room for the phone decision bar, so it never covers the page's end. */}
      {view.myTasks[0] && <div aria-hidden="true" className="h-16 md:hidden" />}
    </>
  );
}

// A1: how long the approval stays valid (types with a validity period).
function ValidityBadge({ validUntil }: { validUntil: Date | null }) {
  const state = expiryState(validUntil);
  if (state === "NONE" || !validUntil) return null;
  const day = formatDate(validUntil);
  if (state === "EXPIRED")
    return (
      <span data-testid="validity" className="rounded-full bg-danger-50 px-2.5 py-0.5 text-caption font-semibold text-danger-600">
        Expired on {day}
      </span>
    );
  return (
    <span data-testid="validity" className={`rounded-full px-2.5 py-0.5 text-caption font-semibold ${state === "EXPIRING" ? "bg-warning-50 text-warning-600" : "bg-surface-muted text-ink-muted"}`}>
      Valid until {day}
    </span>
  );
}
