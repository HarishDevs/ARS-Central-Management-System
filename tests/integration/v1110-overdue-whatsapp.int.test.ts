import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { clearSetting, upsertSetting } from "@/lib/db/repositories/settings.repository";
import { setUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { generalTypeVersion } from "@/lib/db/repositories/work.repository";
import type { SendEmailInput } from "@/server/integrations/resend/client";
import type { SendTemplateInput } from "@/server/integrations/ceoitbox/client";
import type { ModuleCode } from "@/types/auth";
import { pdfTexts } from "@/tests/helpers/pdf-text";
import { createUser } from "./helpers";

// v1.110.0 (D-640..D-645): the daily overdue report on WhatsApp, on MySQL.
// The daily run, the signed PDF link route, the team loader, the page's PDF
// route. Nothing leaves the machine: the email sender and the CEOITBox send
// are replaced by recorders (the request mapping is unit-tested). All names
// are made up.
const mail = vi.hoisted(() => ({ sent: [] as SendEmailInput[] }));
vi.mock("@/server/integrations/email/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/integrations/email/send")>()),
  sendEmail: async (_config: unknown, input: SendEmailInput) => {
    mail.sent.push(input);
    return { id: `m${mail.sent.length}`, provider: "SMTP" };
  },
}));
const wa = vi.hoisted(() => ({ sent: [] as SendTemplateInput[] }));
vi.mock("@/server/integrations/ceoitbox/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/integrations/ceoitbox/client")>()),
  sendTemplateMessage: async (_config: unknown, input: SendTemplateInput) => {
    wa.sent.push(input);
    return { id: String(wa.sent.length), waMessageId: `wamid.T${wa.sent.length}` };
  },
}));
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string; email: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { runOverdueReport, buildTeamReport, loadTeamMembers } = await import("@/server/reports/overdue/service");
const { readReportLink } = await import("@/server/reports/overdue/links");
const fileRoute = await import("@/app/api/overdue-file/[token]/route");
const namedFileRoute = await import("@/app/api/overdue-file/[token]/[name]/route"); // v1.110.2 (D-647)
const pdfRoute = await import("@/app/api/overdue-report/pdf/route");

const db = () => getDbPool();
const q = async <T,>(sql: string, params: unknown[] = []) => (await db().query<(RowDataPacket & T)[]>(sql, params))[0];
// Mon 7, Tue 8, Wed 9 Dec 2026, 10:00 am India (working days; v1100's test uses 1–3 Dec).
const D1 = new Date("2026-12-07T04:30:00Z");
const D2 = new Date("2026-12-08T04:30:00Z");
const D3 = new Date("2026-12-09T04:30:00Z");
const before = (when: Date, days: number) => new Date(when.getTime() - days * 86_400_000);
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
let generalVersion = 0;

const u = {} as Record<"boss" | "mgr" | "a" | "b" | "c" | "clean" | "cleanMgr" | "loner" | "quiet" | "requester" | "superAdmin", number>;
const taskIds: number[] = [];
const ticketIds: number[] = [];

async function task(assignee: number, due: Date): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json) VALUES (?, ?, ?, 'HIGH', 'OPEN', ?, ?, ?, ?, '{}')",
    [`V1110-${tag}-${seq}`, generalVersion, `V1110 sample task ${seq}`, u.requester, assignee, u.requester, due],
  );
  taskIds.push(result.insertId);
  return result.insertId;
}
async function ticket(assignee: number, due: Date): Promise<number> {
  seq += 1;
  const [[category]] = await db().query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, priority, status, assignee_id, due_at, submission_key) VALUES (?, ?, ?, ?, '{}', ?, 'HIGH', 'IN_PROGRESS', ?, ?, ?)",
    [`IT-W${tag}-${seq}`, category!.id, generalVersion, `V1110 sample ticket ${seq}`, u.requester, assignee, due, `w${tag}${seq}`],
  );
  ticketIds.push(result.insertId);
  return result.insertId;
}
const setting = (key: string, value: string, group = "GENERAL") => upsertSetting({ key, group, valueType: "STRING", encrypted: false, storedValue: value, updatedBy: u.superAdmin });
const sentTo = (who: keyof typeof u) => wa.sent.filter((input) => input.to === `91990${String(u[who]).padStart(7, "0")}`);
const ours = () => new Set(Object.values(u).map((id) => `91990${String(id).padStart(7, "0")}`));
const tokenOf = (link: string) => link.split("/").at(-2)!; // v1.110.2: …/<token>/<file name>
const fetchFile = (token: string) => fileRoute.GET(new Request(`http://localhost/api/overdue-file/${token}`), { params: Promise.resolve({ token }) });
const asUser = (id: number) => {
  state.user = { id, roles: ["USER"], modules: ["APPROVAL", "TASK", "PROJECT", "TICKET", "MEETING"], name: "x", email: "x@example.test" };
};
const myEmails = new Set<string>();

