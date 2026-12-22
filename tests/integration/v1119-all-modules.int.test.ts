import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { upsertSetting, clearSetting } from "@/lib/db/repositories/settings.repository";
import { encryptSecret } from "@/lib/security/encryption";
import { askAssistant, type AskPerson } from "@/server/ai/assistant";
import { listMessages } from "@/lib/db/repositories/ai.repository";
import { runTool, toolsFor, type ToolContext } from "@/server/ai/tools";
import { findUserById } from "@/lib/db/repositories/users.repository";
import { createWorkflow, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { DEFAULT_TASK_SETTINGS } from "@/server/modules/settings";
import { createTask } from "@/server/modules/tasks";
import { loadChatPolicy } from "@/server/ai/policy";
import type { ChatMode } from "@/server/ai/chat-access";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser, setDepartment } from "./helpers";

vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

// v1.119.0 (D-694 to D-698; owner 22 Dec 2026: "Pico Bot to work for all the
// Modules as combined in a single go"): the All modules tools against MySQL,
// called the way the assistant calls them, and a cross-module question through
// a fake provider (no real AI provider is ever called). Reporting line:
// boss → mid → leaf (the whole tree is boss's team); outsider is elsewhere.
const ALL: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET", "AI"];
const DATA: ChatMode[] = ["APPROVAL", "TASK", "INFORMATION"];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

let adminId: number;
let boss: number;
let mid: number;
let leaf: number;
let outsider: number;
let narrow: number; // Approvals only
let leafRequest: { id: number; number: string };
let outsiderRequest: { id: number; number: string };
let leafTask: { id: number; taskNo: string };
let outsiderTask: { id: number; taskNo: string };
let counter = 0;

async function person(id: number): Promise<AskPerson> {
  const user = (await findUserById(id))!;
  return { id: user.id, roles: user.roles, modules: user.modules, chatModes: user.chatModes, salesforceScope: user.salesforceScope, name: user.name, email: user.email };
}
async function context(id: number, dataModes: ChatMode[] = DATA): Promise<ToolContext> {
  return { person: await person(id), conversationId: 0, dataModes, evidence: [], allModules: true, cache: new Map() };
}
async function call(id: number, name: string, args: Record<string, unknown>, dataModes: ChatMode[] = DATA) {
  const ctx = await context(id, dataModes);
  const out = await runTool(ctx, toolsFor(ctx, true), name, args);
  return { ...out, data: out.evidence ? (out.evidence.result as Record<string, unknown>) : JSON.parse(out.content) };
}
const text = (value: unknown) => JSON.stringify(value);

async function raise(raiser: number, approver: number, title: string) {
  const nodes = [
    { id: "start", kind: "START", label: "Start" } as const,
    { id: "a", kind: "APPROVAL", label: "A", approvers: [{ type: "USER", userId: approver }], completion: { type: "ALL" } } as const,
    { id: "end", kind: "END", label: "End" } as const,
  ];
  const itAdmin: Actor = { id: adminId, roles: ["USER", "IT_ADMIN"] };
  const created = await createWorkflow({ code: `V1119_${Date.now()}_${++counter}`, name: "V1119 flow", kind: "PREDEFINED", requestPrefix: "VN", definition: { nodes: nodes as never, edges: nodes.slice(1).map((node, index) => ({ id: `e${index}`, from: nodes[index]!.id, to: node.id })) } }, itAdmin);
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, itAdmin);
  const submitted = await submitRequest({ workflowId: created.value.workflowId, title, fields: {}, allowDuplicate: true }, { id: raiser, roles: ["USER"] });
  if (!submitted.ok) throw new Error(submitted.message);
  const [rows] = await getDbPool().query("SELECT request_no AS n FROM approval_requests WHERE id = ?", [submitted.value.requestId]);
  return { id: submitted.value.requestId, number: String((rows as { n: string }[])[0]!.n) };
}

