import { evaluateCondition } from "@/server/engine/conditions";
import { planReroute } from "@/server/engine/reroute";
import { validateWorkflow } from "@/server/engine/validate";
import {
  EngineError,
  type ApprovalNode,
  type BlockAction,
  type NotifyNode,
  type ApprovalTask,
  type ApproverSource,
  type CompletionRule,
  type Decision,
  type Directory,
  type EngineContext,
  type EngineEvent,
  type EngineResult,
  type InstanceState,
  type InstanceStatus,
  type JoinNode,
  type NodeState,
  type NodeStatus,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
} from "@/server/engine/types";

// The multi-level approval engine (north star, D-000; F-10 to F-27).
// Pure functions: (definition, state, input) → new state + events. The
// caller persists the state, records the events on the timeline/audit and
// turns them into notifications.

// ---------------------------------------------------------------- helpers --

class Graph {
  readonly nodes = new Map<string, WorkflowNode>();
  readonly outgoing = new Map<string, WorkflowEdge[]>();
  readonly incoming = new Map<string, WorkflowEdge[]>();

  constructor(definition: WorkflowDefinition) {
    for (const node of definition.nodes) {
      this.nodes.set(node.id, node);
      this.outgoing.set(node.id, []);
      this.incoming.set(node.id, []);
    }
    for (const edge of definition.edges) {
      this.outgoing.get(edge.from)?.push(edge);
      this.incoming.get(edge.to)?.push(edge);
    }
    for (const list of this.outgoing.values()) list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  node(id: string): WorkflowNode {
    const node = this.nodes.get(id);
    if (!node) throw new EngineError("UNKNOWN_NODE", `Unknown step ${id}`);
    return node;
  }

  start(): WorkflowNode {
    const start = [...this.nodes.values()].find((node) => node.kind === "START");
    if (!start) throw new EngineError("INVALID_WORKFLOW", "Workflow has no Start.");
    return start;
  }
}

function clone(state: InstanceState): InstanceState {
  return JSON.parse(JSON.stringify(state)) as InstanceState;
}

function required(rule: CompletionRule, total: number): number {
  if (rule.type === "ALL") return total;
  if (rule.type === "ANY_ONE") return 1;
  return rule.n;
}

// Resolve approver sources to active user ids. The requester is never
// their own approver (no self-approval) unless the step is work or an FYI
// (allowRequester); duplicates collapse into one task.
export function resolveApprovers(sources: ApproverSource[], context: EngineContext, directory: Directory, options: { allowRequester?: boolean } = {}): number[] {
  const ids: number[] = [];
  const add = (id: number | null | undefined) => {
    if (typeof id === "number" && Number.isInteger(id) && id > 0) ids.push(id);
  };
  for (const source of sources) {
    switch (source.type) {
      case "USER":
        add(source.userId);
        break;
      case "ROLE":
        directory.usersWithRole(source.roleCode).forEach(add);
        break;
      case "REQUESTER_MANAGER":
        add(directory.managerOf(context.requesterId));
        break;
      case "REQUESTER_MANAGERS_MANAGER": {
        const manager = directory.managerOf(context.requesterId);
        add(manager === null ? null : directory.managerOf(manager));
        break;
      }
      case "REQUESTER_DEPARTMENT_HOD":
        add(directory.departmentHodOf(context.requesterId));
        break;
      case "DEPARTMENT_HOD":
        add(directory.hodOfDepartment(source.departmentId));
        break;
      case "GROUP":
        directory.groupMembers(source.groupId).forEach(add);
        break;
      case "FORM_FIELD_USER": {
        const value = context.formData[source.fieldKey];
        (Array.isArray(value) ? value : [value]).forEach((item) => add(typeof item === "string" ? Number(item) : (item as number)));
        break;
      }
      case "DESIGNATION": {
        const department = source.sameDepartment ? directory.departmentOf(context.requesterId) : null;
        directory
          .usersWithDesignation(source.designationId)
          .filter((id) => !source.sameDepartment || (department !== null && directory.departmentOf(id) === department))
          .forEach(add);
        break;
      }
      case "REQUESTER":
        add(context.requesterId);
        break;
    }
  }
  return [...new Set(ids)].filter((id) => (options.allowRequester || id !== context.requesterId) && directory.isActive(id));
}

const isWork = (node: WorkflowNode): boolean => node.kind === "APPROVAL" && node.mode === "WORK";

// --------------------------------------------------------------- runtime --

class Run {
  readonly events: EngineEvent[] = [];

  constructor(
    readonly graph: Graph,
    readonly state: InstanceState,
    readonly context: EngineContext,
    readonly directory: Directory,
  ) {}

  private nextId(prefix: string): string {
    this.state.seq += 1;
    return `${prefix}${this.state.seq}`;
  }

  // Follow every outgoing edge of a finished node (a SPLIT fans out; other
  // nodes have one outgoing edge; a CONDITION picks one).
  advanceFrom(nodeId: string): void {
    const node = this.graph.node(nodeId);
    const edges = this.graph.outgoing.get(nodeId) ?? [];
    if (node.kind === "CONDITION") {
      const chosen = edges.find((edge) => !edge.isDefault && edge.condition && evaluateCondition(edge.condition, this.context.formData)) ?? edges.find((edge) => edge.isDefault);
      if (!chosen) {
        this.block(nodeId, "NO_MATCHING_BRANCH");
        return;
      }
      this.events.push({ type: "BRANCH_TAKEN", nodeId, edgeId: chosen.id, isDefault: Boolean(chosen.isDefault) });
      this.arrive(chosen);
      return;
    }
    for (const edge of edges) {
      if (this.state.status !== "IN_PROGRESS") return;
      this.arrive(edge);
    }
  }

  arrive(edge: WorkflowEdge): void {
    const target = this.graph.node(edge.to);
    if (target.kind === "JOIN") {
      this.arriveAtJoin(target, edge);
      return;
    }
    this.activate(target);
  }

  private arriveAtJoin(join: JoinNode, edge: WorkflowEdge): void {
    const nodeState = this.state.nodes[join.id]!;
    if (nodeState.status === "APPROVED" || nodeState.status === "CANCELLED") return; // late branch
    const arrived = (this.state.joins[join.id] ??= []);
    if (!arrived.includes(edge.id)) arrived.push(edge.id);
    nodeState.status = "ACTIVE";
    nodeState.activatedAt ??= this.context.now;
    const total = (this.graph.incoming.get(join.id) ?? []).length;
    if (arrived.length >= required(join.completion, total)) {
      nodeState.status = "APPROVED";
      nodeState.completedAt = this.context.now;
      this.events.push({ type: "NODE_APPROVED", nodeId: join.id });
      this.cancelOpenBranchesInto(join.id);
      this.advanceFrom(join.id);
    }
  }

