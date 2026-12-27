import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { encryptSecret } from "@/lib/security/encryption";
import * as work from "@/server/work/service";
import * as fieldsService from "@/server/work/fields-service";
import * as automations from "@/server/work/automations";
import { checkSalesforceRule, runSalesforceRules } from "@/server/work/salesforce-engine";
import { clearPanelCacheForTests, recordPanelFor } from "@/server/work/salesforce-rules";
import { clearRuleDescribeCache } from "@/server/salesforce/rules-describe";
import { findRule, listRuns } from "@/lib/db/repositories/automations.repository";
import * as sfRepo from "@/lib/db/repositories/salesforce-rules.repository";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import { listSections } from "@/lib/db/repositories/work.repository";
import { NEW_SALESFORCE_TRIGGER, type SalesforceTrigger } from "@/server/salesforce/rules-soql";
import type { RuleDefinition } from "@/server/work/automation-rules";
import type { ModuleCode } from "@/server/modules/modules";
import { createUser } from "./helpers";
import { demoOrder, executiveId, FAKE_INSTANCE, FakeOrg, ORDER_OBJECT, orderId } from "../helpers/fake-salesforce";

// v1.130.0 (D-822..D-828) through the services, against a made-up Salesforce
// org (tests/helpers/fake-salesforce.ts as a stubbed fetch; never the real
// Salesforce): who may build a Salesforce rule; publish checks against the
// live describe (secrets refused); a check makes exactly one task per record
// per rule, mapped from the record (title, description, due, priority,
// section, custom field, assignee by Owner email or Executive code, fallback +
// "Assignee not matched"); re-checks and concurrent checks never duplicate;
// a changed record gets one comment; only-new; the Super Admin switch;
// errors back off and show; the run history; the task's Salesforce panel.
// Nothing is ever written to Salesforce: the fake answers GETs only.
const tag = Date.now().toString(36);
const ALL: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT"];
const who = (id: number, roles: string[] = ["USER"]) => ({ id, name: `P${id}`, roles, modules: ALL, sessionId: "v1130", ipAddress: null });
const db = () => getDbPool();
const setting = (key: string, value: string, group = "FEATURES") =>
  db().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES (?, ?, 'STRING', FALSE, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [key, group, value]);
const org = new FakeOrg();
let owner: number;
let editor: number;
let outsider: number;
let admin: number;
let matchedByEmail: number;
let matchedByCode: number;
let fallback: number;
let projectId: number;
let sectionLater: number;
let amountField: number;
let ruleCount = 0;

const sfDef = (patch: Partial<SalesforceTrigger> = {}): RuleDefinition => ({
  trigger: {
    type: "SALESFORCE_RECORD",
    salesforce: { ...NEW_SALESFORCE_TRIGGER, object: ORDER_OBJECT, conditions: [{ field: "Stage__c", op: "EQ", value: "Approved" }], onlyNew: false, title: "Deliver {{Name}}", description: "Amount {{Amount__c}}, delivery {{Delivery_Date__c}}", ...patch },
  },
  steps: [],
  paths: [],
  otherwise: [],
});
const makeRule = async (def: RuleDefinition, as = owner, publish = true) => {
  const created = await automations.createRule(projectId, who(as));
  if (!created.ok) throw new Error(created.message);
  const rule = (await findRule(created.value.id))!;
  const saved = await automations.saveRule(rule.id, { name: `SF rule ${(ruleCount += 1)}`, draft: def, rowVersion: rule.rowVersion }, who(as));
  if (!saved.ok) throw new Error(saved.message);
  if (publish) {
    const published = await automations.publishRule(rule.id, who(as));
    if (!published.ok) throw new Error(`${published.message} ${JSON.stringify(published.problems ?? [])}`);
  }
  return rule.id;
};
const live = async (id: number) => (await findRule(id))!;
const linkedTasks = async (ruleId: number) => {
  const [rows] = await db().query<RowDataPacket[]>("SELECT record_id, task_id, assignee_matched FROM salesforce_rule_links WHERE automation_id = ? ORDER BY record_id", [ruleId]);
  return rows.map((row) => ({ recordId: String(row.record_id), taskId: row.task_id === null ? null : Number(row.task_id), matched: Boolean(row.assignee_matched) }));
};
const disableAll = () => db().query("UPDATE project_automations SET enabled = FALSE WHERE trigger_type = 'SALESFORCE_RECORD'");