beforeAll(async () => {
  adminId = await createUser({ name: "V1119 Admin", roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] });
  boss = await createUser({ name: "V1119 Boss" });
  mid = await createUser({ name: "V1119 Mid", managerId: boss });
  leaf = await createUser({ name: "V1119 Leaf", managerId: mid });
  outsider = await createUser({ name: "V1119 Outsider" });
  narrow = await createUser({ name: "V1119 Narrow" });
  const approver = await createUser({ name: "V1119 Approver", roles: ["USER"] });
  const department = await createDepartment(null);
  for (const id of [boss, mid, leaf, outsider, narrow, approver]) await setDepartment(id, department);
  for (const id of [boss, mid, leaf, outsider]) await getDbPool().query("UPDATE users SET module_access = ?, chat_modes = ? WHERE id = ?", [ALL.join(","), DATA.join(","), id]);
  await getDbPool().query("UPDATE users SET module_access = 'APPROVAL,AI', chat_modes = 'APPROVAL' WHERE id = ?", [narrow]);

  leafRequest = await raise(leaf, approver, "V1119 leaf laptop request");
  outsiderRequest = await raise(outsider, approver, "V1119 outsider request");

  const superAdmin = { id: adminId, roles: ["USER", "SUPER_ADMIN"] };
  const type = await createModuleType("TASK", { code: `V1119_${Date.now() % 100000}`, name: "V1119 Task" }, superAdmin as never);
  const typeId = type.ok ? type.value.id : 0;
  await saveTypeDraft("TASK", typeId, { name: "V1119 Task", form: [], settings: { ...DEFAULT_TASK_SETTINGS, assignScope: "ANYONE", completion: "NONE" } }, superAdmin as never);
  await publishTypeDraft("TASK", typeId, superAdmin as never);
  const make = async (assigneeId: number, title: string) => {
    const created = await createTask(
      { typeId, title, description: "", priority: "HIGH", assigneeId, due: "2031-01-15T23:59", startsOn: "", related: "", fields: {}, submissionKey: crypto.randomUUID(), files: [], holidayOk: true },
      { id: adminId, name: "V1119 Admin", roles: ["USER", "SUPER_ADMIN"], modules: ALL } as never,
    );
    if (!created.ok) throw new Error(created.message);
    return created.value;
  };
  leafTask = await make(leaf, "V1119 leaf task");
  outsiderTask = await make(outsider, "V1119 outsider task");

  const set = (key: string, value: string, encrypted = false) => upsertSetting({ key, group: "AI", valueType: "STRING", encrypted, storedValue: encrypted ? encryptSecret(value) : value, updatedBy: adminId });
  await set("ai.active_provider", "CLAUDE");
  await set("ai.claude.api_key", "sk-ant-integration-test-key", true);
  await set("ai.claude.model", "claude-fake");
  await set("ai.claude.business_data", "ALLOWED");
  await set("ai.requests_per_minute", "60");
}, 60_000);

afterAll(async () => {
  for (const name of ["ai.active_provider", "ai.claude.api_key", "ai.claude.model", "ai.claude.business_data", "ai.requests_per_minute", "ai.all_modules_chat"]) await clearSetting(name, adminId);
  await getDbPool().end();
});

describe("All modules chat is on by default (D-694)", () => {
  it("an install that never set ai.all_modules_chat offers it; switching it off removes it", async () => {
    expect((await loadChatPolicy({ roles: ["USER"] })).combinedChat).toBe(true);
    await upsertSetting({ key: "ai.all_modules_chat", group: "AI", valueType: "STRING", encrypted: false, storedValue: "OFF", updatedBy: adminId });
    expect((await loadChatPolicy({ roles: ["USER"] })).combinedChat).toBe(false);
    expect(await askAssistant(await person(boss), { conversationId: null, mode: "COMBINED", question: "hi", requestKey: crypto.randomUUID() })).toMatchObject({ ok: false, code: "MODE_DENIED" });
    await clearSetting("ai.all_modules_chat", adminId);
  });
});