  // When a JOIN is satisfied early (ANY_ONE / ANY_N), branches still in
  // progress are no longer needed: close their steps and tasks.
  private cancelOpenBranchesInto(joinId: string): void {
    const upstream = new Set<string>();
    const stack = [joinId];
    while (stack.length) {
      const id = stack.pop()!;
      for (const edge of this.graph.incoming.get(id) ?? []) {
        const from = this.graph.nodes.get(edge.from);
        if (!from || upstream.has(from.id) || from.kind === "SPLIT" || from.kind === "START") continue;
        upstream.add(from.id);
        stack.push(from.id);
      }
    }
    for (const id of upstream) {
      const nodeState = this.state.nodes[id];
      if (nodeState && (nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")) {
        nodeState.status = "CANCELLED";
        nodeState.completedAt = this.context.now;
        nodeState.reason = "NOT_REQUIRED";
        this.closeTasks(id, "NOT_REQUIRED");
      }
    }
  }

  activate(node: WorkflowNode): void {
    const nodeState = this.state.nodes[node.id]!;
    switch (node.kind) {
      case "START":
      case "SPLIT":
      case "CONDITION":
        nodeState.status = "APPROVED";
        nodeState.activatedAt = this.context.now;
        nodeState.completedAt = this.context.now;
        this.advanceFrom(node.id);
        return;
      case "END":
        if (this.needsHumanApproval(node.id)) return;
        nodeState.status = "APPROVED";
        nodeState.activatedAt = this.context.now;
        nodeState.completedAt = this.context.now;
        this.finishApproved();
        return;
      case "JOIN":
        return; // reached only through arriveAtJoin
      case "APPROVAL":
        this.activateApproval(node);
        return;
      case "NOTIFY":
        this.activateNotify(node);
        return;
    }
  }

  // FYI: tell the people, then carry straight on (nothing to decide).
  private activateNotify(node: NotifyNode): void {
    const nodeState = this.state.nodes[node.id]!;
    const userIds = resolveApprovers(node.recipients, this.context, this.directory, { allowRequester: true });
    nodeState.status = "APPROVED";
    nodeState.activatedAt = this.context.now;
    nodeState.completedAt = this.context.now;
    nodeState.notified = userIds;
    this.events.push({ type: "NOTIFIED", nodeId: node.id, userIds, ...(node.note ? { note: node.note } : {}) });
    this.advanceFrom(node.id);
  }

  private activateApproval(node: ApprovalNode): void {
    const nodeState = this.state.nodes[node.id]!;
    nodeState.activatedAt = this.context.now;
    nodeState.reason = undefined;
    if (node.skipIf && evaluateCondition(node.skipIf, this.context.formData)) {
      this.skip(node.id, "SKIP_CONDITION");
      return;
    }
    const approvers = resolveApprovers(node.approvers, this.context, this.directory, { allowRequester: isWork(node) });
    if (approvers.length === 0) {
      if (node.onNoApprover === "SKIP") this.skip(node.id, "NO_APPROVER");
      else this.block(node.id, "NO_ELIGIBLE_APPROVER");
      return;
    }
    // D-273: work that doesn't hold the request up is handed out (as linked
    // tasks, by the service) and the request moves on at once.
    if (isWork(node) && node.background) {
      // v1.121.0 (D-716): a step a Super Admin rollback reset keeps who had
      // the work; handing it out again is marked `rerun` (no second task each).
      const rerun = (nodeState.assigned ?? []).length > 0;
      nodeState.status = "APPROVED";
      nodeState.completedAt = this.context.now;
      nodeState.assigned = approvers;
      this.events.push({ type: "WORK_ASSIGNED", nodeId: node.id, label: node.label, userIds: approvers, ...(node.slaHours ? { slaHours: node.slaHours } : {}), ...(node.workPriority ? { workPriority: node.workPriority } : {}), ...(node.workDueOn ? { workDueOn: node.workDueOn } : {}), ...(rerun ? { rerun: true } : {}) });
      this.advanceFrom(node.id);
      return;
    }
    if (approvers.length < required(node.completion, approvers.length)) {
      this.block(node.id, "NOT_ENOUGH_APPROVERS");
      return;
    }
    this.openTasks(node, approvers);
  }

  // The step waits for these people (resolved, or chosen by IT for a
  // blocked step).
  openTasks(node: ApprovalNode, approvers: readonly number[]): void {
    const nodeState = this.state.nodes[node.id]!;
    nodeState.status = "ACTIVE";
    nodeState.activatedAt = this.context.now;
    nodeState.reason = undefined;
    this.events.push({ type: "NODE_ACTIVATED", nodeId: node.id });
    for (const approverId of approvers) {
      const task: ApprovalTask = {
        id: this.nextId("t"),
        nodeId: node.id,
        round: this.state.round,
        approverId,
        status: "PENDING",
        createdAt: this.context.now,
      };
      this.state.tasks.push(task);
      this.events.push({ type: "TASK_CREATED", taskId: task.id, nodeId: node.id, approverId });
    }
  }

  skip(nodeId: string, reason: "SKIP_CONDITION" | "NO_APPROVER" | "SKIPPED_BY_IT"): void {
    const nodeState = this.state.nodes[nodeId]!;
    nodeState.status = "SKIPPED";
    nodeState.completedAt = this.context.now;
    nodeState.reason = reason;
    this.events.push({ type: "NODE_SKIPPED", nodeId, reason });
    this.advanceFrom(nodeId);
  }

  private block(nodeId: string, reason: "NO_ELIGIBLE_APPROVER" | "NOT_ENOUGH_APPROVERS" | "NO_MATCHING_BRANCH"): void {
    const nodeState = this.state.nodes[nodeId]!;
    nodeState.status = "BLOCKED";
    nodeState.reason = reason;
    this.events.push({ type: "NODE_BLOCKED", nodeId, reason });
  }

  closeTasks(nodeId: string | null, status: "NOT_REQUIRED" | "CANCELLED"): void {
    const byNode = new Map<string, string[]>();
    for (const task of this.state.tasks) {
      if (task.status !== "PENDING" || (nodeId !== null && task.nodeId !== nodeId)) continue;
      task.status = status;
      task.decidedAt = this.context.now;
      byNode.set(task.nodeId, [...(byNode.get(task.nodeId) ?? []), task.id]);
    }
    for (const [id, taskIds] of byNode) this.events.push({ type: "TASKS_CLOSED", nodeId: id, taskIds, status });
  }

  // D-245 (audit DB-005): a request never finishes approved without at least
  // one independent approval. When steps were skipped for having nobody to
  // approve ("if nobody: skip") and nobody approved anything, the last such
  // step blocks instead, so IT is told and chooses who decides. Steps skipped
  // by a rule IT set, or by IT itself, still count as decided by design.
  private blockIfNobodyDecided(): boolean {
    const decided = this.state.tasks.some((task) => task.status === "APPROVED" && !task.rolledBack && !isWork(this.graph.node(task.nodeId)));
    if (decided) return false;
    const skipped = [...this.graph.nodes.values()].filter((node) => node.kind === "APPROVAL" && !isWork(node) && this.state.nodes[node.id]?.status === "SKIPPED" && this.state.nodes[node.id]?.reason === "NO_APPROVER");
    const last = skipped.at(-1);
    if (!last) return false;
    this.state.nodes[last.id]!.completedAt = undefined;
    this.block(last.id, "NO_ELIGIBLE_APPROVER");
    return true;
  }

  // DR-02 (owner, 2 Nov 2026): a request never ends Approved without at
  // least one human approval, unless it is of a predefined type IT ticked
  // "May finish without an approver" (stamped on the state at submit; those
  // keep the D-245 rule above). Otherwise, at End with nobody having
  // approved, an approval step is given to the requester's HOD; with no HOD
  // it blocks, so IT is told and chooses who decides (the existing fallback
  // for steps nobody can approve, D-098). Approving it finishes the request.
  private needsHumanApproval(endNodeId: string): boolean {
    if (this.state.mayFinishWithoutApprover) return this.blockIfNobodyDecided();
    if (this.hasHumanApproval()) return false;
    this.routeToHuman(endNodeId);
    return true;
  }

  // An approval (not work) approved by a person, on a step whose outcome
  // still stands (a reopen or a restart doesn't count older approvals).
  private hasHumanApproval(): boolean {
    return this.state.tasks.some((task) => {
      const node = this.graph.nodes.get(task.nodeId);
      return task.status === "APPROVED" && !task.rolledBack && node?.kind === "APPROVAL" && !isWork(node) && this.state.nodes[task.nodeId]?.status === "APPROVED";
    });
  }

  // anchorId (D-390): a resubmit puts the human check back on the same step.
  routeToHuman(endNodeId: string, anchorId?: string): void {
    const approvals = [...this.graph.nodes.values()].filter((node): node is ApprovalNode => node.kind === "APPROVAL" && !isWork(node));
    const status = (node: ApprovalNode) => this.state.nodes[node.id]?.status;
    // The step that stands for "the approval": the last one skipped on the
    // way, else the last one not used (validation guarantees one exists).
    const anchor =
      (anchorId !== undefined ? approvals.find((node) => node.id === anchorId) : undefined) ??
      approvals.filter((node) => status(node) === "SKIPPED").at(-1) ??
      approvals.filter((node) => status(node) === "WAITING" || status(node) === "CANCELLED").at(-1) ??
      approvals.at(-1);
    if (!anchor) throw new EngineError("INVALID_WORKFLOW", "Workflow has no approval step.");
    const hod = resolveApprovers([{ type: "REQUESTER_DEPARTMENT_HOD" }], this.context, this.directory);
    const was = this.state.nodes[anchor.id]?.status;
    this.state.humanCheck = { nodeId: anchor.id, endNodeId, ...(was ? { was } : {}) };
    const nodeState = (this.state.nodes[anchor.id] ??= { status: "WAITING" });
    nodeState.completedAt = undefined;
    this.events.push({ type: "HUMAN_APPROVAL_ROUTED", nodeId: anchor.id, to: hod.length ? "HOD" : "IT", userIds: hod });
    if (hod.length) this.openTasks(anchor, hod);
    else {
      nodeState.activatedAt = this.context.now;
      this.block(anchor.id, "NO_ELIGIBLE_APPROVER");
    }
  }

  isHumanCheck(nodeId: string): boolean {
    return this.state.humanCheck?.nodeId === nodeId;
  }

  // How many approvals a step needs; the DR-02 human check needs one.
  need(node: ApprovalNode, total: number): number {
    return this.isHumanCheck(node.id) ? 1 : required(node.completion, total);
  }

  finishApproved(): void {
    this.state.status = "APPROVED";
    for (const [id, nodeState] of Object.entries(this.state.nodes)) {
      if (nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED") {
        nodeState.status = "CANCELLED";
        nodeState.reason = "NOT_REQUIRED";
        nodeState.completedAt = this.context.now;
        this.closeTasks(id, "NOT_REQUIRED");
      }
    }
    this.events.push({ type: "INSTANCE_APPROVED" });
  }

  endActiveSteps(): void {
    for (const nodeState of Object.values(this.state.nodes)) {
      if (nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED") {
        nodeState.status = "CANCELLED";
        nodeState.completedAt = this.context.now;
      }
    }
  }

  // Called after a task decision on an APPROVAL node.
  evaluateApprovalNode(node: ApprovalNode): void {
    const nodeState = this.state.nodes[node.id]!;
    const tasks = this.state.tasks.filter(
      (task) => task.nodeId === node.id && task.round === this.state.round && task.status !== "CANCELLED" && task.status !== "NOT_REQUIRED",
    );
    const approved = tasks.filter((task) => task.status === "APPROVED").length;
    const pending = tasks.filter((task) => task.status === "PENDING").length;
    const need = this.need(node, tasks.length);
    if (approved >= need) {
      nodeState.status = "APPROVED";
      nodeState.completedAt = this.context.now;
      this.closeTasks(node.id, "NOT_REQUIRED");
      this.events.push({ type: "NODE_APPROVED", nodeId: node.id });
      const check = this.state.humanCheck;
      if (check?.nodeId === node.id) {
        // DR-02: the human approval was given; the request finishes.
        // v1.121.0: remembered, so undoing this approval puts the check back.
        this.state.humanCheckDone = { ...check, at: this.context.now };
        delete this.state.humanCheck;
        this.activate(this.graph.node(check.endNodeId));
        return;
      }
      this.advanceFrom(node.id);
    } else if (approved + pending < need) {
      // Not enough people left who could still approve.
      this.failNode(node.id);
    }
  }

  // DR-01 (owner, 2 Nov 2026): a rejected step ends the request, unless it
  // sits in a branch of a join set to WHEN_UNREACHABLE (any-one / any-N)
  // that the remaining branches can still meet: then only its branch ends.
  // A join that can no longer be met fails in turn (an ALL join always does
  // when a branch fails), which may end an outer branch the same way.
  failNode(nodeId: string): void {
    const target = this.isHumanCheck(nodeId) ? null : this.branchJoin(nodeId);
    if (!target || (target.join.completion.type !== "ALL" && target.join.onReject !== "WHEN_UNREACHABLE")) {
      this.rejectInstance(nodeId); // END (default): today's behaviour
      return;
    }
    const { join, edgeIds } = target;
    const nodeState = this.state.nodes[nodeId]!;
    nodeState.status = "REJECTED";
    nodeState.completedAt = this.context.now;
    this.closeTasks(nodeId, "CANCELLED");
    const failed = ((this.state.failedJoinEdges ??= {})[join.id] ??= []);
    for (const edgeId of edgeIds) if (!failed.includes(edgeId)) failed.push(edgeId);
    const incoming = this.graph.incoming.get(join.id) ?? [];
    const arrived = this.state.joins[join.id] ?? [];
    const stillPossible = incoming.filter((edge) => arrived.includes(edge.id) || !failed.includes(edge.id)).length;
    if (stillPossible >= required(join.completion, incoming.length)) {
      this.events.push({ type: "BRANCH_ENDED", nodeId, joinId: join.id });
      return;
    }
    this.failNode(join.id);
  }

  // The one join a step's branch leads into (null when it reaches End
  // first, or more than one join: then a rejection ends the request).
  private branchJoin(nodeId: string): { join: JoinNode; edgeIds: string[] } | null {
    const joins = new Map<string, string[]>();
    const seen = new Set<string>();
    const stack = [nodeId];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const edge of this.graph.outgoing.get(id) ?? []) {
        const to = this.graph.nodes.get(edge.to);
        if (!to || to.kind === "END") return null;
        if (to.kind === "JOIN") joins.set(to.id, [...(joins.get(to.id) ?? []), edge.id]);
        else stack.push(to.id);
      }
    }
    if (joins.size !== 1) return null;
    const [joinId, edgeIds] = [...joins.entries()][0]!;
    return { join: this.graph.node(joinId) as JoinNode, edgeIds };
  }

  rejectInstance(nodeId: string): void {
    const nodeState = this.state.nodes[nodeId]!;
    nodeState.status = "REJECTED";
    nodeState.completedAt = this.context.now;
    this.state.status = "REJECTED";
    this.closeTasks(null, "CANCELLED");
    this.endActiveSteps();
  }
}

// DR-02: the type's "may finish without an approver" stays with the request.
function freshState(definition: WorkflowDefinition, round: number, seq: number, previous?: InstanceState): InstanceState {
  const nodes: InstanceState["nodes"] = {};
  for (const node of definition.nodes) nodes[node.id] = { status: "WAITING" };
  return { status: "IN_PROGRESS", round, nodes, tasks: [], joins: {}, seq, ...(previous?.mayFinishWithoutApprover ? { mayFinishWithoutApprover: true } : {}) };
}

// ------------------------------------------------------------ public API --

export function startInstance(definition: WorkflowDefinition, context: EngineContext, directory: Directory): EngineResult {
  const validation = validateWorkflow(definition);
  if (!validation.valid) {
    throw new EngineError("INVALID_WORKFLOW", validation.errors.map((issue) => issue.message).join(" "));
  }
  const graph = new Graph(definition);
  const state = freshState(definition, 1, 0);
  if (context.mayFinishWithoutApprover) state.mayFinishWithoutApprover = true; // DR-02
  const run = new Run(graph, state, context, directory);
  run.activate(graph.start());
  return { state, events: run.events };
}

export interface DecisionInput {
  taskId: string;
  actorId: number;
  decision: Decision;
  comment?: string;
  // v1.127.0 (D-766): REQUEST_CHANGES only: when the requester should respond by
  // (ISO, a future moment the approver chose). respondByDefault: no date could be
  // given on that channel, so the default was used (the history says so).
  respondBy?: string;
  respondByDefault?: boolean;
}

