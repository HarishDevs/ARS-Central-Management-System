import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createUser } from "./helpers";

// v1.108.0 (D-620..D-628; governance D-432 §4.1): the Report Centre on real
// MySQL, every entry point called directly (no UI):
//  - migration M2 applied (Quarterly / Financial year, month_of_year);
//  - each new register report = its module's own exporter (no second figure);
//  - "My team" = the whole reporting line (D-538) through report runs, the
//    background export and the scheduled run, with forged scopes;
//  - a schedule runs with the OWNER's permissions at run time (a changed line,
//    a lost role);
//  - the unified history; saved reports (edit, duplicate, delete) stay the owner's.
//
//   itTop (IT) ← mid ← leaf ;  outsider (nobody's report) ;  plain (USER, no reports)
const sent = vi.hoisted(() => ({ mails: [] as { to: string; attachments?: { filename: string; content: string | Uint8Array }[] }[] }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/integrations/email/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/integrations/email/send")>()),
  sendEmail: async (_config: unknown, message: { to: string; attachments?: { filename: string; content: string | Uint8Array }[] }) => {
    sent.mails.push(message);
    return { ok: true, id: `test-${sent.mails.length}` };
  },
}));

const db = () => getDbPool();
const tag = `R8${Date.now().toString(36).toUpperCase()}`;
const ids = { itTop: 0, mid: 0, leaf: 0, outsider: 0, plain: 0, taskVersion: 0, typeId: 0 };
const IT = ["USER", "IT_ADMIN"] as const;
const viewer = (id: number, roles: readonly string[] = IT) => ({ id, roles: [...roles] });
const files: string[] = [];
const scheduleIds: number[] = [];
const exportIds: number[] = [];

beforeAll(async () => {
  ids.itTop = await createUser({ name: `${tag} Top`, roles: ["USER", "IT_ADMIN"] });
  ids.mid = await createUser({ name: `${tag} Mid`, managerId: ids.itTop });
  ids.leaf = await createUser({ name: `${tag} Leaf`, managerId: ids.mid });
  ids.outsider = await createUser({ name: `${tag} Outsider` });
  ids.plain = await createUser({ name: `${tag} Plain` });
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('TASK', ?, ?, TRUE, ?)", [`${tag}_T`, `${tag} type`, ids.itTop]);
  ids.typeId = type.insertId;
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [ids.typeId, ids.itTop]);
  ids.taskVersion = version.insertId;
  let seq = 0;
  const task = async (assignee: number, title: string, deleted = false) => {
    seq += 1;
    await db().query(
      `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, deleted_at) VALUES (?, ?, ?, 'NORMAL', 'OPEN', ?, ?, ?, UTC_TIMESTAMP() + INTERVAL 1 DAY, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL 1 HOUR, ${deleted ? "UTC_TIMESTAMP()" : "NULL"})`,
      [`TSK-${tag}-${seq}`.slice(0, 30), ids.taskVersion, title, ids.itTop, assignee, ids.itTop],
    );
  };
  await task(ids.itTop, `${tag} top task`);
  await task(ids.mid, `${tag} mid task`);
  await task(ids.leaf, `${tag} leaf task`);
  await task(ids.leaf, `${tag} leaf binned`, true);
  await task(ids.outsider, `${tag} outsider task`);
});

afterAll(async () => {
  const { exportDir } = await import("@/server/reports/background");
  for (const file of files) await fs.rm(path.join(exportDir(), file), { force: true }).catch(() => undefined);
  if (exportIds.length) await db().query("DELETE FROM export_jobs WHERE id IN (?)", [exportIds]);
  if (scheduleIds.length) {
    await db().query("DELETE FROM report_runs WHERE schedule_id IN (?)", [scheduleIds]);
    await db().query("DELETE FROM report_schedules WHERE id IN (?)", [scheduleIds]);
  }
  await db().query("DELETE FROM analytics_views WHERE user_id = ?", [ids.itTop]);
  await db().query("DELETE FROM tasks WHERE task_no LIKE ?", [`TSK-${tag}-%`]);
  await db().query("DELETE FROM module_type_versions WHERE type_id = ?", [ids.typeId]);
  await db().query("DELETE FROM module_types WHERE id = ?", [ids.typeId]);
});

const titlesOf = (rows: (string | number | null)[][]) => rows.map((row) => String(row[1])).filter((title) => title.startsWith(tag)).sort();

