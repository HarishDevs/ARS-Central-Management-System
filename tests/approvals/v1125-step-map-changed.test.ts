import { describe, expect, it } from "vitest";
import { buildStepMap } from "@/server/approvals/step-map";
import { compileBuilder, type BuilderSpec } from "@/server/workflows/builder";
import { overrideMoveStep, overrideRemoveStep, overrideRenameStep, startInstance } from "@/server/engine";
import type { InstanceState, WorkflowDefinition } from "@/server/engine/types";
import { ctx, makeDirectory } from "../helpers/engine-fixtures";

// v1.125.0 (D-743..D-745): the request's level map follows Super Admin's
// changes to its own route: a removed step is gone, a renamed one shows its
// new name, two swapped steps show in route order (the builder spec still has
// them the other way round).
const directory = makeDirectory();
const names = new Map([[7, "Manoj"], [8, "Harini"], [9, "Mira"]]);
const person = (id: string, label: string, userId: number) => ({ id, label, approvers: { kind: "PEOPLE" as const, userIds: [userId] }, rule: "ALL" as const });
const spec: BuilderSpec = { stages: [{ kind: "STEP", step: person("mgr", "Manager", 7) }, { kind: "STEP", step: person("fin", "Finance", 8) }, { kind: "STEP", step: person("md", "MD", 9) }] };
const compile = (input: BuilderSpec): WorkflowDefinition => {
  const result = compileBuilder(input);
  if (!result.ok) throw new Error(result.errors.join(" "));
  return result.definition;
};
const definition = compile(spec);
const labels = (graph: WorkflowDefinition, state: InstanceState) => buildStepMap(graph, state, spec, names).map((stage) => stage.label);
const why = { actorId: 99, reason: "Owner asked for it" };

describe("level map after Super Admin changed the route (D-743..D-745)", () => {
  it("a removed step is not on the map", () => {
    const state = startInstance(definition, ctx(), directory).state;
    const removed = overrideRemoveStep(definition, state, { nodeId: "step_fin", ...why }, ctx(), directory);
    expect(labels(removed.definition, removed.state)).toEqual(["Manager", "MD"]);
  });

  it("a renamed step shows its new name", () => {
    const state = startInstance(definition, ctx(), directory).state;
    const renamed = overrideRenameStep(definition, state, { nodeId: "step_md", label: "Managing Director", ...why }, ctx());
    expect(labels(renamed.definition, renamed.state)).toEqual(["Manager", "Finance", "Managing Director"]);
  });

  it("two swapped steps show in route order", () => {
    const state = startInstance(definition, ctx(), directory).state;
    const moved = overrideMoveStep(definition, state, { nodeId: "step_md", direction: "EARLIER", ...why }, ctx(), directory);
    expect(labels(moved.definition, moved.state)).toEqual(["Manager", "MD", "Finance"]);
  });
});