// Server-side authorisation lives here (G-01, D-020): only the signed-in
// approver of a PENDING task — or their active delegate — can decide it.
export function decide(
  definition: WorkflowDefinition,
  previous: InstanceState,
  input: DecisionInput,
  context: EngineContext,
  directory: Directory,
): EngineResult {
  if (previous.status !== "IN_PROGRESS") {
    throw new EngineError("NOT_IN_PROGRESS", previous.status === "ON_HOLD" ? "This request is on hold." : "This request is no longer waiting for approval.");
  }
  const state = clone(previous);
  const task = state.tasks.find((candidate) => candidate.id === input.taskId);
  if (!task || task.status !== "PENDING") throw new EngineError("NOT_AUTHORISED", "This approval is not waiting for you.");
  const graph = new Graph(definition);
  const node = graph.node(task.nodeId);
  if (node.kind !== "APPROVAL") throw new EngineError("UNKNOWN_NODE", "Task is not on an approval step.");
  const work = node.mode === "WORK";
  const isApprover = task.approverId === input.actorId;
  const isDelegate = !isApprover && directory.canActFor(input.actorId, task.approverId);
  // Nobody approves their own request; a work task may be the requester's own.
  if ((!isApprover && !isDelegate) || (input.actorId === context.requesterId && !work)) {
    throw new EngineError("NOT_AUTHORISED", "You are not allowed to decide this approval.");
  }
  if (work && input.decision === "REJECT") throw new EngineError("INVALID_ACTION", "A work task is marked as done, or sent back for changes; it can't be rejected.");
  // v1.9.0 (audit AUD-05, D-147): one person, one vote per step. Someone who
  // already decided another task of this step in this round (e.g. as a
  // delegate and as a named approver) can't decide again.
  // v1.121.0: a decision Super Admin undid doesn't count (they decide again).
  if (state.tasks.some((other) => other.id !== task.id && other.nodeId === task.nodeId && other.round === task.round && other.decidedBy === input.actorId && !other.rolledBack)) {
    throw new EngineError("ALREADY_DECIDED", "You've already decided this step. Someone else has to decide the other part.");
  }
  const comment = input.comment?.trim();
  if ((input.decision === "REJECT" || input.decision === "REQUEST_CHANGES") && !comment) {
    throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  }
  const run = new Run(graph, state, context, directory);

  task.decidedAt = context.now;
  task.decidedBy = input.actorId;
  if (isDelegate) task.onBehalfOf = task.approverId;
  if (comment) task.comment = comment;
  run.events.push({
    type: "TASK_DECIDED",
    taskId: task.id,
    nodeId: node.id,
    decision: input.decision,
    actorId: input.actorId,
    ...(isDelegate ? { onBehalfOf: task.approverId } : {}),
  });

  if (input.decision === "APPROVE") {
    task.status = "APPROVED";
    run.evaluateApprovalNode(node);
  } else if (input.decision === "REJECT") {
    task.status = "REJECTED";
    // ALL: one rejection ends it. ANY_ONE / ANY_N: only when the rule can no
    // longer be met by the people still to decide. (DR-01: inside a branch
    // of a WHEN_UNREACHABLE join, "ends it" may end only that branch.)
    if (node.completion.type === "ALL") run.failNode(node.id);
    else run.evaluateApprovalNode(node);
    if (state.status === "REJECTED") {
      run.events.push({ type: "INSTANCE_REJECTED", nodeId: node.id, actorId: input.actorId, comment: comment! });
    }
  } else {
    task.status = "CHANGES_REQUESTED";
    state.status = "CHANGES_REQUIRED";
    const openNodeIds = Object.entries(state.nodes)
      .filter(([, nodeState]) => nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")
      .map(([id]) => id)
      .filter((id) => graph.node(id).kind === "APPROVAL");
    const respondBy = input.respondBy ? { respondBy: input.respondBy, ...(input.respondByDefault ? { respondByDefault: true } : {}) } : {};
    state.changesRequested = { nodeId: node.id, by: input.actorId, at: context.now, comment: comment!, openNodeIds, ...keptHumanCheck(state), ...respondBy };
    run.closeTasks(null, "CANCELLED");
    run.endActiveSteps();
    run.events.push({ type: "CHANGES_REQUESTED", nodeId: node.id, actorId: input.actorId, comment: comment!, ...respondBy });
  }
  return { state, events: run.events };
}

// On Hold (F-27): paused, stays open, counts as pending (never "complete").
export function putOnHold(
  previous: InstanceState,
  input: { taskId: string; actorId: number; reason?: string },
  context: EngineContext,
  directory: Directory,
): EngineResult {
  if (previous.status !== "IN_PROGRESS") throw new EngineError("NOT_IN_PROGRESS", "Only a request waiting for approval can be put on hold.");
  const task = previous.tasks.find((candidate) => candidate.id === input.taskId);
  // D-388 (QA logic #1): nobody pauses (or asks a question on) their own request, even as a delegate.
  if (!task || task.status !== "PENDING" || input.actorId === context.requesterId || (task.approverId !== input.actorId && !directory.canActFor(input.actorId, task.approverId))) {
    throw new EngineError("NOT_AUTHORISED", "You are not allowed to put this request on hold.");
  }
  const state = clone(previous);
  state.status = "ON_HOLD";
  state.hold = { nodeId: task.nodeId, by: input.actorId, at: context.now, ...(input.reason ? { reason: input.reason } : {}) };
  return { state, events: [{ type: "PUT_ON_HOLD", nodeId: task.nodeId, actorId: input.actorId, ...(input.reason ? { reason: input.reason } : {}) }] };
}

// D-388: requesterId: nobody resumes their own request (not as a delegate, not as IT).
export function resume(previous: InstanceState, input: { actorId: number; isAdmin?: boolean; requesterId: number }, directory: Directory): EngineResult {
  if (previous.status !== "ON_HOLD" || !previous.hold) throw new EngineError("NOT_ON_HOLD", "This request is not on hold.");
  const hold = previous.hold;
  if (input.actorId === input.requesterId) throw new EngineError("NOT_AUTHORISED", "You can't resume your own request. The approver or another IT person can.");
  const canResume =
    input.isAdmin === true ||
    previous.tasks.some(
      (task) => task.nodeId === hold.nodeId && task.status === "PENDING" && (task.approverId === input.actorId || directory.canActFor(input.actorId, task.approverId)),
    );
  if (!canResume) throw new EngineError("NOT_AUTHORISED", "You are not allowed to resume this request.");
  const state = clone(previous);
  state.status = "IN_PROGRESS";
  delete state.hold;
  const pendingApproverIds = [...new Set(state.tasks.filter((task) => task.status === "PENDING").map((task) => task.approverId))];
  return { state, events: [{ type: "RESUMED", actorId: input.actorId, heldSince: hold.at, pendingApproverIds }] };
}

export type RestartPolicy = "BEGINNING" | "REQUESTING_STEP";

// Resubmission after "changes required" (F-26): same request, next round.
// The caller stores the new form version; history stays in the old rounds.
export function resubmit(
  definition: WorkflowDefinition,
  previous: InstanceState,
  policy: RestartPolicy,
  context: EngineContext,
  directory: Directory,
  // DR-09: the values before this resubmit, when the requester changed them.
  options: { previousFormData?: EngineContext["formData"] } = {},
): EngineResult {
  if (previous.status !== "CHANGES_REQUIRED" || !previous.changesRequested) {
    throw new EngineError("NOT_CHANGES_REQUIRED", "This request is not waiting for changes.");
  }
  const graph = new Graph(definition);
  // DR-09 (owner, 2 Nov 2026; supersedes D-147's restart from the beginning):
  // new values that change the route restart it from the earliest step whose
  // routing outcome differs; the steps before it keep their approvals.
  const reroute = options.previousFormData ? planReroute(definition, options.previousFormData, context.formData) : null;
  if (reroute?.changed && policy === "REQUESTING_STEP") return resubmitFromAffected(definition, graph, previous, reroute, context, directory);

  const state = freshState(definition, previous.round + 1, previous.seq, previous);
  state.tasks = previous.tasks.map((task) => ({ ...task }));
  const run = new Run(graph, state, context, directory);
  const restartNodeId = policy === "REQUESTING_STEP" ? previous.changesRequested.nodeId : graph.start().id;

  if (policy === "REQUESTING_STEP") {
    // Earlier steps keep their outcome from the previous round (DR-01: and a
    // branch already rejected under a WHEN_UNREACHABLE join stays ended).
    for (const [id, nodeState] of Object.entries(previous.nodes)) {
      if (id !== restartNodeId && (nodeState.status === "APPROVED" || nodeState.status === "SKIPPED" || nodeState.status === "REJECTED")) {
        state.nodes[id] = { ...nodeState };
      }
    }
    if (previous.failedJoinEdges) state.failedJoinEdges = JSON.parse(JSON.stringify(previous.failedJoinEdges)) as Record<string, string[]>;
    keepJoinArrivals(definition, previous, state);
  }
  run.events.push({ type: "RESUBMITTED", round: state.round, restartNodeId, changesAskedBy: previous.changesRequested.by, policy });
  // DR-09: the type restarts from the beginning anyway; say what changed.
  if (reroute?.changed) {
    run.events.push({ type: "ROUTE_CHANGED", added: reroute.added, removed: reroute.removed, approverChanged: reroute.approverChanged, restartNodeIds: [restartNodeId], fromBeginning: true });
  }
  if (policy === "REQUESTING_STEP") {
    const restartIds = [...new Set([restartNodeId, ...previous.changesRequested.openNodeIds])];
    for (const id of restartIds) {
      if (state.status !== "IN_PROGRESS") break;
      restartPoint(run, graph, id, previous.changesRequested.humanCheck);
    }
  } else {
    run.activate(graph.node(restartNodeId));
  }
  return { state, events: run.events };
}

// Keep join arrivals from branches that stay finished, so a join isn't left
// waiting for a branch that already completed.
function keepJoinArrivals(definition: WorkflowDefinition, previous: InstanceState, state: InstanceState): void {
  const edgesById = new Map(definition.edges.map((edge) => [edge.id, edge]));
  for (const [joinId, arrived] of Object.entries(previous.joins)) {
    const kept = arrived.filter((edgeId) => {
      const from = edgesById.get(edgeId)?.from;
      const status = from ? state.nodes[from]?.status : undefined;
      return status === "APPROVED" || status === "SKIPPED";
    });
    if (kept.length) {
      state.joins[joinId] = kept;
      if (state.nodes[joinId]?.status !== "APPROVED") state.nodes[joinId] = { status: "ACTIVE", activatedAt: previous.nodes[joinId]?.activatedAt };
    }
  }
}

// DR-09: restart points are the step that asked for changes, every step open
// then, and every affected step that already produced an outcome (approved,
// skipped, or a choice taken). Everything downstream of a restart point runs
// again; everything else keeps its outcome. Only the earliest points (not
// downstream of another) are started, in route order.
function resubmitFromAffected(
  definition: WorkflowDefinition,
  graph: Graph,
  previous: InstanceState,
  reroute: ReturnType<typeof planReroute>,
  context: EngineContext,
  directory: Directory,
): EngineResult {
  const asked = previous.changesRequested!;
  const decided = (id: string) => previous.nodes[id]?.status === "APPROVED" || previous.nodes[id]?.status === "SKIPPED";
  const points = [...new Set([asked.nodeId, ...asked.openNodeIds, ...reroute.affectedNodeIds.filter(decided)])].filter((id) => graph.nodes.has(id));
  const downstream = (id: string): Set<string> => {
    const seen = new Set<string>();
    const stack = (graph.outgoing.get(id) ?? []).map((edge) => edge.to);
    while (stack.length) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      for (const edge of graph.outgoing.get(next) ?? []) stack.push(edge.to);
    }
    return seen;
  };
  const below = new Map(points.map((id) => [id, downstream(id)]));
  const reset = new Set(points);
  for (const set of below.values()) set.forEach((id) => reset.add(id));
  const depth = routeDepth(graph);
  const earliest = points.filter((id) => !points.some((other) => other !== id && below.get(other)!.has(id))).sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0));

  const state = freshState(definition, previous.round + 1, previous.seq, previous);
  state.tasks = previous.tasks.map((task) => ({ ...task }));
  for (const [id, nodeState] of Object.entries(previous.nodes)) {
    if (!reset.has(id) && (nodeState.status === "APPROVED" || nodeState.status === "SKIPPED" || nodeState.status === "REJECTED")) state.nodes[id] = { ...nodeState };
  }
  const edgesById = new Map(definition.edges.map((edge) => [edge.id, edge]));
  for (const [joinId, edgeIds] of Object.entries(previous.failedJoinEdges ?? {})) {
    const kept = edgeIds.filter((edgeId) => {
      const from = edgesById.get(edgeId)?.from;
      return from !== undefined && !reset.has(from);
    });
    if (kept.length) (state.failedJoinEdges ??= {})[joinId] = kept;
  }
  keepJoinArrivals(definition, previous, state);

  const run = new Run(graph, state, context, directory);
  run.events.push({ type: "RESUBMITTED", round: state.round, restartNodeId: earliest[0] ?? asked.nodeId, changesAskedBy: asked.by, policy: "REQUESTING_STEP" });
  run.events.push({ type: "ROUTE_CHANGED", added: reroute.added, removed: reroute.removed, approverChanged: reroute.approverChanged, restartNodeIds: earliest, fromBeginning: false });
  for (const id of earliest) {
    if (state.status !== "IN_PROGRESS") break;
    restartPoint(run, graph, id, asked.humanCheck);
  }
  return { state, events: run.events };
}

// D-390 (QA logic #2): the DR-02 human check survives "changes required",
// a recall and an approver's change of details.
function keptHumanCheck(state: InstanceState): { humanCheck?: { nodeId: string; endNodeId: string } } {
  return state.humanCheck ? { humanCheck: { nodeId: state.humanCheck.nodeId, endNodeId: state.humanCheck.endNodeId } } : {};
}

// Start a restart point again. The step that stood in for the DR-02 human
// check goes back to the HOD (or IT), never to its own approvers: the route
// did not take that step, it only lent its place to the check.
function restartPoint(run: Run, graph: Graph, nodeId: string, humanCheck: { nodeId: string; endNodeId: string } | undefined): void {
  if (humanCheck?.nodeId === nodeId && graph.nodes.has(humanCheck.endNodeId)) run.routeToHuman(humanCheck.endNodeId, nodeId);
  else run.activate(graph.node(nodeId));
}

// Longest distance from Start, to start restart points in route order.
function routeDepth(graph: Graph): Map<string, number> {
  const depth = new Map<string, number>();
  const visit = (id: string, at: number) => {
    if ((depth.get(id) ?? -1) >= at) return;
    depth.set(id, at);
    for (const edge of graph.outgoing.get(id) ?? []) visit(edge.to, at + 1);
  };
  visit(graph.start().id, 0);
  return depth;
}

// Open tasks for one person (their "Waiting for me" list).
// Withdraw (F-17, D-066): the request is closed while still open. Every
// pending approval is closed. Who may withdraw is the caller's rule
// (only the requester).
export function withdraw(previous: InstanceState, input: { actorId: number; reason?: string }): EngineResult {
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD" && previous.status !== "CHANGES_REQUIRED") {
    throw new EngineError("NOT_OPEN", "Only an open request can be withdrawn.");
  }
  const state = clone(previous);
  const closed: string[] = [];
  const approverIds = new Set<number>();
  for (const task of state.tasks) {
    if (task.status === "PENDING") {
      task.status = "CANCELLED";
      closed.push(task.id);
      approverIds.add(task.approverId);
    }
  }
  for (const nodeState of Object.values(state.nodes)) {
    if (nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED") nodeState.status = "CANCELLED";
  }
  state.status = "CANCELLED";
  delete state.hold;
  const reason = input.reason?.trim();
  return { state, events: [{ type: "WITHDRAWN", actorId: input.actorId, ...(reason ? { reason } : {}), closedTaskIds: closed, approverIds: [...approverIds] }] };
}

// Super Admin delete (D-086, audit R-04): an open request is closed the same
// way as a withdrawal, so its saved state and its task rows agree and the
// people waiting on it are told. A finished request keeps its outcome.
export function cancelForDeletion(previous: InstanceState, input: { actorId: number; reason: string }): EngineResult {
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  const open = previous.status === "IN_PROGRESS" || previous.status === "ON_HOLD" || previous.status === "CHANGES_REQUIRED";
  if (!open) {
    return { state: previous, events: [{ type: "DELETED", actorId: input.actorId, reason, closedTaskIds: [], approverIds: [], wasOpen: false }] };
  }
  const withdrawn = withdraw(previous, { actorId: input.actorId, reason });
  const event = withdrawn.events[0] as Extract<EngineEvent, { type: "WITHDRAWN" }>;
  return { state: withdrawn.state, events: [{ type: "DELETED", actorId: input.actorId, reason, closedTaskIds: event.closedTaskIds, approverIds: event.approverIds, wasOpen: true }] };
}

// Reopen (F-29, D-066): an approved request starts again from the first
// level in a new round, on the same number and workflow version. Earlier
// approvals stay in the history but don't count.
export function reopen(
  definition: WorkflowDefinition,
  previous: InstanceState,
  input: { actorId: number; reason: string },
  context: EngineContext,
  directory: Directory,
): EngineResult {
  if (previous.status !== "APPROVED") throw new EngineError("NOT_APPROVED", "Only an approved request can be reopened.");
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  const graph = new Graph(definition);
  const state = freshState(definition, previous.round + 1, previous.seq, previous);
  state.tasks = previous.tasks.map((task) => ({ ...task }));
  const run = new Run(graph, state, context, directory);
  run.events.push({ type: "REOPENED", actorId: input.actorId, reason, round: state.round });
  run.activate(graph.start());
  return { state, events: run.events };
}

