import { RotateCcw } from "lucide-react";
import { SafeText } from "@/features/ui/SafeText";
import { Badge } from "@/features/ui/Display";
import { indiaDateTime } from "@/features/requests/request-page";
import { plainTextAnywhere } from "@/lib/richtext/text";
import { RESUMPTION_FIELD_LABEL, RESUMPTION_LABEL } from "@/lib/approvals/resumption";
import type { RequestView } from "@/server/approvals/view";

// v1.132.0 (D-864, owner's spec): the approval's review cycle on the request
// page: the approval type and its resumption behaviour (the one this request
// was submitted with), where it waits, the round and resubmission count, every
// change request with its comment, and the history grouped by round (the
// current round open, earlier rounds folded). Read-only; the history itself is
// append-only (earlier rounds are never deleted).
export function ReviewCycles({ view }: { view: Pick<RequestView, "workflowName" | "isCustom" | "review" | "timeline" | "status"> }) {
  const { review } = view;
  const rounds = [...new Set(view.timeline.map((entry) => entry.round))].sort((a, b) => b - a);
  const resubmissionOf = new Map(review.resubmissions.map((item) => [item.round, item]));
  const facts: [string, React.ReactNode][] = [
    ["Approval type", view.isCustom ? `Custom approval (${view.workflowName})` : view.workflowName],
    [RESUMPTION_FIELD_LABEL, <span key="policy" data-testid="review-policy">{RESUMPTION_LABEL[review.policy]}</span>],
    ["Review round", <span key="round" data-testid="review-round">{review.round}</span>],
    ["Resubmissions", <span key="count" data-testid="review-resubmissions">{review.resubmissionCount}</span>],
    ["Current step", review.currentSteps.length ? review.currentSteps.join(", ") : "—"],
    ["Current approver", <span key="approvers" data-testid="review-approvers">{review.currentApprovers.length ? review.currentApprovers.join(", ") : view.status === "CHANGES_REQUIRED" ? "Waiting for the requester's changes" : "—"}</span>],
  ];
  return (
    <section className="card px-5 py-4" aria-labelledby="review-cycle" data-testid="review-cycle">
      <h2 id="review-cycle" className="mb-3 flex items-center gap-2 font-semibold">
        <RotateCcw aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
        Review cycle
      </h2>
      <dl className="grid gap-x-4 gap-y-2 text-label sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-ink-muted">{label}</dt>
            <dd className="break-words font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {review.typePolicy !== review.policy && (
        <p className="mt-2 text-caption text-ink-muted" data-testid="review-policy-note">
          The approval type now uses “{RESUMPTION_LABEL[review.typePolicy]}”; this request keeps the behaviour it was submitted with.
        </p>
      )}
      {review.outcome && (
        <p className="mt-3 rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600" data-testid="review-outcome">
          {review.outcome}
        </p>
      )}

      {review.changeRequests.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-label font-semibold">Changes requested</h3>
          <ol className="space-y-2" data-testid="review-change-requests">
            {[...review.changeRequests].reverse().map((item, index) => (
              <li key={`${item.round}-${index}`} className="rounded-md border border-line px-3 py-2 text-label">
                <p className="text-caption text-ink-muted">
                  Round {item.round} · {item.byName} at “{item.stepLabel}” · {indiaDateTime(item.at, true)}
                </p>
                <p className="mt-0.5 whitespace-pre-line break-words">
                  <SafeText text={plainTextAnywhere(item.comment)} />
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}

      {rounds.length > 1 && (
        <div className="mt-4 space-y-2" data-testid="review-rounds">
          <h3 className="text-label font-semibold">History by round</h3>
          {rounds.map((round) => {
            const entries = view.timeline.filter((entry) => entry.round === round);
            const resubmission = resubmissionOf.get(round);
            const current = round === review.round;
            return (
              <details key={round} open={current} className="rounded-md border border-line px-3 py-2" data-testid={`review-round-${round}`}>
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-label font-medium">
                  <span>
                    Round {round} {current ? "(current)" : "(previous)"}
                  </span>
                  {resubmission?.label && (
                    <Badge tone={resubmission.policy === "BEGINNING" ? "info" : "neutral"} className="align-middle">
                      <span data-testid="review-resubmission-label">{resubmission.label}</span>
                    </Badge>
                  )}
                </summary>
                <ol className="mt-2 space-y-1.5 border-l border-line pl-3">
                  {entries.map((entry) => (
                    // One text node ("what · when"): the Timeline card keeps the only element whose text is exactly the entry.
                    <li key={entry.id} className={`break-words text-label ${entry.rolledBack ? "text-ink-muted" : ""}`}>
                      {`${plainTextAnywhere(entry.text)} · ${indiaDateTime(entry.at, true)}`}
                    </li>
                  ))}
                </ol>
              </details>
            );
          })}
        </div>
      )}
    </section>
  );
}
