// ARS multi-level approval engine — data model (north star, D-000).
//
// A workflow is a GRAPH of nodes and edges, never fixed "Level 1–4"
// columns (G-16). Any number of levels, combined freely:
//   sequential   A → B → C
//   parallel     SPLIT → (A, B, C) → JOIN(ALL | ANY_ONE | ANY_N)
//   any-one      one APPROVAL node, several approvers, completion ANY_ONE
//   any-N-of-M   one APPROVAL node, completion ANY_N
//   conditional  CONDITION node with guarded edges + one default edge
//   hybrid       any nesting of the above
// The engine is pure: no database, no clock, no network. Callers pass the
// directory snapshot and "now", and persist the returned state.

export type ScalarValue = string | number | boolean | null;
export type FormData = Record<string, ScalarValue | ScalarValue[] | undefined>;

// ---- conditions ---------------------------------------------------------
export type ComparisonOperator =
  | "EQ"
  | "NEQ"
  | "GT"
  | "GTE"
  | "LT"
  | "LTE"
  | "IN"
  | "NOT_IN"
  | "CONTAINS"
  | "IS_EMPTY"
  | "IS_NOT_EMPTY";

export interface Comparison {
  field: string;
  operator: ComparisonOperator;
  value?: ScalarValue | ScalarValue[];
}

export interface ConditionGroup {
  op: "AND" | "OR";
  conditions: Condition[];
}

export type Condition = Comparison | ConditionGroup;

// ---- approvers ------------------------------------------------------------
export type ApproverSource =
  | { type: "USER"; userId: number }
  | { type: "ROLE"; roleCode: string }
  | { type: "REQUESTER_MANAGER" }
  | { type: "REQUESTER_MANAGERS_MANAGER" }
  | { type: "REQUESTER_DEPARTMENT_HOD" }
  | { type: "DEPARTMENT_HOD"; departmentId: number }
  | { type: "GROUP"; groupId: number }
  | { type: "FORM_FIELD_USER"; fieldKey: string }
  // Everyone active with this designation; optionally only in the
  // requester's own department (D-097).
  | { type: "DESIGNATION"; designationId: number; sameDepartment?: boolean }
  // The person who raised the request: for work steps and FYI only, never
  // an approver (no self-approval).
  | { type: "REQUESTER" };

export type CompletionRule = { type: "ALL" } | { type: "ANY_ONE" } | { type: "ANY_N"; n: number };

// ---- nodes & edges --------------------------------------------------------
interface BaseNode {
  id: string;
  label: string;
}

export interface StartNode extends BaseNode {
  kind: "START";
}

export interface EndNode extends BaseNode {
  kind: "END";
}

export interface ApprovalNode extends BaseNode {
  kind: "APPROVAL";
  approvers: ApproverSource[];
  completion: CompletionRule;
  // Skip this level when the condition matches (e.g. amount below a band).
  skipIf?: Condition;
  // When nobody eligible resolves: BLOCK (default, needs an admin) or SKIP.
  onNoApprover?: "BLOCK" | "SKIP";
  // Respond-within time (F-31). The engine only carries it; the job runner
  // turns it into reminders and escalation.
  slaHours?: number;
  // WORK (D-097): a task to do rather than a decision ("Mark as done"). It
  // can go to the requester, can't be rejected, and changes can still be
  // asked. Default APPROVE.
  mode?: "APPROVE" | "WORK";
  // D-273 (owner's journey brief): a WORK step that doesn't hold the request
  // up. The people get the work as linked tasks and the request moves on at
  // once; finishing the tasks doesn't decide anything on the request.
  background?: boolean;
  // v1.50.0 (owner): a WORK step's task priority and due date (YYYY-MM-DD,
  // end of that day in India). The due date replaces the respond-within time.
  workPriority?: "LOW" | "NORMAL" | "ELEVATED" | "IMPORTANT" | "HIGH" | "URGENT";
  workDueOn?: string;
}

// FYI (D-097): tells people the request reached this point, then moves on
// at once. Nobody has to act.
export interface NotifyNode extends BaseNode {
  kind: "NOTIFY";
  recipients: ApproverSource[];
  note?: string;
}

export interface SplitNode extends BaseNode {
  kind: "SPLIT";
}