// Handover (F-16, D-064): a pending task moves to another person, e.g.
// when its approver leaves. Only pending tasks move; decisions stay with
// whoever made them. The new person must be active, can't be the requester,
// and can't already have a task on the same step in this round.
export function reassignTask(
  previous: InstanceState,
  input: { taskId: string; toUserId: number; actorId: number; reason?: string; byApprover?: boolean },
  context: EngineContext,
  directory: Directory,
): EngineResult {
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD") {
    throw new EngineError("NOT_IN_PROGRESS", "Only an open request's approvals can be handed over.");
  }
  const state = clone(previous);
  const task = state.tasks.find((candidate) => candidate.id === input.taskId);
  if (!task || task.status !== "PENDING") throw new EngineError("INVALID_REASSIGN", "This approval is no longer pending.");
  if (input.toUserId === task.approverId) throw new EngineError("INVALID_REASSIGN", "That person already has this approval.");
  if (!directory.isActive(input.toUserId)) throw new EngineError("INVALID_REASSIGN", "The new approver must be an active person.");
  if (input.toUserId === context.requesterId) throw new EngineError("INVALID_REASSIGN", "The requester can't approve their own request.");
  // D-388 (QA logic #1, #5; owner): nobody moves an approval of their own request,
  // not as a delegate ("pass it on") and not as IT (hand over, bulk reassign).
  if (input.actorId === context.requesterId) throw new EngineError("INVALID_REASSIGN", "You can't move an approval of your own request. Ask another IT person.");
  const clash = state.tasks.some((other) => other.nodeId === task.nodeId && other.round === task.round && other.approverId === input.toUserId && other.status !== "CANCELLED");
  if (clash) throw new EngineError("INVALID_REASSIGN", "That person is already an approver on this step.");
  // D-390 (QA logic #6): one person, one vote per step (D-147). Someone who
  // already decided this step (e.g. as a delegate) could never decide it again.
  const voted = state.tasks.some((other) => other.id !== task.id && other.nodeId === task.nodeId && other.round === task.round && other.decidedBy === input.toUserId && !other.rolledBack);
  if (voted) throw new EngineError("INVALID_REASSIGN", "That person has already decided this step, so they can't take another part of it.");
  const fromId = task.approverId;
  task.previousApprovers = [...(task.previousApprovers ?? []), fromId];
  task.approverId = input.toUserId;
  state.seq += 1;
  return {
    state,
    events: [
      {
        type: "TASK_REASSIGNED",
        taskId: task.id,
        nodeId: task.nodeId,
        fromId,
        toId: input.toUserId,
        actorId: input.actorId,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.byApprover ? { byApprover: true } : {}),
      },
    ],
  };
}

export function pendingTasksFor(state: InstanceState, userId: number, directory: Directory): ApprovalTask[] {
  if (state.status !== "IN_PROGRESS" && state.status !== "ON_HOLD") return [];
  return state.tasks.filter((task) => task.status === "PENDING" && (task.approverId === userId || directory.canActFor(userId, task.approverId)));
}

// Blocked step recovery (D-098, audit X-03). Only a step the engine marked
// BLOCKED can be moved on, and only by IT (the caller checks the role):
//   ASSIGN    approval/work step: these people decide it now
//   SKIP      approval/work step: treated as not needed
//   RETRY     resolve the approvers / the choice again (after fixing the masters)
//   TAKE_PATH choice step: follow this path
export function resolveBlocked(
  definition: WorkflowDefinition,
  previous: InstanceState,
  input: { nodeId: string; actorId: number; reason: string } & BlockAction,
  context: EngineContext,
  directory: Directory,
): EngineResult {
  if (previous.status !== "IN_PROGRESS") throw new EngineError("NOT_IN_PROGRESS", "Only a request waiting for approval can be moved on.");
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  if (previous.nodes[input.nodeId]?.status !== "BLOCKED") throw new EngineError("NOT_BLOCKED", "This step isn't blocked any more. Reload the page.");
  // D-245 (audit DB-004): nobody moves a step of their own request past its
  // approvers. Skipping it or choosing its path is for another IT person.
  // D-388 (owner): choosing who approves it (ASSIGN) too; only RETRY (look
  // for the approvers again by the rules) stays open to the requester.
  if ((input.action === "SKIP" || input.action === "TAKE_PATH" || input.action === "ASSIGN") && input.actorId === context.requesterId) {
    throw new EngineError("INVALID_ACTION", "You can't move a step of your own request on. Ask another IT person.");
  }
  const graph = new Graph(definition);
  const node = graph.node(input.nodeId);
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  run.events.push({
    type: "BLOCK_RESOLVED",
    nodeId: node.id,
    actorId: input.actorId,
    action: input.action,
    reason,
    ...(input.action === "ASSIGN" ? { userIds: input.userIds } : {}),
  });
  if (node.kind === "APPROVAL") {
    // DR-02: the human approval a request needs can be given to someone, or
    // looked for again (the HOD), but never skipped.
    const humanCheck = state.humanCheck?.nodeId === node.id ? state.humanCheck : null;
    if (input.action === "ASSIGN") {
      const work = node.mode === "WORK";
      const people = [...new Set(input.userIds)];
      if (people.length === 0) throw new EngineError("INVALID_ACTION", "Choose at least one person.");
      if (people.some((id) => !directory.isActive(id))) throw new EngineError("INVALID_ACTION", "Everyone chosen must be an active person.");
      if (!work && people.includes(context.requesterId)) throw new EngineError("INVALID_ACTION", "The requester can't approve their own request.");
      const need = run.need(node, people.length);
      if (people.length < need) throw new EngineError("INVALID_ACTION", `This step needs at least ${need} people.`);
      run.openTasks(node, people);
    } else if (input.action === "SKIP") {
      if (humanCheck) throw new EngineError("INVALID_ACTION", "This request needs at least one person's approval, so this step can't be skipped. Choose who approves it.");
      run.skip(node.id, "SKIPPED_BY_IT");
    } else if (input.action === "RETRY") {
      if (humanCheck) {
        delete state.humanCheck;
        run.routeToHuman(humanCheck.endNodeId);
      } else run.activate(node);
    } else {
      throw new EngineError("INVALID_ACTION", "A path can only be chosen on a choice step.");
    }
  } else if (node.kind === "CONDITION") {
    const nodeState = state.nodes[node.id]!;
    if (input.action === "TAKE_PATH") {
      const edge = (graph.outgoing.get(node.id) ?? []).find((candidate) => candidate.id === input.edgeId);
      if (!edge) throw new EngineError("INVALID_ACTION", "That path doesn't leave this step.");
      nodeState.status = "APPROVED";
      nodeState.reason = undefined;
      nodeState.completedAt = context.now;
      run.events.push({ type: "BRANCH_TAKEN", nodeId: node.id, edgeId: edge.id, isDefault: Boolean(edge.isDefault) });
      run.arrive(edge);
    } else if (input.action === "RETRY") {
      nodeState.reason = undefined;
      run.activate(node);
    } else {
      throw new EngineError("INVALID_ACTION", "On a choice step, pick a path or try again.");
    }
  } else {
    throw new EngineError("INVALID_ACTION", "This step can't be moved on by hand.");
  }
  return { state, events: run.events };
}