beforeAll(async () => {
  await setting("features.pm_automations", "ON");
  await setting("features.pm_planning", "ON");
  await setting("ai.salesforce.rules", "ON", "AI_DATA");
  await db().query("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await db().query("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'integration@example.test' WHERE id = 1", [FAKE_INSTANCE, encryptSecret("fake-access-token")]);
  owner = await createUser({ name: `SF owner ${tag}` });
  editor = await createUser({ name: `SF editor ${tag}` });
  outsider = await createUser({ name: `SF outsider ${tag}` });
  admin = await createUser({ name: `SF admin ${tag}`, roles: ["USER", "IT_ADMIN"] });
  matchedByEmail = await createUser({ name: `SF email match ${tag}` });
  matchedByCode = await createUser({ name: `SF code match ${tag}` });
  fallback = await createUser({ name: `SF fallback ${tag}` });
  await db().query("UPDATE users SET email = ? WHERE id = ?", [`demo.owner.${tag}@example.test`, matchedByEmail]);
  await db().query("UPDATE users SET login_id = ? WHERE id = ?", [`EMPDEMO${tag}`.toUpperCase(), matchedByCode]);
  const created = await work.createProject({ name: `SF rules ${tag}`, description: "", color: "blue", privacy: "PRIVATE", departmentId: null, defaultAccessRole: "EDITOR", defaultView: "LIST", startOn: "", dueOn: "" }, who(owner));
  if (!created.ok) throw new Error(created.message);
  projectId = created.value.id;
  expect((await work.setMember(projectId, { type: "USER", id: editor }, "EDITOR", who(owner))).ok).toBe(true);
  const section = await work.addSection(projectId, "Salesforce orders", null, who(owner));
  if (!section.ok) throw new Error(section.message);
  sectionLater = (await listSections(projectId)).find((item) => item.name === "Salesforce orders")!.id;
  const field = await fieldsService.createField(projectId, { name: "Order amount", type: "NUMBER" }, who(owner));
  if (!field.ok) throw new Error(field.message);
  amountField = field.value.id;
});
beforeEach(() => {
  vi.stubGlobal("fetch", org.fetch);
  org.orders = [];
  org.received = [];
  org.failAlways = null;
  org.failNext = null;
  clearRuleDescribeCache();
  clearPanelCacheForTests();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await disableAll();
});
afterAll(async () => {
  await db().query("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
  await db().query("DELETE FROM system_settings WHERE setting_key IN ('features.pm_automations', 'features.pm_planning', 'ai.salesforce.rules')");
});

describe("who builds a Salesforce rule", () => {
  it("owners and admins; editors (who build other rules) and outsiders can't; the reads are gated too", async () => {
    const created = await automations.createRule(projectId, who(editor));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const rule = (await findRule(created.value.id))!;
    expect(await automations.saveRule(rule.id, { name: "by editor", draft: sfDef(), rowVersion: rule.rowVersion }, who(editor))).toMatchObject({ ok: false, message: "Only the project's owners (or an admin) build Salesforce rules." });
    expect(await automations.salesforceObjects(rule.id, "", who(editor))).toMatchObject({ ok: false });
    expect(await automations.salesforceObjects(rule.id, "", who(outsider))).toMatchObject({ ok: false, message: "Not found." });
    const objects = await automations.salesforceObjects(rule.id, "demo", who(owner));
    expect(objects.ok && objects.value.map((item) => item.name)).toEqual([ORDER_OBJECT, "Demo_Static__c"]); // no Share tables
    // An admin (not a member) counts as an owner.
    expect((await automations.saveRule(rule.id, { name: "by admin", draft: sfDef(), rowVersion: rule.rowVersion }, who(admin, ["USER", "IT_ADMIN"]))).ok).toBe(true);
    // Once it is a Salesforce rule, an editor can't change, switch, duplicate or take it over.
    expect(await automations.setRuleEnabled(rule.id, false, who(editor))).toMatchObject({ ok: false, message: "Only the project's owners (or an admin) build Salesforce rules." });
    expect(await automations.becomeOwner(rule.id, who(editor))).toMatchObject({ ok: false });
    expect((await automations.deleteRule(rule.id, who(owner))).ok).toBe(true);
  });
  it("the describe never offers secrets; publish refuses a secret placeholder and an object without a change time", async () => {
    const id = await makeRule(sfDef({ title: "{{Password__c}}" }), owner, false);
    const described = await automations.salesforceDescribe(id, ORDER_OBJECT, who(owner));
    expect(described.ok).toBe(true);
    if (described.ok) {
      expect(described.value.fields.map((field) => field.name)).not.toContain("Password__c");
      expect(described.value.fields.map((field) => field.name)).not.toContain("PAN_Number__c");
    }
    expect(await automations.publishRule(id, who(owner))).toMatchObject({ ok: false, message: expect.stringContaining("{{Password__c}} isn't a readable field") });
    const rule = await live(id);
    await automations.saveRule(id, { name: rule.name, draft: sfDef({ object: "Demo_Static__c", conditions: [], title: "x" }), rowVersion: rule.rowVersion }, who(owner));
    expect(await automations.publishRule(id, who(owner))).toMatchObject({ ok: false, message: expect.stringContaining("no last-modified time") });
    expect(org.received.join(" ")).not.toMatch(/Password__c|PAN_Number__c/);
  });
  it("the Super Admin switch and the connection", async () => {
    const id = await makeRule(sfDef(), owner, false);
    await setting("ai.salesforce.rules", "OFF", "AI_DATA");
    expect(await automations.publishRule(id, who(owner))).toMatchObject({ ok: false, message: "Salesforce rules are switched off by the Super Admin." });
    expect(await runSalesforceRules()).toEqual({ salesforceChecks: 0, salesforceTasks: 0 });
    await setting("ai.salesforce.rules", "ON", "AI_DATA");
    await db().query("UPDATE ai_salesforce_connection SET status = 'NEEDS_REAUTH' WHERE id = 1");
    expect(await automations.publishRule(id, who(owner))).toMatchObject({ ok: false, message: "Salesforce isn't connected. Ask the Super Admin to connect it." });
    await db().query("UPDATE ai_salesforce_connection SET status = 'CONNECTED' WHERE id = 1");
    expect((await automations.publishRule(id, who(owner))).ok).toBe(true);
  });
});

describe("a check makes exactly one task per record per rule", () => {
  it("maps the record into the task; assignee by Owner email, Executive code, else the fallback flagged", async () => {
    org.orders = [
      demoOrder(1, { Owner: { Email: `demo.owner.${tag}@example.test`, Name: "Demo Owner" } }),
      demoOrder(2, { Stage__c: "Urgent", Owner: { Email: "nobody@example.test", Name: "Nobody" }, Executive__c: executiveId(1), Executive__r: { Name: `EMPDEMO${tag}`.toUpperCase(), Email_Address__c: null, Employee_Code__c: null } }),
      demoOrder(3, { Stage__c: "New" }), // doesn't match
      demoOrder(4, { Owner: { Email: "nobody@example.test", Name: "Nobody" }, Delivery_Date__c: null }),
    ];
    org.orders[1]!.Stage__c = "Approved";
    const id = await makeRule(
      sfDef({
        conditions: [{ field: "Stage__c", op: "EQ", value: "Approved" }],
        dueField: "Delivery_Date__c",
        dueDays: 2,
        priorityField: "Name",
        priorityMap: [{ value: "DEMO-ORD-002", priority: "HIGH" }],
        priorityDefault: "ELEVATED",
        sectionId: sectionLater,
        fieldMap: [{ fieldId: amountField, sfField: "Amount__c" }],
        assigneeField: "Executive__c",
        fallbackUserId: fallback,
        panelFields: ["Name", "Amount__c", "Stage__c"],
      }),
    );
    // Executive first; order 1 has no executive → falls back (the Owner isn't the chosen field).
    const result = await checkSalesforceRule(await live(id));
    expect(result).toMatchObject({ ok: true, found: 3, created: 3 });
    const links = await linkedTasks(id);
    expect(links.map((link) => link.recordId)).toEqual([orderId(1), orderId(2), orderId(4)]);
    const two = (await findTask(links[1]!.taskId!))!;
    expect(two.title).toBe("Deliver DEMO-ORD-002");
    expect(two.assigneeId).toBe(matchedByCode);
    expect(two.priority).toBe("HIGH");
    expect(two.description).toContain("Amount 2,000, delivery 15 Jan 2027");
    expect(two.description).toContain(`From Salesforce: ${ORDER_OBJECT} ${orderId(2)}`);
    expect(links[1]!.matched).toBe(true);
    const four = (await findTask(links[2]!.taskId!))!;
    expect(four.assigneeId).toBe(fallback);
    expect(four.priority).toBe("ELEVATED");
    expect(links[2]!.matched).toBe(false);
    const [comments] = await db().query<RowDataPacket[]>("SELECT body FROM task_comments WHERE task_id = ?", [four.id]);
    expect(comments.map((row) => String(row.body)).join(" ")).toContain("Assignee not matched");
    const [placed] = await db().query<RowDataPacket[]>("SELECT section_id FROM task_projects WHERE task_id = ? AND project_id = ?", [two.id, projectId]);
    expect(Number(placed[0]!.section_id)).toBe(sectionLater);
    const [values] = await db().query<RowDataPacket[]>("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?", [two.id, amountField]);
    expect(Number(values[0]?.value)).toBe(2000);
    // The run history: one run per record, its task, no record values beyond the Id.
    const runs = await listRuns(id);
    expect(runs.filter((run) => run.status === "SUCCEEDED")).toHaveLength(3);
    expect(runs.find((run) => run.taskId === two.id)!.steps[0]!.label).toBe(`Created ${two.taskNo} from Salesforce ${ORDER_OBJECT} ${orderId(2)}`);
    expect(JSON.stringify(runs)).not.toContain("2,000");
    // Never a secret field in any query; always read-only (the fake answers GETs only).
    expect(org.received.join(" ")).not.toMatch(/Password__c|PAN_Number__c/);
    expect(org.received.every((soql) => soql.startsWith("SELECT"))).toBe(true);
  });
  it("by the Owner's email; checking again (or after a restart of the cursor) makes nothing new", async () => {
    org.orders = [demoOrder(11, { Owner: { Email: `DEMO.OWNER.${tag}@example.test`, Name: "Demo Owner" } })];
    const id = await makeRule(sfDef({ assigneeField: "OwnerId" }));
    expect((await checkSalesforceRule(await live(id))).created).toBe(1);
    expect((await findTask((await linkedTasks(id))[0]!.taskId!))!.assigneeId).toBe(matchedByEmail);
    expect((await checkSalesforceRule(await live(id), { ignoreLease: true })).created).toBe(0);
    await db().query("UPDATE salesforce_rule_state SET cursor_stamp = NULL, cursor_id = NULL WHERE automation_id = ?", [id]);
    expect(await checkSalesforceRule(await live(id), { ignoreLease: true })).toMatchObject({ found: 1, created: 0 });
    expect(await linkedTasks(id)).toHaveLength(1);
  });
  it("two checks at the same time never make two tasks for a record", async () => {
    org.orders = Array.from({ length: 6 }, (_, index) => demoOrder(20 + index));
    const id = await makeRule(sfDef());
    const rule = await live(id);
    const results = await Promise.all([checkSalesforceRule(rule, { ignoreLease: true }), checkSalesforceRule(rule, { ignoreLease: true }), checkSalesforceRule(rule, { ignoreLease: true })]);
    expect(results.reduce((sum, result) => sum + result.created, 0)).toBe(6);
    const links = await linkedTasks(id);
    expect(links).toHaveLength(6);
    expect(new Set(links.map((link) => link.taskId)).size).toBe(6);
    const [tasks] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM tasks WHERE description LIKE ? AND deleted_at IS NULL", [`%(rule “${rule.name}”)%`]);
    expect(Number(tasks[0]!.n)).toBe(6);
  });
  it("the claim itself: one winner; a stale claim (10 minutes, no task) is taken again, a fresh one is not", async () => {
    const id = await makeRule(sfDef(), owner, false);
    const claims = await Promise.all(Array.from({ length: 5 }, () => sfRepo.claimRecord(id, ORDER_OBJECT, orderId(90), null)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await sfRepo.claimRecord(id, ORDER_OBJECT, orderId(90), null)).toBe(false);
    await db().query("UPDATE salesforce_rule_links SET claimed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 11 MINUTE) WHERE automation_id = ?", [id]);
    expect(await sfRepo.claimRecord(id, ORDER_OBJECT, orderId(90), null)).toBe(true);
  });
  it("only records changed after the rule is published, when asked", async () => {
    org.orders = [demoOrder(30, { SystemModstamp: "2020-01-01T00:00:00.000+0000" }), demoOrder(31, { SystemModstamp: "2099-01-01T00:00:00.000+0000" })];
    const id = await makeRule(sfDef({ onlyNew: true }));
    expect(await checkSalesforceRule(await live(id))).toMatchObject({ found: 1, created: 1 });
    expect((await linkedTasks(id)).map((link) => link.recordId)).toEqual([orderId(31)]);
  });
  it("a linked record that changes and still matches: one comment per change (when asked)", async () => {
    org.orders = [demoOrder(40)];
    const id = await makeRule(sfDef({ onChange: "COMMENT" }));
    await checkSalesforceRule(await live(id));
    const taskId = (await linkedTasks(id))[0]!.taskId!;
    org.orders[0]!.SystemModstamp = "2026-12-27T10:00:00.000+0000";
    await checkSalesforceRule(await live(id), { ignoreLease: true });
    await db().query("UPDATE salesforce_rule_state SET cursor_stamp = NULL, cursor_id = NULL WHERE automation_id = ?", [id]);
    await checkSalesforceRule(await live(id), { ignoreLease: true }); // seen again, same change: no second comment
    const [comments] = await db().query<RowDataPacket[]>("SELECT body FROM task_comments WHERE task_id = ? AND body LIKE '%was changed and still matches%'", [taskId]);
    expect(comments).toHaveLength(1);
  });
});

describe("errors, back-off and the job runner", () => {
  it("a Salesforce error backs off, shows in the state and once in the run history; then recovers", async () => {
    org.orders = [demoOrder(50)];
    const id = await makeRule(sfDef());
    org.failAlways = { status: 403, body: [{ errorCode: "REQUEST_LIMIT_EXCEEDED", message: "limit" }] };
    clearRuleDescribeCache();
    const now = new Date();
    const failed = await checkSalesforceRule(await live(id), { now });
    expect(failed).toMatchObject({ ok: false, error: "Salesforce's API limit for today was reached." });
    let state = (await sfRepo.findState(id))!;
    expect(state.failures).toBe(1);
    expect(state.lastError).toBe("Salesforce's API limit for today was reached.");
    expect(state.backoffUntil!.getTime()).toBeGreaterThan(now.getTime() + 4 * 60_000);
    await checkSalesforceRule(await live(id), { now, ignoreLease: true });
    expect((await sfRepo.findState(id))!.failures).toBe(2);
    expect((await listRuns(id)).filter((run) => run.triggerLabel === "Salesforce check")).toHaveLength(1);
    // The job runner leaves it alone while it backs off.
    org.failAlways = null;
    const pass = await runSalesforceRules(new Date(now.getTime() + 60_000));
    expect((await linkedTasks(id))).toHaveLength(0);
    expect(pass.salesforceTasks).toBe(0);
    // Later it recovers.
    await db().query("UPDATE salesforce_rule_state SET backoff_until = NULL, next_at = UTC_TIMESTAMP(3) WHERE automation_id = ?", [id]);
    await runSalesforceRules(new Date(Date.now() + 1000));
    state = (await sfRepo.findState(id))!;
    expect(state.failures).toBe(0);
    expect(state.lastError).toBeNull();
    expect(await linkedTasks(id)).toHaveLength(1);
  });
  it("the job runner checks a due rule once (its lease) and waits for its interval", async () => {
    org.orders = [demoOrder(60)];
    const id = await makeRule(sfDef({ everyMinutes: 30 }));
    const now = new Date(Date.now() + 1000);
    await runSalesforceRules(now);
    const state = (await sfRepo.findState(id))!;
    expect(state.lastCreated).toBe(1);
    expect(Math.round((state.nextAt!.getTime() - now.getTime()) / 60_000)).toBe(30);
    org.orders.push(demoOrder(61));
    await runSalesforceRules(new Date(now.getTime() + 5 * 60_000));
    expect(await linkedTasks(id)).toHaveLength(1); // not due yet
    expect(await sfRepo.leaseCheck(id, new Date(now.getTime() + 31 * 60_000), 60_000)).toBe(true);
    expect(await sfRepo.leaseCheck(id, new Date(now.getTime() + 31 * 60_000), 60_000)).toBe(false); // already leased
  });
  it("Check now: the owner checks straight away, at most once a minute; an editor can't; nothing new the second time", async () => {
    org.orders = [demoOrder(75)];
    const id = await makeRule(sfDef());
    expect(await automations.salesforceCheckNow(id, who(editor))).toMatchObject({ ok: false, message: "Only the project's owners (or an admin) build Salesforce rules." });
    expect(await automations.salesforceCheckNow(id, who(owner))).toMatchObject({ ok: true, message: "Checked: 1 record read, 1 new task." });
    expect(await automations.salesforceCheckNow(id, who(owner))).toMatchObject({ ok: false, message: "It was checked less than a minute ago. Try again shortly." });
    await db().query("UPDATE salesforce_rule_state SET checked_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE), cursor_stamp = NULL, cursor_id = NULL WHERE automation_id = ?", [id]);
    expect(await automations.salesforceCheckNow(id, who(owner))).toMatchObject({ ok: true, message: "Checked: 1 record read, 0 new tasks." });
    const [audit] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'PROJECT_AUTOMATION_SF_CHECK_NOW' AND entity_id = ?", [String(id)]);
    expect(Number(audit[0]!.n)).toBe(2);
  });
  it("a switched-off rule is never checked", async () => {
    org.orders = [demoOrder(70)];
    const id = await makeRule(sfDef());
    expect((await automations.setRuleEnabled(id, false, who(owner))).ok).toBe(true);
    await runSalesforceRules(new Date(Date.now() + 1000));
    expect(await linkedTasks(id)).toHaveLength(0);
  });
});

describe("the linked task's Salesforce panel", () => {
  it("the chosen fields, read live; never a secret; Open in Salesforce; the switch", async () => {
    org.orders = [demoOrder(80)];
    const id = await makeRule(sfDef({ panelFields: ["Name", "Amount__c", "Delivery_Date__c"] }));
    await checkSalesforceRule(await live(id));
    const taskId = (await linkedTasks(id))[0]!.taskId!;
    const panel = (await recordPanelFor(taskId))!;
    expect(panel).toMatchObject({ object: ORDER_OBJECT, objectLabel: "Demo Order", recordId: orderId(80), url: `${FAKE_INSTANCE}/lightning/r/${ORDER_OBJECT}/${orderId(80)}/view`, assigneeMatched: true, note: null });
    expect(panel.rows).toEqual([
      { label: "Order Number", value: "DEMO-ORD-080" },
      { label: "Amount", value: "80,000" },
      { label: "Delivery Date", value: "15 Jan 2027" },
    ]);
    expect(org.received.at(-1)).toBe(`SELECT Name, Amount__c, Delivery_Date__c FROM ${ORDER_OBJECT} WHERE Id = '${orderId(80)}' WITH USER_MODE LIMIT 1`);
    await setting("ai.salesforce.rules", "OFF", "AI_DATA");
    expect((await recordPanelFor(taskId))!).toMatchObject({ rows: [], note: "Salesforce rules are switched off by the Super Admin." });
    await setting("ai.salesforce.rules", "ON", "AI_DATA");
    // A task no rule made has no panel.
    const plain = await work.quickAddTask({ title: `Plain ${tag}`, projectId, sectionId: null, parentId: null, assigneeId: null, dueDay: "", mySectionId: null }, who(owner));
    expect(plain.ok && (await recordPanelFor(plain.value.id))).toBeNull();
  });
});