beforeAll(async () => {
  generalVersion = (await generalTypeVersion())!.versionId;
  u.superAdmin = await createUser({ name: "V1110 Super", roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] });
  u.requester = await createUser({ name: "V1110 Requester" });
  u.boss = await createUser({ name: "Bina Boss V1110" });
  u.mgr = await createUser({ name: "Suresh Manager V1110", managerId: u.boss });
  u.a = await createUser({ name: "Arjun Sample V1110", managerId: u.mgr });
  u.b = await createUser({ name: "Bela Sample V1110", managerId: u.mgr });
  u.c = await createUser({ name: "Chitra Sample V1110", managerId: u.a }); // level 2 below mgr
  u.clean = await createUser({ name: "Clean Sample V1110", managerId: u.mgr });
  u.cleanMgr = await createUser({ name: "Calm Manager V1110" });
  await db().query("UPDATE users SET reporting_manager_id = ? WHERE id = ?", [u.cleanMgr, u.requester]);
  u.loner = await createUser({ name: "Lone Sample V1110" });
  u.quiet = await createUser({ name: "Quiet Sample V1110" });
  for (const id of Object.values(u)) await db().query("UPDATE users SET whatsapp_number = ? WHERE id = ?", [`91990${String(id).padStart(7, "0")}`, id]);
  for (const row of await q<{ email: string }>("SELECT email FROM users WHERE id IN (?)", [Object.values(u)])) myEmails.add(row.email);

  await task(u.a, before(D1, 5));
  await task(u.a, before(D1, 2));
  await ticket(u.b, before(D1, 3));
  await task(u.c, before(D1, 9));
  await task(u.c, before(D1, 1));
  await task(u.c, before(D1, 1));
  await task(u.loner, before(D1, 1));
  await task(u.quiet, before(D1, 1));
  await setUserSetting(u.quiet, "notify.dnd", JSON.stringify({ pausedUntil: "2027-01-01T00:00:00Z", quiet: null, daysOff: [] }));
  await setting("general.overdue_report", "ON");
});

afterAll(async () => {
  state.user = null;
  for (const key of ["general.overdue_report", "general.overdue_report_channel", "whatsapp.overdue_template", "whatsapp.overdue_team_template"]) await clearSetting(key, u.superAdmin).catch(() => undefined);
  // Our overdue records leave the bin-free set, so later files' daily runs don't see them.
  if (taskIds.length) await db().query("UPDATE tasks SET status = 'COMPLETED' WHERE id IN (?)", [taskIds]);
  if (ticketIds.length) await db().query("UPDATE tickets SET status = 'CLOSED' WHERE id IN (?)", [ticketIds]);
  await getDbPool().end();
});

describe("channel Email (the default): nothing changes", () => {
  it("emails as before; no WhatsApp message, no WhatsApp run row", async () => {
    wa.sent.length = 0;
    await runOverdueReport(D1);
    expect([...wa.sent].filter((input) => ours().has(input.to))).toEqual([]);
    expect(mail.sent.some((input) => myEmails.has(input.to))).toBe(true);
    expect(await q("SELECT 1 FROM overdue_whatsapp_runs WHERE user_id IN (?)", [Object.values(u)])).toEqual([]);
  });
});

