import { describe, expect, it } from "vitest";
import { buildStepMap } from "@/server/approvals/step-map";
import { buildRoad } from "@/server/approvals/road";
import { compileBuilder, type BuilderSpec } from "@/server/workflows/builder";
import { decide, overrideAddStep, startInstance } from "@/server/engine";
import type { InstanceState, WorkflowDefinition } from "@/server/engine/types";
import { ctx, makeDirectory } from "../helpers/engine-fixtures";

// v1.124.0 (D-736): the request's level map and journey come from the builder's
// stages; a step the Super Admin added to that one request (not in the spec)
// shows next to the step it was placed beside, at the top level, inside a
// parallel group, and after another added step.
const directory = makeDirectory();
const names = new Map([[7, "Manoj"], [8, "Harini"], [4, "Left"], [5, "Right"], [20, "Elena"], [21, "Farah"]]);
const person = (id: string, label: string, userId: number) => ({ id, label, approvers: { kind: "PEOPLE" as const, userIds: [userId] }, rule: "ALL" as const });
const compile = (spec: BuilderSpec): WorkflowDefinition => {
  const result = compileBuilder(spec);
  if (!result.ok) throw new Error(result.errors.join(" "));
  return result.definition;
};
let n = 0;
const add = (definition: WorkflowDefinition, state: InstanceState, position: "BEFORE" | "AFTER", anchorNodeId: string, label: string, userId = 20) =>
  overrideAddStep(definition, state, { newNodeId: `sa${++n}`, edgeId: `se${n}`, label, approverIds: [userId], completion: "ALL", position, anchorNodeId, actorId: 99, reason: "Needed here" }, ctx(), directory);
const labels = (definition: WorkflowDefinition, state: InstanceState, spec: BuilderSpec) => buildStepMap(definition, state, spec, names).map((stage) => (stage.kind === "PARALLEL" ? `${stage.label}[${stage.steps.map((step) => step.label).join(", ")}]` : stage.label));

describe("level map and journey with a step added by Super Admin (D-736)", () => {
  const spec: BuilderSpec = { stages: [{ kind: "STEP", step: person("mgr", "Manager", 7) }, { kind: "STEP", step: person("fin", "Final approval", 8) }] };
  const definition = compile(spec);

  it("before the waiting step: its own level between the two, waiting now; the journey says where it is", () => {
    const begun = startInstance(definition, ctx(), directory).state;
    const task = begun.tasks.find((item) => item.status === "PENDING")!;
    const state = decide(definition, begun, { taskId: task.id, actorId: 7, decision: "APPROVE" }, ctx(), directory).state;
    const added = add(definition, state, "BEFORE", "step_fin", "Finance check");
    expect(labels(added.definition, added.state, spec)).toEqual(["Manager", "Finance check", "Final approval"]);
    const stages = buildStepMap(added.definition, added.state, spec, names);
    expect(stages[1]!.steps[0]).toMatchObject({ status: "ACTIVE", people: [expect.objectContaining({ name: "Elena", status: "PENDING" })] });
    expect(stages[2]!.steps[0]!.status).toBe("WAITING");
    const road = buildRoad(stages, { status: added.state.status });
    expect(JSON.stringify(road)).toContain("Finance check");
  });

  it("after the last step and after another added step, in route order", () => {
    const state = startInstance(definition, ctx(), directory).state;
    const one = add(definition, state, "AFTER", "step_fin", "Legal");
    const two = add(one.definition, one.state, "AFTER", `sa${n}`, "Audit", 21);
    expect(labels(two.definition, two.state, spec)).toEqual(["Manager", "Final approval", "Legal", "Audit"]);
  });

  it("inside a parallel group: listed with the group's steps", () => {
    const parallel: BuilderSpec = { stages: [{ kind: "STEP", step: person("mgr", "Manager", 7) }, { kind: "PARALLEL", id: "both", label: "Both", steps: [person("l", "Left", 4), person("r", "Right", 5)], join: "ALL" }] };
    const graph = compile(parallel);
    const state = startInstance(graph, ctx(), directory).state;
    const added = add(graph, state, "AFTER", "step_l", "Left check");
    expect(labels(added.definition, added.state, parallel)).toEqual(["Manager", "Both[Left, Left check, Right]"]);
  });
});