// Waits for incoming branches: ALL, ANY_ONE, or ANY_N branches.
export interface JoinNode extends BaseNode {
  kind: "JOIN";
  completion: CompletionRule;
  // DR-01 (owner, 2 Nov 2026): what a rejection in one branch does, for an
  // ANY_ONE / ANY_N join. END (default, also when absent) ends the request;
  // WHEN_UNREACHABLE ends it only when the branches still able to finish
  // can no longer meet the join, otherwise the others keep deciding.
  onReject?: "END" | "WHEN_UNREACHABLE";
}

export interface ConditionNode extends BaseNode {
  kind: "CONDITION";
}

export type WorkflowNode = StartNode | EndNode | ApprovalNode | SplitNode | JoinNode | ConditionNode | NotifyNode;

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  // Only on edges leaving a CONDITION node. Checked in `order`; the first
  // match wins; the one `isDefault` edge is taken when nothing matches.
  condition?: Condition;
  isDefault?: boolean;
  order?: number;
}

export interface WorkflowDefinition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

// ---- directory (who is who) — a snapshot the caller builds -----------------
export interface Directory {
  isActive(userId: number): boolean;
  managerOf(userId: number): number | null;
  departmentHodOf(userId: number): number | null;
  hodOfDepartment(departmentId: number): number | null;
  usersWithRole(roleCode: string): number[];
  groupMembers(groupId: number): number[];
  usersWithDesignation(designationId: number): number[];
  departmentOf(userId: number): number | null;
  // Delegation (D-018): may `actorId` act for `approverId` right now?
  canActFor(actorId: number, approverId: number): boolean;
}

export interface EngineContext {
  requesterId: number;
  formData: FormData;
  now: string; // ISO timestamp, supplied by the caller
  // DR-02 (owner, 2 Nov 2026): only a predefined type IT ticked "May finish
  // without an approver" may end Approved with no human approval. Read by
  // startInstance only; it is kept on the request's state from then on.
  mayFinishWithoutApprover?: boolean;
}

// ---- runtime state (JSON-serialisable, persisted by the caller) -----------
export type InstanceStatus = "IN_PROGRESS" | "ON_HOLD" | "CHANGES_REQUIRED" | "APPROVED" | "REJECTED" | "CANCELLED";

export type NodeStatus = "WAITING" | "ACTIVE" | "APPROVED" | "REJECTED" | "SKIPPED" | "BLOCKED" | "CANCELLED";

export type TaskStatus = "PENDING" | "APPROVED" | "REJECTED" | "CHANGES_REQUESTED" | "NOT_REQUIRED" | "CANCELLED";

export interface ApprovalTask {
  id: string;
  nodeId: string;
  round: number; // only tasks of the current round count toward completion
  approverId: number;
  status: TaskStatus;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: number; // the authenticated actor (G-01)
  onBehalfOf?: number; // set when a delegate acted
  comment?: string;
  // EN-07: who held this task before an approver handed it on (this round),
  // so it can't be passed round in a circle.
  previousApprovers?: number[];
  // v1.121.0 (D-714, D-715): Super Admin rolled this decision back. The
  // decision stays on record (who, when, what, the comment); it no longer
  // counts. ROLLBACK: the step was rolled back (a new round; the status is
  // kept as it was, like a reopen). UNDO: this one decision was undone in its
  // own round, so the task is closed (CANCELLED) and `was` keeps what it was.
  rolledBack?: { kind: "ROLLBACK" | "UNDO"; at: string; by: number; reason: string; round: number; was?: TaskStatus };
}

export interface NodeState {
  status: NodeStatus;
  activatedAt?: string;
  completedAt?: string;
  reason?: string;
  notified?: number[]; // FYI step: who was told
  assigned?: number[]; // background work step (D-273): who was given the work
}