describe("channel WhatsApp", () => {
  let result: Record<string, unknown>;
  beforeAll(async () => {
    await setting("general.overdue_report_channel", "WHATSAPP");
    wa.sent.length = 0;
    mail.sent.length = 0;
    result = await runOverdueReport(D2);
  });

  it("no email goes to anyone (the in-app notice still comes)", async () => {
    expect(mail.sent.filter((input) => myEmails.has(input.to))).toEqual([]);
    const [row] = await q<{ status: string; note: string }>("SELECT status, note FROM overdue_report_runs WHERE user_id = ? AND run_day = '2026-12-08'", [u.a]);
    expect(row).toMatchObject({ status: "SKIPPED", note: "CHANNEL_WHATSAPP" });
    expect(await q("SELECT 1 FROM notifications WHERE user_id = ? AND event_type = 'OVERDUE_REPORT'", [u.a])).not.toHaveLength(0);
    expect(result.waSent).toBeGreaterThanOrEqual(4);
  });

  it("each person with overdue items gets their own PDF: template, values, header document, button", async () => {
    const [mine] = sentTo("c");
    expect(mine).toMatchObject({ templateName: "ars_overdue_report_pdf_v1", language: "en", templateVariables: ["Chitra", "8 Dec 2026", "3", "10"], buttonVariables: ["users/overdue"] });
    expect(mine!.headerDocument!.filename).toBe("Overdue_Escalation_Report_2026-12-08.pdf");
    expect(mine!.headerDocument!.link).toMatch(/\/api\/overdue-file\/[A-Za-z0-9_-]{43}\/Overdue_Escalation_Report_2026-12-08\.pdf$/);
    expect(mine!.userMessageId).toMatch(/^ars-n\d+$/);
    for (const who of ["a", "b", "loner"] as const) expect(sentTo(who).filter((input) => input.templateName === "ars_overdue_report_pdf_v1")).toHaveLength(1);
    // the delivery is a normal WhatsApp delivery (log, receipts by waMessageId)
    const [delivery] = await q<{ status: string; provider_reference: string }>(
      "SELECT d.status, d.provider_reference FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.user_id = ? AND n.event_type = 'OVERDUE_REPORT_WHATSAPP' AND d.channel = 'WHATSAPP'",
      [u.c],
    );
    expect(delivery).toMatchObject({ status: "SENT" });
    expect(delivery!.provider_reference).toMatch(/^wamid\.T/);
  });

  it("managers get ONE team summary of everyone below them (all levels) with overdue items", async () => {
    const mgr = sentTo("mgr").filter((input) => input.templateName === "ars_overdue_team_summary_v1");
    expect(mgr).toHaveLength(1);
    // a (2) + b (1) + c (3, level 2) = 3 people, 6 items; c has the most
    expect(mgr[0]).toMatchObject({ templateVariables: ["Suresh", "8 Dec 2026", "3", "6", "Chitra Sample V1110", "3"], buttonVariables: ["users/overdue?scope=team"] });
    expect(mgr[0]!.headerDocument!.filename).toBe("Team_Overdue_Report_2026-12-08.pdf");
    // the boss (two levels up) gets the same people; a gets a team of one (c)
    expect(sentTo("boss")[0]?.templateVariables.slice(2, 4)).toEqual(["3", "6"]);
    expect(sentTo("a").find((input) => input.templateName === "ars_overdue_team_summary_v1")?.templateVariables.slice(2, 6)).toEqual(["1", "3", "Chitra Sample V1110", "3"]);
  });

  it("nothing is sent to a manager whose team has nothing overdue, or to someone with nothing", async () => {
    expect(sentTo("cleanMgr")).toEqual([]);
    expect(sentTo("clean")).toEqual([]);
    expect(await q("SELECT 1 FROM overdue_whatsapp_runs WHERE user_id IN (?, ?)", [u.cleanMgr, u.clean])).toEqual([]);
  });

  it("Do not disturb holds the WhatsApp message, as it holds the email", async () => {
    expect(sentTo("quiet")).toEqual([]);
    const [row] = await q<{ status: string; note: string }>("SELECT status, note FROM overdue_whatsapp_runs WHERE user_id = ? AND kind = 'SELF'", [u.quiet]);
    expect(row).toMatchObject({ status: "SKIPPED", note: "DO_NOT_DISTURB" });
  });

  it("once per day: a second run sends nothing more", async () => {
    const count = wa.sent.length;
    await runOverdueReport(new Date(D2.getTime() + 3_600_000));
    expect(wa.sent.length).toBe(count);
    const rows = await q<{ n: number }>("SELECT COUNT(*) AS n FROM overdue_whatsapp_runs WHERE user_id = ? AND run_day = '2026-12-08'", [u.mgr]);
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it("the team loader = the daily run = SQL (one loader)", async () => {
    const { team } = await buildTeamReport(u.mgr, D2);
    const members = (await loadTeamMembers(u.mgr)).map((member) => member.id).sort((x, y) => x - y);
    expect(members).toEqual([u.a, u.b, u.c, u.clean].sort((x, y) => x - y));
    const [sql] = await q<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM tasks WHERE assignee_id IN (?) AND status IN ('OPEN','IN_PROGRESS','BLOCKED') AND deleted_at IS NULL AND due_at < ?)
            + (SELECT COUNT(*) FROM tickets WHERE assignee_id IN (?) AND status IN ('NEW','ASSIGNED','IN_PROGRESS','REOPENED') AND deleted_at IS NULL AND due_at < ?) AS n`,
      [members, D2, members, D2],
    );
    expect(team!.total).toBe(Number(sql!.n));
    const [run] = await q<{ item_count: number; people_count: number }>("SELECT item_count, people_count FROM overdue_whatsapp_runs WHERE user_id = ? AND kind = 'TEAM' AND run_day = '2026-12-08'", [u.mgr]);
    expect(run).toMatchObject({ item_count: team!.total, people_count: team!.people.length });
    expect(team!.people.map((person) => person.id)).not.toContain(u.clean);
  });

  it("the signed link serves that PDF without signing in; a made-up, malformed or expired one is a 404", async () => {
    const link = sentTo("mgr").find((input) => input.templateName === "ars_overdue_team_summary_v1")!.headerDocument!.link;
    const ok = await fetchFile(tokenOf(link));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    const texts = pdfTexts(new Uint8Array(await ok.arrayBuffer()));
    expect(texts).toContain("Team Overdue Report");
    expect(texts.join(" ")).toContain("Chitra Sample V1110");
    expect(texts.join(" ")).not.toContain("Clean Sample V1110");

    // v1.110.2 (D-647): the link as sent (…/<token>/<file name>) serves the same PDF
    const name = link.split("/").pop()!;
    expect(name).toBe("Team_Overdue_Report_2026-12-08.pdf");
    const named = await namedFileRoute.GET(new Request(link), { params: Promise.resolve({ token: tokenOf(link), name }) });
    expect(named.status).toBe(200);
    expect(named.headers.get("content-type")).toBe("application/pdf");

    const forged = tokenOf(link).slice(0, -1) + (tokenOf(link).endsWith("A") ? "B" : "A");
    expect((await fetchFile(forged)).status).toBe(404);
    expect((await fetchFile("short")).status).toBe(404);
    // only the hash is stored
    expect(await q("SELECT 1 FROM overdue_report_links WHERE token_hash = ?", [tokenOf(link)])).toEqual([]);
    // 48 hours later it is gone
    expect(await readReportLink(tokenOf(link), new Date(D2.getTime() + 49 * 3_600_000))).toBeNull();
    await db().query("UPDATE overdue_report_links SET expires_at = ? WHERE user_id = ? AND kind = 'TEAM'", [new Date(Date.now() - 1000), u.mgr]);
    expect((await fetchFile(tokenOf(link))).status).toBe(404);
  });

  it("the page's team PDF: the viewer's own team only; someone with no team gets a 404", async () => {
    asUser(u.mgr);
    const team = await pdfRoute.GET(new NextRequest("http://localhost/api/overdue-report/pdf?scope=team"));
    expect(team.status).toBe(200);
    asUser(u.loner);
    expect((await pdfRoute.GET(new NextRequest("http://localhost/api/overdue-report/pdf?scope=team"))).status).toBe(404);
    state.user = null;
  });
});

describe("channel Both, template names from settings", () => {
  it("sends the email and the WhatsApp message, with the configured template names", async () => {
    await setting("general.overdue_report_channel", "BOTH");
    await setting("whatsapp.overdue_template", "ars_overdue_report_pdf_v9", "WHATSAPP");
    wa.sent.length = 0;
    mail.sent.length = 0;
    await runOverdueReport(D3);
    expect(mail.sent.some((input) => myEmails.has(input.to))).toBe(true);
    expect(sentTo("loner")[0]?.templateName).toBe("ars_overdue_report_pdf_v9");
    expect(sentTo("mgr")[0]?.templateName).toBe("ars_overdue_team_summary_v1");
  });
});