describe("team = the whole reporting tree; mine = own; nobody else's (D-695)", () => {
  it("approvals: the boss's team reaches two levels down, never the outsider", async () => {
    const team = text((await call(boss, "approvals_list", { scope: "team", view: "all" })).data);
    expect(team).toContain(leafRequest.number);
    expect(team).not.toContain(outsiderRequest.number);
    const mine = text((await call(boss, "approvals_list", { scope: "mine", view: "all" })).data);
    expect(mine).not.toContain(leafRequest.number);
    const leafOwn = text((await call(leaf, "approvals_list", { scope: "mine", view: "all" })).data);
    expect(leafOwn).toContain(leafRequest.number);
  });
  it("tasks: the same tree; with no reportees, team is the person's own", async () => {
    const team = text((await call(boss, "tasks_list", { scope: "team", view: "all" })).data);
    expect(team).toContain(leafTask.taskNo);
    expect(team).not.toContain(outsiderTask.taskNo);
    const leafTeam = await call(leaf, "tasks_list", { scope: "team", view: "all" });
    expect(text(leafTeam.data)).toContain(leafTask.taskNo);
    expect(text(leafTeam.data)).not.toContain(outsiderTask.taskNo);
    expect(text(leafTeam.data)).toMatch(/own records|only/i);
  });
  it("one record by number only when the person may see it; links point into the app", async () => {
    const seen = await call(leaf, "approval_request", { number: leafRequest.number });
    expect(seen.evidence?.links[0]?.href).toBe(`/users/requests/${leafRequest.id}`);
    expect(text(seen.data)).toContain("V1119 Approver"); // its levels
    // The request page's own rule: a manager higher up who isn't a participant can't open it (TD-143).
    expect((await call(boss, "approval_request", { number: leafRequest.number })).evidence).toBeNull();
    const task = await call(leaf, "task_detail", { number: leafTask.taskNo });
    expect(task.evidence?.links[0]?.href).toBe(`/users/tasks/${leafTask.id}`);
    const refused = await call(outsider, "approval_request", { number: leafRequest.number });
    expect(refused.evidence).toBeNull();
    expect(text(refused.data)).not.toContain("laptop");
    expect((await call(outsider, "task_detail", { number: leafTask.taskNo })).evidence).toBeNull();
  });
});

describe("module access is enforced when the tool runs (D-695)", () => {
  it("a module the person can't open is refused, not read", async () => {
    for (const [name, args] of [["tickets_list", { scope: "mine" }], ["tasks_list", { scope: "mine" }], ["meetings_list", { scope: "mine" }]] as const) {
      const out = await call(narrow, name, args, ["APPROVAL"]);
      expect(out.evidence, name).toBeNull();
      expect(out.error, name).toMatch(/not available|isn't available|can't|no access/i);
    }
  });
  it("the overview reads only what the person can open and names the rest", async () => {
    const out = await call(narrow, "my_workspace_overview", { scope: "mine" }, ["APPROVAL"]);
    const data = out.data as { sections: Record<string, unknown>; notAvailableToThisPerson: string[] };
    expect(Object.keys(data.sections)).toContain("Approvals");
    expect(Object.keys(data.sections)).not.toContain("Tasks");
    expect(data.notAvailableToThisPerson).toEqual(expect.arrayContaining(["Tasks", "Tickets", "Meetings"]));
    expect(out.evidence?.modules).toContain("Approvals");
  });
  it("rows are capped and say so", async () => {
    const out = await call(boss, "approvals_list", { scope: "team", view: "all", limit: 1 });
    const data = out.data as { total: number; returned: number; truncated?: boolean };
    expect(data.returned).toBeLessThanOrEqual(1);
    if (data.total > 1) expect(data.truncated).toBe(true);
  });
});