export interface InstanceState {
  status: InstanceStatus;
  round: number; // increments on every resubmission restart
  nodes: Record<string, NodeState>;
  tasks: ApprovalTask[];
  joins: Record<string, string[]>; // join node id → ids of edges that arrived
  // kind INFO (EN-05): the approver asked the requester a question; the
  // requester's answer resumes it. A plain hold has no kind.
  hold?: { nodeId: string; by: number; at: string; reason?: string; kind?: "HOLD" | "INFO" };
  // openNodeIds: every step that was still open when changes were asked, so
  // a restart "at the requesting step" also restarts parallel branches.
  // humanCheck (D-390, QA logic #2): the DR-02 human check that was open, so a
  // resubmit gives it back to the HOD instead of waking the anchor step's own approvers.
  // respondBy (v1.127.0, D-766): when the requester should respond by (ISO; the
  // approver's choice, or the default when respondByDefault). Absent before v1.127.0.
  changesRequested?: { nodeId: string; by: number; at: string; comment: string; openNodeIds: string[]; humanCheck?: { nodeId: string; endNodeId: string }; respondBy?: string; respondByDefault?: boolean };
  // DR-01: join id → incoming edges whose branch was rejected (WHEN_UNREACHABLE joins).
  failedJoinEdges?: Record<string, string[]>;
  // DR-02: stamped at submit from the type's setting (absent = a human must approve).
  mayFinishWithoutApprover?: boolean;
  // DR-02: the request reached End with no human approval, so this approval
  // step was given to the requester's HOD (or blocked for IT). Approving it
  // finishes the request at endNodeId.
  // v1.121.0: `was` = the anchor step's state before the check took its place.
  humanCheck?: { nodeId: string; endNodeId: string; was?: NodeStatus };
  // v1.121.0 (D-715): the human check that was passed last, so undoing that
  // approval puts the check back.
  humanCheckDone?: { nodeId: string; endNodeId: string; at: string; was?: NodeStatus };
  seq: number;
}