describe("migration M2 (D-625)", () => {
  it("adds Quarterly and Yearly at the end of the ENUM and month_of_year; old values unchanged", async () => {
    const [[column]] = await db().query<RowDataPacket[]>("SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report_schedules' AND COLUMN_NAME = 'frequency'");
    expect(String(column!.t)).toBe("enum('DAILY','WEEKLY','MONTHLY','QUARTERLY','YEARLY')");
    const [[month]] = await db().query<RowDataPacket[]>("SELECT IS_NULLABLE AS n, DATA_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report_schedules' AND COLUMN_NAME = 'month_of_year'");
    expect(month).toMatchObject({ n: "YES", t: "tinyint" });
    const [[applied]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM schema_migrations WHERE filename = '202612031000_report_schedule_frequencies.sql'");
    expect(Number(applied!.n)).toBe(1);
  });
});

describe("register reports = the module's own exporter (D-623)", () => {
  it("every new key gives exactly the exporter's columns and rows (Whole organisation)", async () => {
    const { runReport, cleanQuery } = await import("@/server/reports/run");
    const { REGISTER_REPORT_KEYS } = await import("@/server/reports/register-reports");
    const { MODULE_EXPORTERS } = await import("@/server/analytics/modules/exporters");
    const { REPORT } = await import("@/server/reports/catalogue");
    const kinds: Record<string, [string, string, string]> = {
      approval_register: ["approvals", "register", "register"],
      task_analytics_register: ["tasks", "register", "register"],
      information_item_register: ["information", "register", "register"],
      information_recipients: ["information", "recipients", "ack"],
      information_deliveries: ["information", "deliveries", "delivery"],
      meeting_register: ["meetings", "register", "register"],
      meeting_actions: ["meetings", "actions", "actions"],
      people_register: ["people", "register", "register"],
      sla_breaches: ["sla", "breaches", "register"],
      dq_issues: ["quality", "issues", "issues"],
      attention_register: ["executive", "attention", "attention"],
    };
    expect(REGISTER_REPORT_KEYS.sort()).toEqual(Object.keys(kinds).sort());
    for (const key of REGISTER_REPORT_KEYS) {
      const [module, kind, tab] = kinds[key]!;
      const ran = await runReport(key, cleanQuery({ scope: "ORGANISATION", period: "30d" }), viewer(ids.itTop));
      expect(ran, key).not.toBeNull();
      const exporter = MODULE_EXPORTERS[module as keyof typeof MODULE_EXPORTERS]!;
      const built = await exporter.build(viewer(ids.itTop), { scope: "ORGANISATION", period: "30d", from: ran!.filter.period.from, to: ran!.filter.period.to, tab }, kind);
      expect(ran!.result.columns, key).toEqual(built.columns);
      expect(ran!.result.rows, key).toEqual(built.rows);
      expect(ran!.result.scopeLabel, key).toBe(built.scopeLabel);
      expect(REPORT[key]!.module, key).toBe(module);
    }
  });

  it("existing report keys and their results are unchanged by the column machinery", async () => {
    const { runReport } = await import("@/server/reports/run");
    const { REPORT } = await import("@/server/reports/catalogue");
    for (const key of ["request_register", "pending_approvals", "task_register", "information_register", "ticket_register", "budget_position"]) expect(REPORT[key], key).toBeDefined();
    const plain = await runReport("task_register", { period: "7d" }, viewer(ids.itTop));
    const original = await REPORT.task_register!.run(plain!.scope, viewer(ids.itTop), plain!.filter, {});
    expect(plain!.result.columns).toEqual(original.columns);
    expect(plain!.result.rows).toEqual(original.rows);
  });

  it("the module's own gate: Data Quality issues are IT only, a register needs its module", async () => {
    const { prepareReport } = await import("@/server/reports/run");
    expect(await prepareReport("dq_issues", {}, viewer(ids.plain, ["USER"]))).toBeNull();
    await db().query("UPDATE users SET module_access = 'APPROVAL' WHERE id = ?", [ids.itTop]);
    try {
      expect(await prepareReport("task_analytics_register", {}, viewer(ids.itTop))).toBeNull();
      expect(await prepareReport("approval_register", {}, viewer(ids.itTop))).not.toBeNull();
    } finally {
      await db().query("UPDATE users SET module_access = 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET' WHERE id = ?", [ids.itTop]);
    }
  });
});

describe("My team = the whole reporting line, on the server (D-538)", () => {
  it("a report run sees the line two levels down, never the outsider or the bin; ORGANISATION sees all", async () => {
    const { runReport, cleanQuery } = await import("@/server/reports/run");
    const team = await runReport("task_analytics_register", cleanQuery({ scope: "TEAM", period: "7d" }), viewer(ids.itTop));
    expect(team!.scope.kind).toBe("TEAM");
    expect(titlesOf(team!.result.rows)).toEqual([`${tag} leaf task`, `${tag} mid task`, `${tag} top task`]);
    const org = await runReport("task_analytics_register", cleanQuery({ scope: "ORGANISATION", period: "7d" }), viewer(ids.itTop));
    expect(titlesOf(org!.result.rows)).toEqual([`${tag} leaf task`, `${tag} mid task`, `${tag} outsider task`, `${tag} top task`]);
  });

  it("a forged scope or a person without Reports is refused; nothing widens", async () => {
    const { prepareReport, runReport, cleanQuery } = await import("@/server/reports/run");
    const { requestExport } = await import("@/server/reports/background");
    // A user (no Reports) asking directly for a background export: refused.
    expect(await requestExport(viewer(ids.mid, ["USER"]), "task_analytics_register", cleanQuery({ scope: "ORGANISATION" }), "csv")).toEqual({ ok: false, message: "Not found." });
    // A forged scope name falls back to one the person has.
    const forged = await runReport("task_analytics_register", cleanQuery({ scope: "EVERYONE", period: "7d" }), viewer(ids.itTop));
    expect(["TEAM", "ORGANISATION", "MINE", "DEPARTMENT", "APPROVALS", "TASKS"]).toContain(forged!.scope.kind);
    // A module filter that names someone outside the line can't reach them in the team view.
    const outside = await runReport("task_analytics_register", cleanQuery({ scope: "TEAM", period: "7d", assignee: String(ids.outsider) }), viewer(ids.itTop));
    expect(titlesOf(outside!.result.rows)).toEqual([]);
    expect(await prepareReport("no_such_report", {}, viewer(ids.itTop))).toBeNull();
  });

  it("the background export (50,000 cap) runs with the line at run time and the column choice", async () => {
    const { requestExport, runExportJob, exportDir } = await import("@/server/reports/background");
    const { cleanQuery } = await import("@/server/reports/run");
    const { exportRowLimit } = await import("@/server/analytics/core/row-limit");
    const { rowCap } = await import("@/server/reports/row-cap");
    expect(exportRowLimit()).toBe(5000);
    expect(rowCap.run(50000, () => exportRowLimit())).toBe(50000);
    const asked = await requestExport(viewer(ids.itTop), "task_analytics_register", cleanQuery({ scope: "TEAM", period: "7d", cols: "title.assignee", group: "assignee" }), "csv");
    expect(asked.ok).toBe(true);
    const id = (asked as { id: number }).id;
    exportIds.push(id);
    // Before it runs, the leaf moves out of the line: the file follows the line now.
    await db().query("UPDATE users SET reporting_manager_id = NULL WHERE id = ?", [ids.leaf]);
    try {
      expect(await runExportJob(id)).toBe("DONE");
    } finally {
      await db().query("UPDATE users SET reporting_manager_id = ? WHERE id = ?", [ids.mid, ids.leaf]);
    }
    const [[job]] = await db().query<RowDataPacket[]>("SELECT file_name FROM export_jobs WHERE id = ?", [id]);
    files.push(String(job!.file_name));
    const csv = await fs.readFile(path.join(exportDir(), String(job!.file_name)), "utf8");
    const lines = csv.trim().split(/\r?\n/);
    expect(lines[0]).toContain("Assignee");
    expect(lines[0]).toContain("Rows");
    expect(csv).toContain(`${tag} Mid`);
    expect(csv).toContain(`${tag} Top`);
    expect(csv).not.toContain(`${tag} Leaf`);
    expect(csv).not.toContain(`${tag} Outsider`);
  });
});

describe("scheduled reports run with the owner's permissions at run time (D-625)", () => {
  it("a quarterly schedule is stored with its timing; a financial-year one with its month", async () => {
    const { createSchedule, listSchedules } = await import("@/server/reports/schedules");
    const quarterly = await createSchedule({ userId: ids.itTop, reportKey: "task_analytics_register", query: { scope: "TEAM", period: "7d" }, format: "csv", frequency: "QUARTERLY", weekday: null, monthDay: 5, hourIst: 8 });
    const yearly = await createSchedule({ userId: ids.itTop, reportKey: "task_analytics_register", query: { scope: "TEAM", period: "7d" }, format: "csv", frequency: "YEARLY", weekday: null, monthDay: 1, monthOfYear: 4, hourIst: 9 });
    scheduleIds.push(quarterly, yearly);
    const mine = await listSchedules(ids.itTop);
    const q = mine.find((row) => row.id === quarterly)!;
    const y = mine.find((row) => row.id === yearly)!;
    expect(q.frequency).toBe("QUARTERLY");
    expect([0, 3, 6, 9]).toContain(new Date(q.nextRunAt.getTime() + 330 * 60_000).getUTCMonth());
    expect(y).toMatchObject({ frequency: "YEARLY", monthOfYear: 4, monthDay: 1 });
    expect(new Date(y.nextRunAt.getTime() + 330 * 60_000).getUTCMonth()).toBe(3);
  });

  it("the run reads the owner's line when it runs, and stops when the owner loses Reports", async () => {
    const { createSchedule, runDueSchedules } = await import("@/server/reports/schedules");
    const id = await createSchedule({ userId: ids.itTop, reportKey: "task_analytics_register", query: { scope: "TEAM", period: "7d" }, format: "csv", frequency: "QUARTERLY", weekday: null, monthDay: 1, hourIst: 8 });
    scheduleIds.push(id);
    // Each slot is unique per schedule and due time, so every run gets its own due time.
    let slot = 0;
    const due = async () => db().query("UPDATE report_schedules SET next_run_at = DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? MINUTE), active = TRUE WHERE id = ?", [(slot += 1), id]);
    const lastMail = () => {
      const mail = sent.mails.at(-1)!;
      const content = mail.attachments?.[0]?.content;
      return typeof content === "string" ? content : Buffer.from(content ?? "").toString("utf8");
    };
    // v1.113.0 (D-664, D-665): a sent report follows the owner's "Team reports
    // cover". DIRECT (everyone's default): the owner and their direct reports only.
    await due();
    sent.mails.length = 0;
    await runDueSchedules();
    const [[direct]] = await db().query<RowDataPacket[]>("SELECT status FROM report_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1", [id]);
    expect(direct!.status).toBe("SENT");
    expect(lastMail()).toContain(`${tag} mid task`);
    expect(lastMail()).not.toContain(`${tag} leaf task`);
    // WHOLE_TEAM: the whole line, as before v1.113.0.
    await db().query("UPDATE users SET team_report_scope = 'WHOLE_TEAM' WHERE id = ?", [ids.itTop]);
    await due();
    await runDueSchedules();
    const [[first]] = await db().query<RowDataPacket[]>("SELECT status FROM report_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1", [id]);
    expect(first!.status).toBe("SENT");
    expect(lastMail()).toContain(`${tag} leaf task`);
    expect(lastMail()).not.toContain(`${tag} outsider task`);
    // The leaf leaves the line: the next run no longer has their task.
    await db().query("UPDATE users SET reporting_manager_id = NULL WHERE id = ?", [ids.leaf]);
    try {
      await due();
      await runDueSchedules();
      expect(lastMail()).toContain(`${tag} mid task`);
      expect(lastMail()).not.toContain(`${tag} leaf task`);
    } finally {
      await db().query("UPDATE users SET reporting_manager_id = ? WHERE id = ?", [ids.mid, ids.leaf]);
    }
    // The owner loses the IT role: skipped, never sent.
    await db().query("DELETE ur FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.code = 'IT_ADMIN'", [ids.itTop]);
    try {
      await due();
      const before = sent.mails.length;
      await runDueSchedules();
      const [[last]] = await db().query<RowDataPacket[]>("SELECT status, message FROM report_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1", [id]);
      expect(last!.status).toBe("SKIPPED");
      expect(sent.mails.length).toBe(before);
    } finally {
      await db().query("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'IT_ADMIN'", [ids.itTop]);
    }
  });
});

describe("history and saved reports (D-627, D-628)", () => {
  it("History is one query over downloads, background exports and scheduled runs, the person's own only", async () => {
    const { listHistory } = await import("@/server/reports/history");
    await db().query("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata_json) VALUES (?, 'REPORT_EXPORTED', 'REPORT', 'task_analytics_register', JSON_OBJECT('format', 'xlsx', 'rows', 3, 'scope', 'TEAM'))", [ids.itTop]);
    await db().query("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata_json) VALUES (?, 'REPORT_EXPORTED', 'REPORT', 'task_analytics_register', JSON_OBJECT('format', 'csv', 'rows', 2, 'background', true))", [ids.itTop]);
    const { entries, total } = await listHistory(ids.itTop, 1, 100);
    const sources = new Set(entries.map((entry) => entry.source));
    expect(sources).toEqual(new Set(["GENERATED", "EXPORTED", "SCHEDULED"]));
    // The background audit entry is not counted twice (its export_jobs row is the record).
    expect(entries.filter((entry) => entry.source === "GENERATED")).toHaveLength(1);
    expect(entries.find((entry) => entry.source === "GENERATED")).toMatchObject({ reportKey: "task_analytics_register", format: "xlsx", rows: 3, status: "DONE" });
    expect(entries.find((entry) => entry.source === "EXPORTED")).toMatchObject({ status: "DONE", downloadable: true, format: "csv" });
    expect(entries.some((entry) => entry.source === "SCHEDULED" && entry.status === "SKIPPED")).toBe(true);
    expect(total).toBe(entries.length);
    const times = entries.map((entry) => entry.at.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const paged = await listHistory(ids.itTop, 2, 2);
    expect(paged.entries.map((entry) => `${entry.source}${entry.id}`)).toEqual(entries.slice(2, 4).map((entry) => `${entry.source}${entry.id}`));
    expect((await listHistory(ids.outsider, 1, 10)).total).toBe(0);
    await db().query("DELETE FROM audit_logs WHERE actor_user_id = ? AND action = 'REPORT_EXPORTED'", [ids.itTop]).catch(() => undefined);
  });

  it("saved reports: edit, duplicate and delete are the owner's; others are refused", async () => {
    const state = { user: { id: ids.itTop, roles: [...IT], modules: [], name: "Top" } as { id: number; roles: string[]; modules: string[]; name: string } };
    vi.doMock("@/server/authorization/guards", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
      requireApiArea: async () => ({ user: state.user, sessionId: "test" }),
    }));
    vi.resetModules();
    const actions = await import("@/app/users/report-actions");
    const form = (values: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(values)) data.set(key, value);
      return data;
    };
    expect((await actions.saveViewAction(null, form({ target: "task_analytics_register", viewName: `${tag} saved`, q_scope: "TEAM", q_cols: "title.assignee", q_group: "assignee" }))).ok).toBe(true);
    const [[view]] = await db().query<RowDataPacket[]>("SELECT id, query_json FROM analytics_views WHERE user_id = ? AND name = ?", [ids.itTop, `${tag} saved`]);
    const query = typeof view!.query_json === "string" ? JSON.parse(view!.query_json) : view!.query_json;
    expect(query).toMatchObject({ scope: "TEAM", cols: "title.assignee", group: "assignee" });
    expect((await actions.updateReportViewAction(null, form({ viewId: String(view!.id), viewName: `${tag} renamed`, q_scope: "ORGANISATION", q_agg: "count" }))).ok).toBe(true);
    const copy = await actions.duplicateReportViewAction(null, form({ viewId: String(view!.id) }));
    expect(copy).toMatchObject({ ok: true, message: `Copied as "${tag} renamed (copy)".` });
    // Someone else (no Reports) can't edit, copy or delete it.
    state.user = { id: ids.mid, roles: ["USER"], modules: [], name: "Mid" };
    expect((await actions.updateReportViewAction(null, form({ viewId: String(view!.id), viewName: "x y" }))).ok).toBe(false);
    expect((await actions.duplicateReportViewAction(null, form({ viewId: String(view!.id) }))).ok).toBe(false);
    expect((await actions.deleteViewAction(null, form({ viewId: String(view!.id) }))).ok).toBe(false);
    state.user = { id: ids.itTop, roles: [...IT], modules: [], name: "Top" };
    expect((await actions.deleteViewAction(null, form({ viewId: String(view!.id) }))).ok).toBe(true);
    const [left] = await db().query<RowDataPacket[]>("SELECT name FROM analytics_views WHERE user_id = ? ORDER BY name", [ids.itTop]);
    expect(left.map((row) => row.name)).toEqual([`${tag} renamed (copy)`]);
    vi.doUnmock("@/server/authorization/guards");
  });
});