describe("every tool runs for a person with every module (no error, evidence with modules)", () => {
  it("mine and team", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["my_workspace_overview", { scope: "mine" }],
      ["my_workspace_overview", { scope: "team" }],
      ["approvals_list", { scope: "waiting_for_me" }],
      ["approvals_list", { scope: "team", view: "overdue", priority: "High" }],
      ["approvals_summary", { scope: "team", group_by: "department", period: "this_month" }],
      ["approvals_summary", { scope: "mine", group_by: "status" }],
      ["tasks_list", { scope: "team", view: "due_week", priority: "HIGH" }],
      ["projects_list", { scope: "team" }],
      ["project_summary", { project: "No such project" }],
      ["tickets_list", { scope: "team", view: "open" }],
      ["tickets_list", { scope: "assigned" }],
      ["ticket_detail", { number: "IT-2026-000001" }],
      ["meetings_list", { scope: "team", when: "upcoming" }],
      ["meetings_list", { scope: "mine", when: "past" }],
      ["meeting_action_items", { scope: "team", status: "overdue" }],
      ["meeting_detail", { number: "MTG-2026-000001" }],
      ["information_inbox", {}],
      ["calendar_events", { scope: "team" }],
      ["overdue_items", { scope: "team" }],
      ["collaborating_items", {}],
      ["analytics_metric", { metrics: ["raised", "x_tasks_open", "k_open_now", "m_scheduled", "x_info_published"], scope: "team", period: "this_month" }],
      ["analytics_metric", { metrics: ["raised", "approved"], scope: "team", group_by: "department" }],
    ];
    for (const [name, args] of calls) {
      const out = await call(boss, name, args);
      const refusedByDesign = ["project_summary", "ticket_detail", "meeting_detail"].includes(name);
      if (refusedByDesign) {
        expect(out.error, name).toMatch(/No |not found|isn't|can't/i);
        continue;
      }
      expect(out.error, `${name}: ${out.error}`).toBeUndefined();
      expect(out.evidence, name).not.toBeNull();
      expect(out.evidence!.modules!.length, name).toBeGreaterThan(0);
      expect(text(out.data), name).not.toMatch(/couldn't be read just now/);
    }
  }, 120_000);
});

describe("a cross-module question through the provider (D-698)", () => {
  it("asks for several lookups in one round, saves evidence with modules, links and checked figures", async () => {
    const bodies: { tools?: { name: string }[]; system?: string; messages: { content: unknown }[] }[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const last = body.messages[body.messages.length - 1];
      if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") {
        return json({ model: "claude-fake", content: [{ type: "text", text: `### Approvals\n[${leafRequest.number}](/users/requests/${leafRequest.id}) is open.\n### Tasks\n${leafTask.taskNo} is open.` }], usage: { input_tokens: 20, output_tokens: 10 } });
      }
      return json({
        model: "claude-fake",
        content: [
          { type: "tool_use", id: "t1", name: "my_workspace_overview", input: { scope: "team" } },
          { type: "tool_use", id: "t2", name: "tasks_list", input: { scope: "team", view: "open" } },
          { type: "tool_use", id: "t3", name: "approvals_list", input: { scope: "team", view: "open" } },
        ],
        usage: { input_tokens: 15, output_tokens: 5 },
      });
    });
    const result = await askAssistant(await person(boss), { conversationId: null, mode: "COMBINED", question: "Give me my team's open items across everything", requestKey: crypto.randomUUID(), fetchImpl });
    if (!result.ok) throw new Error(result.message);
    expect(bodies[0]!.tools!.map((tool) => tool.name)).toEqual(expect.arrayContaining(["my_workspace_overview", "tasks_list", "tickets_list", "analytics_metric"]));
    expect(bodies[0]!.system).toContain("ALL MODULES chat");
    // All three results came back together, in the order asked.
    const replies = bodies[1]!.messages.at(-1)!.content as { tool_use_id: string }[];
    expect(replies.map((reply) => reply.tool_use_id)).toEqual(["t1", "t2", "t3"]);
    const messages = await listMessages(boss, result.conversationId);
    const answer = messages.at(-1)!;
    expect(answer.evidence.map((item) => item.tool)).toEqual(["my_workspace_overview", "tasks_list", "approvals_list"]);
    expect(answer.evidence.flatMap((item) => item.modules ?? [])).toEqual(expect.arrayContaining(["Approvals", "Tasks"]));
    expect(answer.evidence.flatMap((item) => item.links).some((link) => link.href === `/users/requests/${leafRequest.id}`)).toBe(true);
    expect(answer.content).toContain(`/users/requests/${leafRequest.id}`);
    expect(answer.unverified).toEqual([]); // record numbers are not figures
    expect(text(answer.evidence.map((item) => item.result))).not.toContain(outsiderRequest.number);
  }, 60_000);
});