// ---- events the caller turns into notifications / audit / timeline ---------
export type EngineEvent =
  | { type: "NODE_ACTIVATED"; nodeId: string }
  | { type: "TASK_CREATED"; taskId: string; nodeId: string; approverId: number }
  | { type: "NODE_APPROVED"; nodeId: string }
  | { type: "NODE_SKIPPED"; nodeId: string; reason: "SKIP_CONDITION" | "NO_APPROVER" | "SKIPPED_BY_IT" }
  | { type: "NODE_BLOCKED"; nodeId: string; reason: "NO_ELIGIBLE_APPROVER" | "NOT_ENOUGH_APPROVERS" | "NO_MATCHING_BRANCH" }
  | { type: "TASK_DECIDED"; taskId: string; nodeId: string; decision: Decision; actorId: number; onBehalfOf?: number }
  | { type: "TASKS_CLOSED"; nodeId: string; taskIds: string[]; status: "NOT_REQUIRED" | "CANCELLED" }
  | { type: "BRANCH_TAKEN"; nodeId: string; edgeId: string; isDefault: boolean }
  | { type: "INSTANCE_APPROVED" }
  | { type: "INSTANCE_REJECTED"; nodeId: string; actorId: number; comment: string }
  | { type: "CHANGES_REQUESTED"; nodeId: string; actorId: number; comment: string; respondBy?: string; respondByDefault?: boolean }
  | { type: "PUT_ON_HOLD"; nodeId: string; actorId: number; reason?: string }
  | { type: "RESUMED"; actorId: number; heldSince?: string; pendingApproverIds?: number[] }
  // v1.132.0 (D-864): policy = the Approval resumption behaviour applied (absent on events before v1.132.0).
  | { type: "RESUBMITTED"; round: number; restartNodeId: string; changesAskedBy?: number; policy?: "BEGINNING" | "REQUESTING_STEP" }
  // DR-09 (owner, 2 Nov 2026): the new values changed the route. Node ids of
  // the approval steps now on / no longer on the route, those whose approver
  // (a person field) changed, and where the request restarted.
  | { type: "ROUTE_CHANGED"; added: string[]; removed: string[]; approverChanged: string[]; restartNodeIds: string[]; fromBeginning: boolean }
  // DR-01: a branch was rejected but its join can still be met; the others carry on.
  | { type: "BRANCH_ENDED"; nodeId: string; joinId: string }
  // DR-02: nobody approved anything, so a human approval was asked for.
  | { type: "HUMAN_APPROVAL_ROUTED"; nodeId: string; to: "HOD" | "IT"; userIds: number[] }
  | { type: "NOTIFIED"; nodeId: string; userIds: number[]; note?: string }
  // rerun (v1.121.0, D-716): handed out again after a Super Admin rollback; a
  // person who still has the earlier task of this step isn't given a second one.
  | { type: "WORK_ASSIGNED"; nodeId: string; label: string; userIds: number[]; slaHours?: number; workPriority?: "LOW" | "NORMAL" | "ELEVATED" | "IMPORTANT" | "HIGH" | "URGENT"; workDueOn?: string; rerun?: boolean }
  | { type: "BLOCK_RESOLVED"; nodeId: string; actorId: number; action: BlockAction["action"]; userIds?: number[]; reason: string }
  | { type: "TASK_REASSIGNED"; taskId: string; nodeId: string; fromId: number; toId: number; actorId: number; reason?: string; byApprover?: boolean }
  | { type: "WITHDRAWN"; actorId: number; reason?: string; closedTaskIds: string[]; approverIds: number[] }
  | { type: "DELETED"; actorId: number; reason: string; closedTaskIds: string[]; approverIds: number[]; wasOpen: boolean }
  | { type: "REOPENED"; actorId: number; reason: string; round: number }
  // v1.6.0 (EN-04, EN-05)
  | { type: "RECALLED"; actorId: number; reason: string; closedTaskIds: string[]; approverIds: number[] }
  | { type: "INFO_REQUESTED"; nodeId: string; actorId: number; question: string }
  // v1.59.0 (D-357): the approver this request waits on changed its values (fieldKeys) and/or the levels to come.
  | { type: "DETAILS_CHANGED"; nodeId: string; actorId: number; reason: string; fieldKeys: string[]; fieldLabels: string[]; levelsChanged: boolean; round: number; onBehalfOf?: number; earlierApproverIds: number[] }
  | { type: "INFO_ANSWERED"; actorId: number; answer: string; askedBy: number; heldSince: string; pendingApproverIds: number[] }
  // v1.94.0 (D-457, owner: "logged override"): a change made by Super Admin.
  // Recorded before the engine events it caused (append-only; earlier
  // decisions stay on record). notifyIds: the people involved who are told.
  | { type: "SUPER_ADMIN_OVERRIDE"; actorId: number; action: SuperAdminOverrideAction; reason: string; summary: string; notifyIds: number[]; before?: Record<string, unknown>; after?: Record<string, unknown> }
  // v1.94.0 (D-458, owner: "on behalf of"): Super Admin raised it for the requester.
  | { type: "CREATED_ON_BEHALF"; actorId: number; onBehalfOf: number }
  // v1.121.0 (D-714): Super Admin rolled the request back to a step it had
  // reached: a new round from there. resetNodeIds: the chosen step and the
  // steps after it that had been reached; restartNodeIds: other steps that run
  // again (open, closed or rejected ones feeding the reset part);
  // rolledBackTaskIds / rolledBackApproverIds: decisions that no longer count
  // (kept on record); withdrawn*: approvals that were waiting and were closed.
  | {
      type: "ROLLED_BACK";
      actorId: number;
      reason: string;
      nodeId: string;
      fromStatus: InstanceStatus;
      round: number;
      resetNodeIds: string[];
      restartNodeIds: string[];
      rolledBackTaskIds: string[];
      rolledBackApproverIds: number[];
      withdrawnTaskIds: string[];
      withdrawnApproverIds: number[];
    }
  // v1.121.0 (D-715): Super Admin undid the last decision: its approver
  // decides again (newTaskId); what it caused is withdrawn (resetNodeIds,
  // withdrawn*); steps it closed open again (reopenedNodeIds).
  | {
      type: "DECISION_UNDONE";
      actorId: number;
      reason: string;
      nodeId: string;
      taskId: string;
      approverId: number;
      decidedBy: number;
      decision: Decision;
      decidedAt: string;
      fromStatus: InstanceStatus;
      round: number;
      newTaskId: string;
      resetNodeIds: string[];
      reopenedNodeIds: string[];
      withdrawnTaskIds: string[];
      withdrawnApproverIds: number[];
    }
  // v1.124.0 (D-736, D-737): Super Admin added an approval step to this
  // request's own route (the approval type is not changed), before or after a
  // step not decided yet. waitingNow: it went before the step waiting now, so
  // that step's open approvals were withdrawn (withdrawn*) and decisions given
  // on it this round set aside (setAsideTaskIds, kept on record); its people
  // are asked again after the new step.
  | {
      type: "STEP_ADDED";
      actorId: number;
      reason: string;
      nodeId: string;
      label: string;
      position: "BEFORE" | "AFTER";
      anchorNodeId: string;
      approverIds: number[];
      completion: "ALL" | "ANY_ONE";
      waitingNow: boolean;
      withdrawnTaskIds: string[];
      withdrawnApproverIds: number[];
      setAsideTaskIds: string[];
    }
  // v1.125.0 (D-743): Super Admin removed a step not decided yet from this
  // request's own route (unlike a skip, it is no longer on the route). When it
  // was waiting, its open approvals were withdrawn and decisions given on it this
  // round set aside (kept on record); the request moved on to what came after it.
  | {
      type: "STEP_REMOVED";
      actorId: number;
      reason: string;
      nodeId: string;
      label: string;
      wasStatus: NodeStatus;
      withdrawnTaskIds: string[];
      withdrawnApproverIds: number[];
      setAsideTaskIds: string[];
    }
  // v1.125.0 (D-744): a step not decided yet renamed on this request's route.
  | { type: "STEP_RENAMED"; actorId: number; reason: string; nodeId: string; from: string; to: string }
  // v1.125.0 (D-744): how a step not decided yet decides (All / Any one / N of M).
  // completedNow: the approvals already given meet the new rule, so the step finished.
  | { type: "STEP_RULE_CHANGED"; actorId: number; reason: string; nodeId: string; from: CompletionRule; to: CompletionRule; completedNow: boolean }
  // v1.125.0 (D-745): two steps not decided yet swapped places (nodeId moved
  // earlier / later past otherNodeId). When the step waiting now moved later,
  // its open approvals were withdrawn and decisions this round set aside.
  | {
      type: "STEP_MOVED";
      actorId: number;
      reason: string;
      nodeId: string;
      otherNodeId: string;
      direction: "EARLIER" | "LATER";
      withdrawnTaskIds: string[];
      withdrawnApproverIds: number[];
      setAsideTaskIds: string[];
    }
  // v1.125.0 (D-746): a person taken off a step not decided yet: their open
  // approval closed (taskIds) and / or named-person source dropped from the
  // route copy. completedStep: the people left had already met the rule.
  | { type: "APPROVER_REMOVED"; actorId: number; reason: string; nodeId: string; userId: number; taskIds: string[]; fromRoute: boolean; completedStep: boolean };

