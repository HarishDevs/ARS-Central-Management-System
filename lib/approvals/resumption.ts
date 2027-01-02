// v1.132.0 (D-861): "Approval resumption behaviour", the owner's words.
// Pure (no server imports) so the Admin form, the request page and the
// server share one set of labels. Stored values are the engine's
// RestartPolicy (D-101): BEGINNING and REQUESTING_STEP.
export type ResubmitPolicy = "REQUESTING_STEP" | "BEGINNING";

export const RESUBMIT_POLICIES: readonly ResubmitPolicy[] = ["BEGINNING", "REQUESTING_STEP"];
export const DEFAULT_RESUBMIT_POLICY: ResubmitPolicy = "BEGINNING";

export const isResubmitPolicy = (value: unknown): value is ResubmitPolicy => value === "BEGINNING" || value === "REQUESTING_STEP";

export const RESUMPTION_FIELD_LABEL = "Approval resumption behaviour";

export const RESUMPTION_LABEL: Record<ResubmitPolicy, string> = {
  BEGINNING: "Restart from first approver",
  REQUESTING_STEP: "Resume from requesting approver",
};

export const RESUMPTION_HELP: Record<ResubmitPolicy, string> = {
  BEGINNING:
    "When an approver requests changes, the requester must make the necessary modifications and resubmit the application. After resubmission, the entire approval workflow will restart from the first approver, irrespective of the approval level at which changes were requested.",
  REQUESTING_STEP:
    "When an approver requests changes, the requester must make the necessary modifications and resubmit the application. After resubmission, the approval workflow will resume from the same approver who requested the changes. Previously completed approval levels will remain approved.",
};

// The label on a resubmission in the request's history.
export function resubmissionLabel(restartedFromFirst: boolean, askedByName: string | null): string {
  return restartedFromFirst ? "Restarted from the first approver" : `Resumed from ${askedByName ?? "the approver who asked for changes"}`;
}