// Recall (EN-04, BD-1): the requester takes their own request back to change
// it, while it is still waiting (or on hold). Like "ask for changes", but by
// the requester: pending approvals close, every decision already made stays
// in the history, and resubmitting restarts every step that was open (the
// type's restart rule applies). Who may recall is the caller's rule.
export function recall(definition: WorkflowDefinition, previous: InstanceState, input: { actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult {
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD") {
    throw new EngineError("NOT_RECALLABLE", "Only a request that is still waiting for approval can be recalled.");
  }
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please say why you're recalling it.");
  const graph = new Graph(definition);
  const openNodeIds = Object.entries(previous.nodes)
    .filter(([, nodeState]) => nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")
    .map(([id]) => id)
    .filter((id) => graph.node(id).kind === "APPROVAL");
  if (openNodeIds.length === 0) throw new EngineError("NOT_RECALLABLE", "There is no open step to recall it from.");
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  const pending = state.tasks.filter((task) => task.status === "PENDING");
  state.status = "CHANGES_REQUIRED";
  delete state.hold;
  state.changesRequested = { nodeId: openNodeIds[0]!, by: input.actorId, at: context.now, comment: reason, openNodeIds, ...keptHumanCheck(state) };
  run.closeTasks(null, "CANCELLED");
  run.endActiveSteps();
  run.events.push({ type: "RECALLED", actorId: input.actorId, reason, closedTaskIds: pending.map((task) => task.id), approverIds: [...new Set(pending.map((task) => task.approverId))] });
  return { state, events: run.events };
}

// v1.59.0 (D-357, owner: "approver can change the approval details", from
// Waiting for me): the approver whose step is open now (or their delegate)
// changes the form values and/or the levels still to come. The caller passes
// the definition to use from now on (the new one when levels changed; nodes
// that already ran keep their ids) and, in the context, the new values.
// - Levels only: nothing restarts; the levels to come follow the new route.
// - New values: like a recall straight followed by a resubmit from this step
//   (F-26 / DR-09): earlier approvals stand unless the values change the
//   route, in which case it restarts from the earliest affected step; the open
//   step(s) start again, so everyone on them sees the new values. A new round
//   records the values before and after.
export function changeByApprover(
  definition: WorkflowDefinition,
  previous: InstanceState,
  input: { taskId: string; actorId: number; reason: string; fieldKeys: readonly string[]; fieldLabels?: readonly string[]; levelsChanged: boolean },
  context: EngineContext,
  directory: Directory,
  options: { previousFormData?: EngineContext["formData"] } = {},
): EngineResult {
  if (previous.status !== "IN_PROGRESS") {
    throw new EngineError("NOT_IN_PROGRESS", previous.status === "ON_HOLD" ? "This request is on hold. Resume it before changing the details." : "This request is no longer waiting for approval.");
  }
  const task = previous.tasks.find((candidate) => candidate.id === input.taskId);
  if (!task || task.status !== "PENDING") throw new EngineError("NOT_AUTHORISED", "This approval is no longer waiting for you.");
  const isDelegate = task.approverId !== input.actorId && directory.canActFor(input.actorId, task.approverId);
  if ((task.approverId !== input.actorId && !isDelegate) || input.actorId === context.requesterId) {
    throw new EngineError("NOT_AUTHORISED", "Only the approver this request is waiting for can change its details.");
  }
  const graph = new Graph(definition);
  if (!graph.nodes.has(task.nodeId)) throw new EngineError("INVALID_ACTION", "Your own level can't be changed or removed.");
  const node = graph.node(task.nodeId);
  if (node.kind !== "APPROVAL" || node.mode === "WORK") throw new EngineError("INVALID_ACTION", "Only an approval step can change the details.");
  const reason = input.reason.trim();
  if (reason.length < 3) throw new EngineError("COMMENT_REQUIRED", "Say why you're changing the details.");
  if (input.fieldKeys.length === 0 && !input.levelsChanged) throw new EngineError("INVALID_ACTION", "Nothing was changed.");
  const state = clone(previous);
  alignNodes(definition, state);
  const changed = (round: number): EngineEvent => ({
    type: "DETAILS_CHANGED",
    nodeId: task.nodeId,
    actorId: input.actorId,
    reason,
    fieldKeys: [...input.fieldKeys],
    fieldLabels: [...(input.fieldLabels ?? input.fieldKeys)],
    levelsChanged: input.levelsChanged,
    round,
    // Everyone who already approved on it (told what changed), not the editor.
    earlierApproverIds: [...new Set(previous.tasks.filter((other) => other.status === "APPROVED").map((other) => other.decidedBy ?? other.approverId))].filter((id) => id !== input.actorId && id !== task.approverId),
    ...(isDelegate ? { onBehalfOf: task.approverId } : {}),
  });
  if (input.fieldKeys.length === 0) return { state, events: [changed(state.round)] };

  const run = new Run(graph, state, context, directory);
  const openNodeIds = Object.entries(state.nodes)
    .filter(([, nodeState]) => nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")
    .map(([id]) => id)
    .filter((id) => graph.node(id).kind === "APPROVAL");
  state.status = "CHANGES_REQUIRED";
  delete state.hold;
  state.changesRequested = { nodeId: task.nodeId, by: input.actorId, at: context.now, comment: reason, openNodeIds: openNodeIds.includes(task.nodeId) ? openNodeIds : [task.nodeId, ...openNodeIds], ...keptHumanCheck(state) };
  run.closeTasks(null, "CANCELLED");
  run.endActiveSteps();
  const again = resubmit(definition, state, "REQUESTING_STEP", context, directory, options.previousFormData ? { previousFormData: options.previousFormData } : {});
  return { state: again.state, events: [changed(again.state.round), ...run.events, ...again.events.filter((event) => event.type !== "RESUBMITTED")] };
}

// The node states follow a definition whose later levels changed: new levels
// wait; a removed level must not have started (only levels to come change).
function alignNodes(definition: WorkflowDefinition, state: InstanceState): void {
  const ids = new Set(definition.nodes.map((node) => node.id));
  for (const [id, nodeState] of Object.entries(state.nodes)) {
    if (ids.has(id)) continue;
    if (nodeState.status !== "WAITING") throw new EngineError("INVALID_ACTION", "Only the levels still to come can change.");
    delete state.nodes[id];
  }
  for (const id of ids) state.nodes[id] ??= { status: "WAITING" };
}

// Ask for information (EN-05, BD-2): the approver (or their delegate) asks
// the requester a question. The request waits on hold (the response time
// stops, nobody else decides meanwhile) until the requester answers.
export function askForInformation(previous: InstanceState, input: { taskId: string; actorId: number; question: string }, context: EngineContext, directory: Directory): EngineResult {
  const question = input.question.trim();
  if (!question) throw new EngineError("COMMENT_REQUIRED", "Please write the question.");
  const held = putOnHold(previous, { taskId: input.taskId, actorId: input.actorId, reason: question }, context, directory);
  const nodeId = held.state.hold!.nodeId;
  held.state.hold = { ...held.state.hold!, kind: "INFO" };
  return { state: held.state, events: [{ type: "INFO_REQUESTED", nodeId, actorId: input.actorId, question }] };
}

// The requester's answer resumes it. Only for a question (an ordinary hold
// is resumed by the approver).
export function answerInformation(previous: InstanceState, input: { actorId: number; answer: string }, context: EngineContext): EngineResult {
  if (previous.status !== "ON_HOLD" || previous.hold?.kind !== "INFO") throw new EngineError("NOT_ON_HOLD", "Nobody is waiting for an answer on this request.");
  if (input.actorId !== context.requesterId) throw new EngineError("NOT_AUTHORISED", "Only the person who raised the request can answer.");
  const answer = input.answer.trim();
  if (!answer) throw new EngineError("COMMENT_REQUIRED", "Please write your answer.");
  const hold = previous.hold;
  const state = clone(previous);
  state.status = "IN_PROGRESS";
  delete state.hold;
  const pendingApproverIds = [...new Set(state.tasks.filter((task) => task.status === "PENDING").map((task) => task.approverId))];
  return { state, events: [{ type: "INFO_ANSWERED", actorId: input.actorId, answer, askedBy: hold.by, heldSince: hold.at, pendingApproverIds }] };
}

// ------------------------------------------------- Super Admin overrides --
// v1.94.0 (D-457, owner 27 Nov 2026: "Super Admin can edit any field,
// change/skip/add approvers at any level, reopen, or force a status; each
// change needs a reason ... Approvals already given stay on record"). Pure,
// like every engine call: the caller locks the request, checks the role and
// appends these events after its SUPER_ADMIN_OVERRIDE event. Nobody overrides
// a request of their own (D-388), and nobody approves their own request.
const OPEN_STATES: readonly InstanceStatus[] = ["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED"];
const FINAL_STATES: readonly InstanceStatus[] = ["APPROVED", "REJECTED", "CANCELLED"];

function notOwnRequest(actorId: number, context: EngineContext): void {
  if (actorId === context.requesterId) throw new EngineError("INVALID_ACTION", "You can't override a request you raised yourself. Ask another Super Admin.");
}

// Skip a step that is waiting (or blocked): its open approvals close as not
// needed and the request moves on, as if the step were not on the route.
export function overrideSkipStep(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; actorId: number }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  if (previous.status !== "IN_PROGRESS") throw new EngineError("NOT_IN_PROGRESS", "Only a request waiting for approval can have a step skipped.");
  const graph = new Graph(definition);
  const node = graph.nodes.get(input.nodeId);
  const nodeState = previous.nodes[input.nodeId];
  if (!node || node.kind !== "APPROVAL" || !nodeState || (nodeState.status !== "ACTIVE" && nodeState.status !== "BLOCKED")) {
    throw new EngineError("INVALID_ACTION", "Only a step that is waiting now can be skipped. Reload the page.");
  }
  if (previous.humanCheck?.nodeId === node.id) throw new EngineError("INVALID_ACTION", "This step is the request's one human approval, so it can't be skipped. Change its approver, or force the status.");
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  run.closeTasks(node.id, "NOT_REQUIRED");
  run.skip(node.id, "SKIPPED_BY_IT");
  return { state, events: run.events };
}

// One more person on a step that is waiting now (an any-one / any-N step
// gains a choice; an all-of step waits for them too).
export function overrideAddApprover(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; userId: number; actorId: number }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD") throw new EngineError("NOT_IN_PROGRESS", "Only an open request's steps take more approvers.");
  const graph = new Graph(definition);
  const node = graph.nodes.get(input.nodeId);
  const status = previous.nodes[input.nodeId]?.status;
  // v1.124.0 (D-735): a blocked step (nobody could approve) is offered too; the
  // person added unblocks it, as IT's "assign" does (D-098).
  if (!node || node.kind !== "APPROVAL" || (status !== "ACTIVE" && status !== "BLOCKED")) throw new EngineError("INVALID_ACTION", "Only a step that is waiting now takes another approver. Reload the page.");
  if (!directory.isActive(input.userId)) throw new EngineError("INVALID_ACTION", "Choose an active person.");
  if (node.mode !== "WORK" && input.userId === context.requesterId) throw new EngineError("INVALID_ACTION", "The requester can't approve their own request.");
  const round = previous.round;
  if (previous.tasks.some((task) => task.nodeId === node.id && task.round === round && (task.approverId === input.userId || task.decidedBy === input.userId) && task.status !== "CANCELLED" && task.status !== "NOT_REQUIRED")) {
    throw new EngineError("INVALID_ACTION", "That person is already on this step.");
  }
  const state = clone(previous);
  if (status === "BLOCKED") {
    const run = new Run(graph, state, context, directory);
    run.openTasks(node, [input.userId]);
    return { state, events: run.events };
  }
  state.seq += 1;
  const task: ApprovalTask = { id: `t${state.seq}`, nodeId: node.id, round, approverId: input.userId, status: "PENDING", createdAt: context.now };
  state.tasks.push(task);
  return { state, events: [{ type: "TASK_CREATED", taskId: task.id, nodeId: node.id, approverId: input.userId }] };
}

// ------------------------------------------------- Super Admin: add a step --
// v1.124.0 (D-736..D-739, owner 24 Dec 2026: "in add an approver step i am not
// able to create or add any steps"). A new approval step on THIS request's own
// route, placed before or after a step not decided yet. The caller keeps the
// returned definition as the request's own copy (the approval type's version is
// never changed) and appends the events after its SUPER_ADMIN_OVERRIDE event.
//   after X   X → new → (what X led to)
//   before X  (what led to X) → new → X. When X is the step waiting now, its
//             open approvals are withdrawn and decisions already given on it in
//             this round no longer count (kept on record, marked withdrawn);
//             the new step waits now, and X asks its approvers again after it.
export type AddStepPosition = "BEFORE" | "AFTER";
export interface AddStepAnchor {
  nodeId: string;
  label: string;
  status: NodeStatus;
  work: boolean;
  before: boolean; // a step may go before it now
  after: boolean; // a step may go after it now
}

const UNDECIDED: readonly NodeStatus[] = ["WAITING", "ACTIVE", "BLOCKED"];

// The steps a new step can be placed next to: approval and work steps not
// decided yet (not reached, waiting now, blocked), in route order. Never the
// DR-02 human check (approving it finishes the request), never a background
// work step (it moves on at once).
export function addStepAnchors(definition: WorkflowDefinition, state: InstanceState): AddStepAnchor[] {
  if (state.status !== "IN_PROGRESS" && state.status !== "ON_HOLD") return [];
  const graph = new Graph(definition);
  const depth = routeDepth(graph);
  const order = new Map(definition.nodes.map((node, index) => [node.id, index]));
  return definition.nodes
    .filter((node): node is ApprovalNode => node.kind === "APPROVAL" && !(node.mode === "WORK" && node.background) && UNDECIDED.includes(state.nodes[node.id]?.status ?? "WAITING") && state.humanCheck?.nodeId !== node.id && depth.has(node.id))
    .sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((node) => {
      const status = state.nodes[node.id]?.status ?? "WAITING";
      // On hold: nothing new may start waiting, so not before a step that waits now.
      const before = !(state.status === "ON_HOLD" && status !== "WAITING");
      return { nodeId: node.id, label: node.label, status, work: node.mode === "WORK", before, after: true };
    });
}

export interface AddStepInput {
  newNodeId: string;
  edgeId: string; // the one new connection
  label: string;
  approverIds: readonly number[];
  completion: "ALL" | "ANY_ONE";
  position: AddStepPosition;
  anchorNodeId: string;
  actorId: number;
  reason: string;
}

export function overrideAddStep(definition: WorkflowDefinition, previous: InstanceState, input: AddStepInput, context: EngineContext, directory: Directory): EngineResult & { definition: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  if (previous.status === "CHANGES_REQUIRED") throw new EngineError("NOT_IN_PROGRESS", "It is with the requester for changes. Add the step after they send it again, or roll it back to a step first.");
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD") throw new EngineError("NOT_IN_PROGRESS", "Only an open request takes a new step. Reopen it first.");
  const label = input.label.trim().replace(/\s+/g, " ");
  if (label.length < 2 || label.length > 80) throw new EngineError("INVALID_ACTION", "Name the step (2 to 80 characters).");
  if (definition.nodes.some((node) => node.id === input.newNodeId) || definition.edges.some((edge) => edge.id === input.edgeId)) throw new EngineError("INVALID_ACTION", "Please try again.");
  const people = [...new Set(input.approverIds)];
  if (people.length === 0) throw new EngineError("INVALID_ACTION", "Choose at least one approver.");
  if (people.length > 10) throw new EngineError("INVALID_ACTION", "Choose at most 10 approvers for one step.");
  if (people.includes(context.requesterId)) throw new EngineError("INVALID_ACTION", "The requester can't approve their own request.");
  if (people.some((id) => !directory.isActive(id))) throw new EngineError("INVALID_ACTION", "Choose active people.");
  const anchor = addStepAnchors(definition, previous).find((candidate) => candidate.nodeId === input.anchorNodeId);
  if (!anchor) throw new EngineError("INVALID_ACTION", "A new step goes next to a step not decided yet. To go before a decided step, roll it back first. Reload the page.");
  if (input.position === "BEFORE" && !anchor.before) throw new EngineError("INVALID_ACTION", "It is on hold, so a step can't go before the step waiting now. Resume it first, or place the step after.");

  // The request's own route: the new step and one new connection; the anchor's
  // connections keep their ids (joins and choices still recognise them).
  const step: ApprovalNode = { id: input.newNodeId, kind: "APPROVAL", label, approvers: people.map((userId) => ({ type: "USER", userId })), completion: { type: input.completion }, onNoApprover: "BLOCK", mode: "APPROVE" };
  const index = definition.nodes.findIndex((node) => node.id === anchor.nodeId);
  const nodes = [...definition.nodes];
  nodes.splice(input.position === "BEFORE" ? index : index + 1, 0, step);
  const edges =
    input.position === "AFTER"
      ? [...definition.edges.map((edge) => (edge.from === anchor.nodeId ? { ...edge, from: step.id } : { ...edge })), { id: input.edgeId, from: anchor.nodeId, to: step.id }]
      : [...definition.edges.map((edge) => (edge.to === anchor.nodeId ? { ...edge, to: step.id } : { ...edge })), { id: input.edgeId, from: step.id, to: anchor.nodeId }];
  const next: WorkflowDefinition = { nodes, edges };
  const check = validateWorkflow(next);
  if (!check.valid) throw new EngineError("INVALID_WORKFLOW", `The step can't go there: ${check.errors[0]?.message ?? "the route would not be valid"}`);

  const graph = new Graph(next);
  const state = clone(previous);
  state.nodes[step.id] = { status: "WAITING" };
  const run = new Run(graph, state, context, directory);
  const waitingNow = input.position === "BEFORE" && (anchor.status === "ACTIVE" || anchor.status === "BLOCKED");
  const withdrawn = waitingNow ? state.tasks.filter((task) => task.nodeId === anchor.nodeId && task.status === "PENDING") : [];
  const setAside = waitingNow ? state.tasks.filter((task) => task.nodeId === anchor.nodeId && task.round === state.round && DECIDED.includes(task.status) && !task.rolledBack) : [];
  run.events.push({
    type: "STEP_ADDED",
    actorId: input.actorId,
    reason,
    nodeId: step.id,
    label,
    position: input.position,
    anchorNodeId: anchor.nodeId,
    approverIds: people,
    completion: input.completion,
    waitingNow,
    withdrawnTaskIds: withdrawn.map((task) => task.id),
    withdrawnApproverIds: [...new Set(withdrawn.map((task) => task.approverId))],
    setAsideTaskIds: setAside.map((task) => task.id),
  });
  if (waitingNow) {
    // Decisions already given on the waiting step this round no longer count (kept on record).
    for (const task of setAside) {
      task.rolledBack = { kind: "UNDO", at: context.now, by: input.actorId, reason, round: state.round, was: task.status };
      task.status = "CANCELLED";
    }
    run.closeTasks(anchor.nodeId, "CANCELLED");
    state.nodes[anchor.nodeId] = { status: "WAITING" };
    run.activate(step);
  }
  return { state, events: run.events, definition: next };
}

// ------------------------------- Super Admin: change steps and approvers --
// v1.125.0 (D-743..D-746, owner 24 Dec 2026: "any kind of Modifications that
// can be done in the Approvals should be Done from Super Admin"). Each works on
// THIS request's own route (the caller keeps a returned definition as the
// request's route copy, D-736; the approval type never changes), only on steps
// not decided yet, and is appended after the caller's SUPER_ADMIN_OVERRIDE
// event. Decisions already given are never deleted: on a step that stops
// waiting they are set aside (rolledBack UNDO, kept on record).

export interface StepOption {
  nodeId: string;
  label: string;
  status: NodeStatus;
  work: boolean;
  completion: CompletionRule;
  // null = allowed; otherwise why not (plain words for the page).
  remove: string | null;
  rule: string | null;
  earlier: string | null; // move it before the step before it
  later: string | null; // move it after the step after it
  people: number; // people on it this round (pending or decided, standing): for N of M
  namedPeople: number[]; // the route's named-person approvers (USER sources)
}

const isApprovalMode = (node: WorkflowNode | undefined): node is ApprovalNode => node?.kind === "APPROVAL" && node.mode !== "WORK";

// The two steps a move swaps, in route order, or why it can't be done. Only two
// approval / work steps next to each other on one line (one way in, one way
// out), both not decided yet; a move that would make another step wait now
// needs the request in progress (not on hold).
function movePair(graph: Graph, state: InstanceState, nodeId: string, direction: "EARLIER" | "LATER"): { first: ApprovalNode; second: ApprovalNode } | string {
  const node = graph.nodes.get(nodeId);
  if (!node || node.kind !== "APPROVAL") return "Only an approval or work step can be moved.";
  const neighbourEdge = direction === "EARLIER" ? graph.incoming.get(nodeId) ?? [] : graph.outgoing.get(nodeId) ?? [];
  const other = neighbourEdge.length === 1 ? graph.nodes.get(direction === "EARLIER" ? neighbourEdge[0]!.from : neighbourEdge[0]!.to) : undefined;
  if (!other || other.kind !== "APPROVAL") return direction === "EARLIER" ? "There is no step right before it on the same line." : "There is no step right after it on the same line.";
  const [first, second] = direction === "EARLIER" ? [other, node] : [node, other];
  if ((graph.outgoing.get(first.id) ?? []).length !== 1 || (graph.incoming.get(second.id) ?? []).length !== 1 || (graph.outgoing.get(second.id) ?? []).length !== 1) return "Only steps one after the other on a single line can swap places.";
  for (const step of [first, second]) {
    const status = state.nodes[step.id]?.status ?? "WAITING";
    if (!UNDECIDED.includes(status)) return `"${step.label}" is already decided. Roll it back first.`;
    if (step.mode === "WORK" && step.background) return `"${step.label}" doesn't hold the request up, so its place can't change.`;
    if (state.humanCheck?.nodeId === step.id) return `"${step.label}" is the request's one human approval now.`;
  }
  if ((state.nodes[second.id]?.status ?? "WAITING") !== "WAITING") return "Only a step not reached yet can move ahead of another.";
  if (state.status === "ON_HOLD" && (state.nodes[first.id]?.status ?? "WAITING") !== "WAITING") return "It is on hold, so the step waiting now can't change. Resume it first.";
  return { first, second };
}

// Why a step can't be removed (null: it can). Never the last approval step on
// the route (a request always needs one), never a parallel branch's only step
// (an empty branch would count as finished at once), never the DR-02 check.
function removeBlock(definition: WorkflowDefinition, graph: Graph, state: InstanceState, node: ApprovalNode): string | null {
  const status = state.nodes[node.id]?.status ?? "WAITING";
  if (!UNDECIDED.includes(status)) return "It is already decided. Roll it back first.";
  if (state.humanCheck?.nodeId === node.id) return "It is the request's one human approval now. Change its approver, or force the status.";
  if (state.status === "ON_HOLD" && status !== "WAITING") return "It is on hold, so the step waiting now can't be removed. Resume it first.";
  const others = definition.nodes.filter((candidate) => candidate.id !== node.id && isApprovalMode(candidate) && !(candidate.mode === "WORK" && candidate.background));
  if (others.length === 0) return "It is the only approval step left. Change its approvers instead, or force the status.";
  const outs = graph.outgoing.get(node.id) ?? [];
  const ins = graph.incoming.get(node.id) ?? [];
  const next = outs.length === 1 ? graph.nodes.get(outs[0]!.to) : undefined;
  if (!next) return "It can't be taken off the route here. Skip it instead.";
  if (next.kind === "JOIN" && ins.length !== 1) return "It can't be taken off the route here. Skip it instead.";
  if (next.kind === "JOIN" && ins.some((edge) => graph.nodes.get(edge.from)?.kind === "SPLIT")) return "It is the only step in a parallel branch. Skip it instead.";
  return null;
}

// What the Control page offers for each step not decided yet, in route order.
export function stepOptions(definition: WorkflowDefinition, state: InstanceState): StepOption[] {
  if (state.status !== "IN_PROGRESS" && state.status !== "ON_HOLD") return [];
  const graph = new Graph(definition);
  const depth = routeDepth(graph);
  const order = new Map(definition.nodes.map((node, index) => [node.id, index]));
  return definition.nodes
    .filter((node): node is ApprovalNode => node.kind === "APPROVAL" && !(node.mode === "WORK" && node.background) && UNDECIDED.includes(state.nodes[node.id]?.status ?? "WAITING") && depth.has(node.id))
    .sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((node) => {
      const status = state.nodes[node.id]?.status ?? "WAITING";
      const on = state.tasks.filter((task) => task.nodeId === node.id && task.round === state.round && (task.status === "PENDING" || (DECIDED.includes(task.status) && !task.rolledBack)));
      const early = movePair(graph, state, node.id, "EARLIER");
      const late = movePair(graph, state, node.id, "LATER");
      return {
        nodeId: node.id,
        label: node.label,
        status,
        work: node.mode === "WORK",
        completion: node.completion,
        remove: removeBlock(definition, graph, state, node),
        rule: state.humanCheck?.nodeId === node.id ? "It is the request's one human approval now: one approval finishes it." : state.status === "ON_HOLD" && status !== "WAITING" ? "It is on hold. Resume it first." : null,
        earlier: typeof early === "string" ? early : null,
        later: typeof late === "string" ? late : null,
        people: new Set(on.map((task) => task.approverId)).size,
        namedPeople: node.approvers.flatMap((source) => (source.type === "USER" ? [source.userId] : [])),
      };
    });
}

// A waiting step stops waiting: its open approvals are withdrawn and the
// decisions given on it this round no longer count (kept on record).
function standDown(run: Run, state: InstanceState, nodeId: string, input: { actorId: number; reason: string; now: string }): { withdrawn: ApprovalTask[]; setAside: ApprovalTask[] } {
  const withdrawn = state.tasks.filter((task) => task.nodeId === nodeId && task.status === "PENDING");
  const setAside = state.tasks.filter((task) => task.nodeId === nodeId && task.round === state.round && DECIDED.includes(task.status) && !task.rolledBack);
  for (const task of setAside) {
    task.rolledBack = { kind: "UNDO", at: input.now, by: input.actorId, reason: input.reason, round: state.round, was: task.status };
    task.status = "CANCELLED";
  }
  run.closeTasks(nodeId, "CANCELLED");
  return { withdrawn, setAside };
}

function openOnly(previous: InstanceState, what: string): void {
  if (previous.status === "CHANGES_REQUIRED") throw new EngineError("NOT_IN_PROGRESS", `It is with the requester for changes. ${what} after they send it again, or roll it back to a step first.`);
  if (previous.status !== "IN_PROGRESS" && previous.status !== "ON_HOLD") throw new EngineError("NOT_IN_PROGRESS", `Only an open request's steps can change. Reopen it first.`);
}

function checked(next: WorkflowDefinition, what: string): void {
  const check = validateWorkflow(next);
  if (!check.valid) throw new EngineError("INVALID_WORKFLOW", `${what}: ${check.errors[0]?.message ?? "the route would not be valid"}`);
}

function undecidedStep(definition: WorkflowDefinition, state: InstanceState, nodeId: string): ApprovalNode {
  const node = definition.nodes.find((candidate) => candidate.id === nodeId);
  if (!node || node.kind !== "APPROVAL") throw new EngineError("INVALID_ACTION", "That step is no longer on the route. Reload the page.");
  if (!UNDECIDED.includes(state.nodes[nodeId]?.status ?? "WAITING")) throw new EngineError("INVALID_ACTION", `"${node.label}" is already decided. Roll it back to it first. Reload the page.`);
  if (node.mode === "WORK" && node.background) throw new EngineError("INVALID_ACTION", `"${node.label}" is handed out as tasks and doesn't hold the request up.`);
  return node;
}

// Remove a step not decided yet (D-743). Its connections close up around it
// (what led to it now leads to what came after it; those connections keep
// their ids, so joins and choices still recognise them). When it was waiting
// (or blocked), the request moves on as if it had finished.
export function overrideRemoveStep(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult & { definition: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  openOnly(previous, "Remove the step");
  const node = undecidedStep(definition, previous, input.nodeId);
  const before = new Graph(definition);
  const block = removeBlock(definition, before, previous, node);
  if (block) throw new EngineError("INVALID_ACTION", `"${node.label}" can't be removed: ${block}`);
  const out = before.outgoing.get(node.id)![0]!;
  const ins = before.incoming.get(node.id) ?? [];
  const next: WorkflowDefinition = {
    nodes: definition.nodes.filter((candidate) => candidate.id !== node.id),
    edges: definition.edges.filter((edge) => edge.id !== out.id).map((edge) => (edge.to === node.id ? { ...edge, to: out.to } : { ...edge })),
  };
  checked(next, `"${node.label}" can't be removed there`);
  const graph = new Graph(next);
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  const wasStatus = state.nodes[node.id]?.status ?? "WAITING";
  const waiting = wasStatus === "ACTIVE" || wasStatus === "BLOCKED";
  const { withdrawn, setAside } = waiting ? standDown(run, state, node.id, { actorId: input.actorId, reason, now: context.now }) : { withdrawn: [], setAside: [] };
  delete state.nodes[node.id];
  run.events.unshift({
    type: "STEP_REMOVED",
    actorId: input.actorId,
    reason,
    nodeId: node.id,
    label: node.label,
    wasStatus,
    withdrawnTaskIds: withdrawn.map((task) => task.id),
    withdrawnApproverIds: [...new Set(withdrawn.map((task) => task.approverId))],
    setAsideTaskIds: setAside.map((task) => task.id),
  });
  if (waiting && state.status === "IN_PROGRESS") {
    // The request goes on from where the removed step led.
    const arrived = next.edges.find((edge) => edge.id === ins[0]?.id);
    if (arrived) run.arrive(arrived);
    else run.activate(graph.node(out.to));
  }
  return { state, events: run.events, definition: next };
}

// Rename a step not decided yet (D-744).
export function overrideRenameStep(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; label: string; actorId: number; reason: string }, context: EngineContext): EngineResult & { definition: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  openOnly(previous, "Rename the step");
  const node = undecidedStep(definition, previous, input.nodeId);
  const label = input.label.trim().replace(/\s+/g, " ");
  if (label.length < 2 || label.length > 80) throw new EngineError("INVALID_ACTION", "Name the step (2 to 80 characters).");
  if (label === node.label) throw new EngineError("INVALID_ACTION", "That is already its name.");
  const next: WorkflowDefinition = { nodes: definition.nodes.map((candidate) => (candidate.id === node.id ? { ...candidate, label } : candidate)), edges: definition.edges.map((edge) => ({ ...edge })) };
  return { state: clone(previous), events: [{ type: "STEP_RENAMED", actorId: input.actorId, reason, nodeId: node.id, from: node.label, to: label }], definition: next };
}

const ruleWords = (rule: CompletionRule) => (rule.type === "ALL" ? "all must approve" : rule.type === "ANY_ONE" ? "any one" : `any ${rule.n}`);

// Change how a step not decided yet decides (D-744): All, Any one, or N of M.
// On the step waiting now the approvals already given count: when they meet
// the new rule the step finishes now (not while on hold); a rule the people on
// it can no longer meet is refused (add an approver first).
export function overrideChangeRule(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; completion: CompletionRule; actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult & { definition: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  openOnly(previous, "Change how the step decides");
  const node = undecidedStep(definition, previous, input.nodeId);
  if (previous.humanCheck?.nodeId === node.id) throw new EngineError("INVALID_ACTION", "It is the request's one human approval now: one approval finishes it.");
  const rule: CompletionRule = input.completion.type === "ANY_N" ? { type: "ANY_N", n: Math.trunc(input.completion.n) } : { type: input.completion.type };
  if (rule.type === "ANY_N" && (!Number.isFinite(rule.n) || rule.n < 2 || rule.n > 20)) throw new EngineError("INVALID_ACTION", "For “N of M”, choose a number from 2 to 20.");
  if (JSON.stringify(rule) === JSON.stringify(node.completion)) throw new EngineError("INVALID_ACTION", "The step already decides that way.");
  const status = previous.nodes[node.id]?.status ?? "WAITING";
  const round = previous.round;
  const tasks = previous.tasks.filter((task) => task.nodeId === node.id && task.round === round && task.status !== "CANCELLED" && task.status !== "NOT_REQUIRED");
  const approved = tasks.filter((task) => task.status === "APPROVED").length;
  const pending = tasks.filter((task) => task.status === "PENDING").length;
  const needNow = required(rule, tasks.length);
  if (status === "ACTIVE") {
    if (rule.type === "ANY_N" && rule.n > tasks.length) throw new EngineError("INVALID_ACTION", `Only ${tasks.length} ${tasks.length === 1 ? "person is" : "people are"} on "${node.label}". Choose ${tasks.length} or fewer, or add an approver first.`);
    if (approved + pending < needNow) throw new EngineError("INVALID_ACTION", `The people left on "${node.label}" can't meet that rule. Add an approver first.`);
    if (approved >= needNow && previous.status === "ON_HOLD") throw new EngineError("INVALID_ACTION", `With that rule "${node.label}" is already complete, so it would move on. Resume the request first.`);
  }
  const named = node.approvers.every((source) => source.type === "USER") ? new Set(node.approvers.map((source) => (source as { userId: number }).userId)).size : null;
  if (status === "WAITING" && rule.type === "ANY_N" && named !== null && rule.n > named) throw new EngineError("INVALID_ACTION", `"${node.label}" names ${named} ${named === 1 ? "person" : "people"}. Choose ${named} or fewer, or add an approver when it is reached.`);
  const next: WorkflowDefinition = { nodes: definition.nodes.map((candidate) => (candidate.id === node.id ? { ...candidate, completion: rule } : candidate)), edges: definition.edges.map((edge) => ({ ...edge })) };
  checked(next, `"${node.label}" can't decide that way`);
  const graph = new Graph(next);
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  const completedNow = status === "ACTIVE" && approved >= needNow;
  run.events.push({ type: "STEP_RULE_CHANGED", actorId: input.actorId, reason, nodeId: node.id, from: node.completion, to: rule, completedNow });
  const updated = graph.node(node.id) as ApprovalNode;
  if (completedNow) run.evaluateApprovalNode(updated);
  // A step blocked for "not enough approvers" is tried again under the new rule.
  else if (status === "BLOCKED" && state.nodes[node.id]?.reason === "NOT_ENOUGH_APPROVERS" && state.status === "IN_PROGRESS") run.activate(updated);
  return { state, events: run.events, definition: next };
}

// Swap a step not decided yet with the one right before / after it (D-745).
// When the step waiting now moves later, the other step waits now instead and
// the moved one asks its approvers again when it is reached.
export function overrideMoveStep(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; direction: "EARLIER" | "LATER"; actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult & { definition: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  openOnly(previous, "Move the step");
  const node = undecidedStep(definition, previous, input.nodeId);
  const before = new Graph(definition);
  const pair = movePair(before, previous, node.id, input.direction);
  if (typeof pair === "string") throw new EngineError("INVALID_ACTION", `"${node.label}" can't move ${input.direction === "EARLIER" ? "earlier" : "later"}: ${pair}`);
  const { first, second } = pair;
  const link = before.outgoing.get(first.id)![0]!;
  const after = before.outgoing.get(second.id)![0]!;
  const edges = definition.edges.map((edge) => {
    if (edge.id === link.id) return { ...edge, from: second.id, to: first.id };
    if (edge.id === after.id) return { ...edge, from: first.id };
    if (edge.to === first.id) return { ...edge, to: second.id };
    return { ...edge };
  });
  const nodes = [...definition.nodes];
  const a = nodes.findIndex((candidate) => candidate.id === first.id);
  const b = nodes.findIndex((candidate) => candidate.id === second.id);
  [nodes[a], nodes[b]] = [nodes[b]!, nodes[a]!];
  const next: WorkflowDefinition = { nodes, edges };
  checked(next, `"${node.label}" can't move there`);
  const graph = new Graph(next);
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  const firstWaiting = ["ACTIVE", "BLOCKED"].includes(state.nodes[first.id]?.status ?? "WAITING");
  const { withdrawn, setAside } = firstWaiting ? standDown(run, state, first.id, { actorId: input.actorId, reason, now: context.now }) : { withdrawn: [], setAside: [] };
  run.events.unshift({
    type: "STEP_MOVED",
    actorId: input.actorId,
    reason,
    nodeId: node.id,
    otherNodeId: node.id === first.id ? second.id : first.id,
    direction: input.direction,
    withdrawnTaskIds: withdrawn.map((task) => task.id),
    withdrawnApproverIds: [...new Set(withdrawn.map((task) => task.approverId))],
    setAsideTaskIds: setAside.map((task) => task.id),
  });
  if (firstWaiting) {
    state.nodes[first.id] = { status: "WAITING" };
    run.activate(graph.node(second.id));
  }
  return { state, events: run.events, definition: next };
}

// Take a person off a step not decided yet (D-746). On the step waiting now:
// their open approval closes (withdrawn); never the last person who could
// still approve (change the approver or remove the step instead); when the
// people left have already met the rule the step finishes now (not while on
// hold). On a step not reached yet (or blocked): a named person is dropped from
// this request's route, never its only approver. A named-person source of the
// waiting step is dropped too, so a rollback doesn't bring them back.
export function overrideRemoveApprover(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; userId: number; actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult & { definition?: WorkflowDefinition } {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  openOnly(previous, "Change the step's approvers");
  const node = undecidedStep(definition, previous, input.nodeId);
  const status = previous.nodes[node.id]?.status ?? "WAITING";
  const round = previous.round;
  const named = node.approvers.filter((source) => source.type === "USER" && source.userId === input.userId);
  const keepSources = node.approvers.filter((source) => !(source.type === "USER" && source.userId === input.userId));
  const state = clone(previous);
  let taskIds: string[] = [];
  let completedStep = false;
  if (status === "ACTIVE") {
    const mine = state.tasks.filter((task) => task.nodeId === node.id && task.round === round && task.status === "PENDING" && task.approverId === input.userId);
    if (mine.length === 0) throw new EngineError("INVALID_ACTION", "That person has no approval waiting on this step. Reload the page.");
    const tasks = state.tasks.filter((task) => task.nodeId === node.id && task.round === round && task.status !== "CANCELLED" && task.status !== "NOT_REQUIRED");
    const left = tasks.filter((task) => !mine.includes(task));
    const approved = left.filter((task) => task.status === "APPROVED").length;
    const pending = left.filter((task) => task.status === "PENDING").length;
    if (approved + pending === 0) throw new EngineError("INVALID_ACTION", `They are the last person on "${node.label}". Change the approver, or remove the step instead.`);
    const need = previous.humanCheck?.nodeId === node.id ? 1 : required(node.completion, left.length);
    if (approved + pending < need) throw new EngineError("INVALID_ACTION", `Without them "${node.label}" can't meet its rule (${ruleWords(node.completion)}). Change how it decides first, or change the approver instead.`);
    completedStep = approved >= need && approved > 0;
    if (completedStep && previous.status === "ON_HOLD") throw new EngineError("INVALID_ACTION", `Without them "${node.label}" is already complete, so it would move on. Resume the request first.`);
    for (const task of mine) {
      task.status = "CANCELLED";
      task.decidedAt = context.now;
    }
    taskIds = mine.map((task) => task.id);
  } else {
    if (named.length === 0) throw new EngineError("INVALID_ACTION", "Only a person named on a step not reached yet can be removed. Reload the page.");
    if (keepSources.length === 0) throw new EngineError("INVALID_ACTION", `They are the only approver of "${node.label}". Remove the step instead, or change its approver when it is reached.`);
    if (node.completion.type === "ANY_N" && keepSources.every((source) => source.type === "USER") && keepSources.length < node.completion.n) throw new EngineError("INVALID_ACTION", `"${node.label}" needs ${node.completion.n} approvals. Change how it decides first.`);
  }
  const fromRoute = named.length > 0 && keepSources.length > 0 && !(node.completion.type === "ANY_N" && keepSources.every((source) => source.type === "USER") && keepSources.length < node.completion.n);
  const next: WorkflowDefinition | undefined = fromRoute ? { nodes: definition.nodes.map((candidate) => (candidate.id === node.id ? { ...candidate, approvers: keepSources } : candidate)), edges: definition.edges.map((edge) => ({ ...edge })) } : undefined;
  if (next) checked(next, `"${node.label}" can't lose that approver`);
  const graph = new Graph(next ?? definition);
  const run = new Run(graph, state, context, directory);
  run.events.push({ type: "APPROVER_REMOVED", actorId: input.actorId, reason, nodeId: node.id, userId: input.userId, taskIds, fromRoute, completedStep });
  if (taskIds.length) run.events.push({ type: "TASKS_CLOSED", nodeId: node.id, taskIds, status: "CANCELLED" });
  if (completedStep) run.evaluateApprovalNode(graph.node(node.id) as ApprovalNode);
  return { state, events: run.events, ...(next ? { definition: next } : {}) };
}

// Super Admin puts a request in progress on hold (D-748). It stays open and
// counts as pending; nothing new starts waiting until it is resumed (by Super
// Admin, IT or the approver of the held step, F-27).
export function overrideHold(previous: InstanceState, input: { actorId: number; reason: string }, context: EngineContext): EngineResult {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  if (previous.status !== "IN_PROGRESS") throw new EngineError("NOT_IN_PROGRESS", previous.status === "ON_HOLD" ? "It is already on hold." : "Only a request in progress can be put on hold.");
  const state = clone(previous);
  const nodeId = Object.entries(state.nodes).find(([, nodeState]) => nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")?.[0] ?? "";
  state.status = "ON_HOLD";
  state.hold = { nodeId, by: input.actorId, at: context.now, reason, kind: "HOLD" };
  return { state, events: [{ type: "PUT_ON_HOLD", nodeId, actorId: input.actorId, reason }] };
}

// Super Admin resumes a request on hold (D-748), a question to the requester included.
export function overrideResume(previous: InstanceState, input: { actorId: number }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  return resume(previous, { actorId: input.actorId, isAdmin: true, requesterId: context.requesterId }, directory);
}

// The step a cancelled or rejected request is restored from (D-749): the step
// that rejected it, else the last step it had reached (a rollback to it, D-714).
export function restoreTarget(definition: WorkflowDefinition, state: InstanceState): RollbackTarget | null {
  if (state.status !== "CANCELLED" && state.status !== "REJECTED") return null;
  const targets = rollbackTargets(definition, state);
  return targets.find((target) => target.status === "REJECTED") ?? targets.filter((target) => target.status === "CANCELLED" || target.status === "ACTIVE" || target.status === "BLOCKED").at(-1) ?? targets.at(-1) ?? null;
}

// Force an open request to Approved, Rejected or Cancelled. Open approvals
// close (not needed / cancelled); decisions already made stay on record.
export function overrideForceStatus(
  definition: WorkflowDefinition,
  previous: InstanceState,
  input: { status: "APPROVED" | "REJECTED" | "CANCELLED"; actorId: number; reason: string },
  context: EngineContext,
  directory: Directory,
): EngineResult {
  notOwnRequest(input.actorId, context);
  if (!OPEN_STATES.includes(previous.status)) throw new EngineError("NOT_OPEN", "Only an open request's status can be forced. Reopen it first.");
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  if (input.status === "CANCELLED") return withdraw(previous, { actorId: input.actorId, reason });
  const graph = new Graph(definition);
  const state = clone(previous);
  delete state.hold;
  delete state.humanCheck;
  delete state.changesRequested;
  const run = new Run(graph, state, context, directory);
  if (input.status === "APPROVED") {
    run.finishApproved();
  } else {
    const active = Object.entries(state.nodes).find(([, nodeState]) => nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED")?.[0] ?? "";
    state.status = "REJECTED";
    run.closeTasks(null, "CANCELLED");
    run.endActiveSteps();
    run.events.push({ type: "INSTANCE_REJECTED", nodeId: active, actorId: input.actorId, comment: reason });
  }
  return { state, events: run.events };
}

// Reopen a finished request (approved, rejected or cancelled): a new round
// from the first step, on the same number and workflow version, as F-29.
export function overrideReopen(definition: WorkflowDefinition, previous: InstanceState, input: { actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  if (!FINAL_STATES.includes(previous.status)) throw new EngineError("NOT_OPEN", "Only a finished request can be reopened.");
  const reason = input.reason.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  const graph = new Graph(definition);
  const state = freshState(definition, previous.round + 1, previous.seq, previous);
  state.tasks = previous.tasks.map((task) => ({ ...task }));
  const run = new Run(graph, state, context, directory);
  run.events.push({ type: "REOPENED", actorId: input.actorId, reason, round: state.round });
  run.activate(graph.start());
  return { state, events: run.events };
}

// ------------------------------------------------ Super Admin roll back --
// v1.121.0 (D-714..D-718, owner 23 Dec 2026: "I want a rollback approval
// option for all the approvals at any stage in Super Admin"). Two pure moves,
// each locked, version-checked and appended after a SUPER_ADMIN_OVERRIDE event
// by the caller. Nothing is deleted: decisions that no longer count are marked
// `rolledBack` and stay on record (and in the timeline's TASK_DECIDED events).
//   overrideRollback      roll back to a step the request reached: a new round
//                         from that step (the steps before it keep their outcome)
//   overrideUndoDecision  undo the last decision that still stands in this
//                         round: its approver decides again; what it caused is
//                         withdrawn

const DECIDED: readonly string[] = ["APPROVED", "REJECTED", "CHANGES_REQUESTED"];
const DONE_NODE = (status: string | undefined) => status === "APPROVED" || status === "SKIPPED";
const decisionOf = (status: string): Decision => (status === "APPROVED" ? "APPROVE" : status === "REJECTED" ? "REJECT" : "REQUEST_CHANGES");

// Every node reachable from `id` (not `id` itself; the graph has no cycles).
function downstreamOf(graph: Graph, id: string): Set<string> {
  const seen = new Set<string>();
  const stack = (graph.outgoing.get(id) ?? []).map((edge) => edge.to);
  while (stack.length) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const edge of graph.outgoing.get(next) ?? []) stack.push(edge.to);
  }
  return seen;
}

// Approval steps outside `region` in one of `statuses` that still feed it: a
// path leads from them into the region without passing a step that is done
// (approved or skipped) outside it. Their branch runs again with the region.
function feedingSteps(graph: Graph, nodes: InstanceState["nodes"], region: ReadonlySet<string>, statuses: readonly string[]): string[] {
  const out: string[] = [];
  for (const node of graph.nodes.values()) {
    if (node.kind !== "APPROVAL" || region.has(node.id) || !statuses.includes(nodes[node.id]?.status ?? "WAITING")) continue;
    const seen = new Set<string>();
    const stack = (graph.outgoing.get(node.id) ?? []).map((edge) => edge.to);
    let feeds = false;
    while (stack.length && !feeds) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (region.has(next)) feeds = true;
      else if (!DONE_NODE(nodes[next]?.status)) for (const edge of graph.outgoing.get(next) ?? []) stack.push(edge.to);
    }
    if (feeds) out.push(node.id);
  }
  return out;
}

// The decisions on a step that stand now: the step's latest round, decided,
// not rolled back (a step a resubmission kept carries its older round).
function standingDecisions(state: InstanceState, nodeId: string): ApprovalTask[] {
  const tasks = state.tasks.filter((task) => task.nodeId === nodeId);
  const latest = tasks.reduce((max, task) => Math.max(max, task.round), 0);
  return tasks.filter((task) => task.round === latest && DECIDED.includes(task.status) && !task.rolledBack);
}

export interface RollbackTarget {
  nodeId: string;
  label: string;
  status: NodeState["status"];
  work: boolean;
  decisions: { taskId: string; approverId: number; decidedBy?: number; status: ApprovalTask["status"]; decidedAt?: string }[];
}

// The steps a Super Admin can roll back to: approval and work steps the
// current run has reached (anything but Waiting), in route order.
export function rollbackTargets(definition: WorkflowDefinition, state: InstanceState): RollbackTarget[] {
  const graph = new Graph(definition);
  const depth = routeDepth(graph);
  const order = new Map(definition.nodes.map((node, index) => [node.id, index]));
  return definition.nodes
    .filter((node): node is ApprovalNode => node.kind === "APPROVAL" && (state.nodes[node.id]?.status ?? "WAITING") !== "WAITING")
    .sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((node) => ({
      nodeId: node.id,
      label: node.label,
      status: state.nodes[node.id]!.status,
      work: node.mode === "WORK",
      decisions: standingDecisions(state, node.id).map((task) => ({ taskId: task.id, approverId: task.approverId, ...(task.decidedBy ? { decidedBy: task.decidedBy } : {}), status: task.status, ...(task.decidedAt ? { decidedAt: task.decidedAt } : {}) })),
    }));
}

// The decision "Undo last decision" undoes: the newest approve / reject /
// send-back by a person in the current round that still stands. None on a
// cancelled request (the last thing that happened there was the cancellation).
export function lastDecision(state: InstanceState): ApprovalTask | null {
  if (state.status === "CANCELLED") return null;
  const seqOf = (task: ApprovalTask) => Number(task.id.replace(/\D/g, "")) || 0;
  const decided = state.tasks.filter((task) => task.round === state.round && DECIDED.includes(task.status) && task.decidedBy !== undefined && task.decidedAt && !task.rolledBack);
  decided.sort((a, b) => (a.decidedAt! < b.decidedAt! ? -1 : a.decidedAt! > b.decidedAt! ? 1 : seqOf(a) - seqOf(b)));
  return decided.at(-1) ?? null;
}

// Background work steps that run again remember who already has the work.
function keepAssigned(previous: InstanceState, state: InstanceState, ids: Iterable<string>): void {
  for (const id of ids) {
    const assigned = previous.nodes[id]?.assigned;
    if (assigned?.length && state.nodes[id]?.status === "WAITING") state.nodes[id] = { status: "WAITING", assigned: [...assigned] };
  }
}

function needReason(raw: string): string {
  const reason = raw.trim();
  if (!reason) throw new EngineError("COMMENT_REQUIRED", "Please give a reason.");
  return reason;
}

// Roll back to a step (D-714). Allowed in every state, a cancelled request
// included. A new round: the chosen step and every step after it start again
// (skip rules and choice steps are evaluated again; parallel branches, any-one,
// any-N and joins work as usual); steps before it keep their outcome; steps
// outside it that were still open, closed or rejected and feed it run again
// too. Every approval still waiting is withdrawn. A hold, a question and a
// "sent back for changes" are cleared. The DR-02 human check is worked out
// again when the route reaches End.
export function overrideRollback(definition: WorkflowDefinition, previous: InstanceState, input: { nodeId: string; actorId: number; reason: string }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  const graph = new Graph(definition);
  const target = graph.nodes.get(input.nodeId);
  const targetState = previous.nodes[input.nodeId];
  if (!target || target.kind !== "APPROVAL" || !targetState || targetState.status === "WAITING") {
    throw new EngineError("INVALID_ACTION", "Choose a step the request has already reached. Reload the page.");
  }
  const reset = new Set([target.id, ...downstreamOf(graph, target.id)]);
  // The DR-02 check is opened again by the route if it is still needed.
  const anchor = previous.humanCheck && !reset.has(previous.humanCheck.nodeId) ? previous.humanCheck : null;
  const restart = feedingSteps(graph, previous.nodes, reset, ["ACTIVE", "BLOCKED", "CANCELLED", "REJECTED"]).filter((id) => id !== anchor?.nodeId);
  const restartBelow = new Set(restart.flatMap((id) => [...downstreamOf(graph, id)]));
  const points = restart.filter((id) => !restartBelow.has(id));

  const state = freshState(definition, previous.round + 1, previous.seq, previous);
  state.tasks = previous.tasks.map((task) => ({ ...task }));
  for (const [id, nodeState] of Object.entries(previous.nodes)) {
    if (!graph.nodes.has(id) || reset.has(id) || restart.includes(id) || id === anchor?.nodeId) continue;
    if (restartBelow.has(id)) continue; // runs again from its restart point
    state.nodes[id] = nodeState.status === "ACTIVE" || nodeState.status === "BLOCKED" ? { ...nodeState, status: "CANCELLED", reason: "NOT_REQUIRED", completedAt: context.now } : { ...nodeState };
  }
  if (anchor) state.nodes[anchor.nodeId] = { status: anchor.was && anchor.was !== "ACTIVE" && anchor.was !== "BLOCKED" ? anchor.was : "WAITING" };
  keepAssigned(previous, state, [...reset, ...restartBelow]);
  const rerunFrom = new Set([...reset, ...restart]);
  for (const [joinId, edgeIds] of Object.entries(previous.failedJoinEdges ?? {})) {
    if (reset.has(joinId)) continue;
    const kept = edgeIds.filter((edgeId) => {
      const from = definition.edges.find((edge) => edge.id === edgeId)?.from;
      return from !== undefined && !rerunFrom.has(from) && !restartBelow.has(from);
    });
    if (kept.length) (state.failedJoinEdges ??= {})[joinId] = kept;
  }
  keepJoinArrivals(definition, previous, state);

  const run = new Run(graph, state, context, directory);
  // Decisions on the steps that run again no longer count; kept on record.
  const rolledBack: ApprovalTask[] = [];
  for (const id of [...reset, ...restart, ...restartBelow, ...(anchor ? [anchor.nodeId] : [])]) {
    for (const task of standingDecisions(previous, id)) {
      const copy = state.tasks.find((candidate) => candidate.id === task.id)!;
      if (copy.rolledBack) continue;
      copy.rolledBack = { kind: "ROLLBACK", at: context.now, by: input.actorId, reason, round: state.round };
      rolledBack.push(copy);
    }
  }
  const waiting = state.tasks.filter((task) => task.status === "PENDING");
  run.events.push({
    type: "ROLLED_BACK",
    actorId: input.actorId,
    reason,
    nodeId: target.id,
    fromStatus: previous.status,
    round: state.round,
    resetNodeIds: [...reset].filter((id) => (previous.nodes[id]?.status ?? "WAITING") !== "WAITING" && graph.node(id).kind === "APPROVAL"),
    restartNodeIds: restart,
    rolledBackTaskIds: rolledBack.map((task) => task.id),
    rolledBackApproverIds: [...new Set(rolledBack.map((task) => task.decidedBy ?? task.approverId))],
    withdrawnTaskIds: waiting.map((task) => task.id),
    withdrawnApproverIds: [...new Set(waiting.map((task) => task.approverId))],
  });
  run.closeTasks(null, "CANCELLED");
  const depth = routeDepth(graph);
  for (const id of [target.id, ...points].sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0))) {
    if (state.status !== "IN_PROGRESS") break;
    if (state.nodes[id]?.status !== "WAITING") continue; // reached already by an earlier one's flow
    run.activate(graph.node(id));
  }
  return { state, events: run.events };
}

// Undo the last decision (D-715). Same round: that decision is marked rolled
// back (the task closes; it stays on record) and its approver gets a new
// pending approval on the same step; the step's other decisions stand. What
// the decision caused is withdrawn: the steps after it go back to waiting
// (their pending approvals withdrawn, join arrivals and branch endings
// removed); steps it closed (the other approvers of an any-one / any-N step,
// parallel branches ended by a rejection or a send-back, a DR-02 check) open
// again for the people who had not decided. The request is In progress again;
// a hold is lifted. `taskId`: the decision the page showed (stale protection).
export function overrideUndoDecision(definition: WorkflowDefinition, previous: InstanceState, input: { actorId: number; reason: string; taskId?: string }, context: EngineContext, directory: Directory): EngineResult {
  notOwnRequest(input.actorId, context);
  const reason = needReason(input.reason);
  if (previous.status === "CANCELLED") throw new EngineError("NOT_OPEN", "A cancelled request has no decision to undo. Roll it back to a step instead.");
  const last = lastDecision(previous);
  if (!last) throw new EngineError("INVALID_ACTION", "There is no decision in this round to undo. Roll it back to a step instead.");
  if (input.taskId && input.taskId !== last.id) throw new EngineError("INVALID_ACTION", "That is no longer the last decision. Reload the page.");
  const graph = new Graph(definition);
  const node = graph.nodes.get(last.nodeId);
  if (!node || node.kind !== "APPROVAL") throw new EngineError("INVALID_ACTION", "That decision's step is no longer on the route. Roll it back to a step instead.");
  const below = downstreamOf(graph, node.id);
  const region = new Set([node.id, ...below]);
  const state = clone(previous);
  const run = new Run(graph, state, context, directory);
  const round = state.round;

  // The decision itself: kept on record, no longer counts.
  const undone = state.tasks.find((task) => task.id === last.id)!;
  undone.rolledBack = { kind: "UNDO", at: context.now, by: input.actorId, reason, round, was: undone.status };
  undone.status = "CANCELLED";

  // The DR-02 check: one this decision opened is withdrawn; one this decision passed comes back.
  let check = state.humanCheck ?? null;
  if (check && check.nodeId !== node.id) {
    if (!region.has(check.nodeId)) {
      state.nodes[check.nodeId] = { status: check.was && check.was !== "ACTIVE" && check.was !== "BLOCKED" ? check.was : "WAITING" };
      run.closeTasks(check.nodeId, "CANCELLED");
    }
    delete state.humanCheck;
    check = null;
  }
  if (!check && state.humanCheckDone?.nodeId === node.id && state.humanCheckDone.at === last.decidedAt) {
    const { at: _at, ...restored } = state.humanCheckDone;
    void _at;
    state.humanCheck = restored;
  }
  delete state.humanCheckDone;

  // What it caused, withdrawn: pending approvals after the step, the steps after it.
  const waiting = state.tasks.filter((task) => task.status === "PENDING" && below.has(task.nodeId));
  for (const id of new Set(waiting.map((task) => task.nodeId))) run.closeTasks(id, "CANCELLED");
  const resetNodeIds = [...below].filter((id) => (previous.nodes[id]?.status ?? "WAITING") !== "WAITING" && graph.node(id).kind === "APPROVAL");
  for (const id of below) {
    state.nodes[id] = { status: "WAITING" };
    delete state.joins[id];
  }
  keepAssigned(previous, state, below);
  for (const [joinId, arrived] of Object.entries(previous.joins)) {
    if (!below.has(joinId)) continue;
    const kept = arrived.filter((edgeId) => {
      const from = definition.edges.find((edge) => edge.id === edgeId)?.from;
      return from !== undefined && !region.has(from) && DONE_NODE(state.nodes[from]?.status);
    });
    if (kept.length) {
      state.joins[joinId] = kept;
      state.nodes[joinId] = { status: "ACTIVE", activatedAt: previous.nodes[joinId]?.activatedAt };
    }
  }
  for (const [joinId, edgeIds] of Object.entries(state.failedJoinEdges ?? {})) {
    const kept = edgeIds.filter((edgeId) => {
      const from = definition.edges.find((edge) => edge.id === edgeId)?.from;
      return from !== undefined && !region.has(from);
    });
    if (kept.length) state.failedJoinEdges![joinId] = kept;
    else delete state.failedJoinEdges![joinId];
  }

  state.status = "IN_PROGRESS";
  delete state.hold;
  delete state.changesRequested;

  // Steps that open again: the decided step, and closed steps feeding it.
  const reopened = [node.id, ...feedingSteps(graph, state.nodes, region, ["CANCELLED"])];
  const before = state.tasks.length;
  let newTaskId = "";
  for (const id of reopened) {
    const step = graph.node(id) as ApprovalNode;
    const tasks = state.tasks.filter((task) => task.nodeId === id && task.round === round);
    const people = new Set(tasks.filter((task) => task.status === "PENDING" || (DECIDED.includes(task.status) && !task.rolledBack)).flatMap((task) => [task.approverId, ...(task.decidedBy ? [task.decidedBy] : [])]));
    const again = [...new Set([...(id === node.id ? [undone.approverId] : []), ...tasks.filter((task) => (task.status === "CANCELLED" || task.status === "NOT_REQUIRED") && !task.decidedBy).map((task) => task.approverId)])].filter((userId) => !people.has(userId));
    const nodeState = state.nodes[id]!;
    if (tasks.length === 0 && id !== node.id) {
      run.activate(step);
      continue;
    }
    nodeState.completedAt = undefined;
    nodeState.reason = undefined;
    if (again.length) run.openTasks(step, again);
    else nodeState.status = "ACTIVE";
    if (id === node.id) newTaskId = state.tasks.slice(before).find((task) => task.nodeId === id && task.approverId === undone.approverId)?.id ?? "";
  }

  run.events.unshift({
    type: "DECISION_UNDONE",
    actorId: input.actorId,
    reason,
    nodeId: node.id,
    taskId: last.id,
    approverId: last.approverId,
    decidedBy: last.decidedBy!,
    decision: decisionOf(last.status),
    decidedAt: last.decidedAt!,
    fromStatus: previous.status,
    round,
    newTaskId,
    resetNodeIds,
    reopenedNodeIds: reopened.filter((id) => id !== node.id),
    withdrawnTaskIds: waiting.map((task) => task.id),
    withdrawnApproverIds: [...new Set(waiting.map((task) => task.approverId))],
  });
  return { state, events: run.events };
}