export type SuperAdminOverrideAction =
  | "EDIT_FIELDS"
  | "CHANGE_APPROVER"
  | "ADD_APPROVER"
  | "SKIP_STEP"
  | "FORCE_STATUS"
  | "REOPEN"
  | "ROLLBACK_TO_STEP"
  | "UNDO_DECISION"
  | "ADD_STEP"
  | "ARCHIVE"
  | "UNARCHIVE"
  | "BIN"
  | "RESTORE"
  // v1.125.0 (D-743..D-752): the rest of the Super Admin modification set.
  | "REMOVE_STEP"
  | "RENAME_STEP"
  | "CHANGE_RULE"
  | "MOVE_STEP"
  | "REMOVE_APPROVER"
  | "SET_STEP_DUE"
  | "SET_RESPOND_BY"
  | "CHANGE_REQUESTER"
  | "SET_RESUMPTION"
  | "ADD_ATTACHMENT"
  | "REMOVE_ATTACHMENT"
  | "HOLD"
  | "RESUME"
  | "RESTORE_TO_PROGRESS"
  | "ADD_WATCHER"
  | "REMOVE_WATCHER"
  | "HIDE_COMMENT";

export type Decision = "APPROVE" | "REJECT" | "REQUEST_CHANGES";

// How IT moves a blocked step on (D-098).
export type BlockAction =
  | { action: "ASSIGN"; userIds: number[] } // approval/work step: these people decide
  | { action: "SKIP" } // treat the step as not needed
  | { action: "RETRY" } // resolve the approvers again (after fixing the masters)
  | { action: "TAKE_PATH"; edgeId: string }; // choice with no matching path

export interface EngineResult {
  state: InstanceState;
  events: EngineEvent[];
}

export type EngineErrorCode =
  | "INVALID_WORKFLOW"
  | "NOT_IN_PROGRESS"
  | "NOT_ON_HOLD"
  | "NOT_CHANGES_REQUIRED"
  | "NOT_AUTHORISED"
  | "COMMENT_REQUIRED"
  | "UNKNOWN_NODE"
  | "INVALID_REASSIGN"
  | "NOT_OPEN"
  | "NOT_APPROVED"
  | "NOT_BLOCKED"
  | "INVALID_ACTION"
  | "NOT_RECALLABLE"
  | "ALREADY_DECIDED";

export class EngineError extends Error {
  constructor(
    readonly code: EngineErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EngineError";
  }
}
