import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import type { ModuleCode } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.103.0 (D-558..D-560; governance D-432 §4.1, §5.2): Information Analytics
// against real MySQL. Every loader and the export are called directly (no UI):
//  - each Overview KPI = an independent SQL count = its register's total;
//  - acknowledgement and delivery figures = their lists (email never a failure);
//  - My team = the whole reporting line (two levels); records by the sender,
//    the Acknowledgement tab by the recipient (D-559); a forged scope or
//    filter never widens; hidden titles and names stay hidden (D-560);
//  - sorting is stable across pages (no record repeated or missing).
//
//   top ← mid ← leaf (two levels below top); hod (heads department A, leaf is in A); outsider (nobody)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true }));

const { infoBoardContext, loadOverview, loadAck, loadDelivery, loadItemRegister, loadRecipientRegister, loadDeliveryRegister, loadEmployeeRanking } = await import("@/server/analytics/modules/information/data");
const { informationExporter } = await import("@/server/analytics/modules/information/export");
const { handleAnalyticsExport } = await import("@/server/analytics/core/export");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "hod" | "top" | "mid" | "leaf" | "outsider", number>;
const admin = (): Viewer => ({ id: p.admin, roles: ["USER", "IT_ADMIN"] });
const user = (id: number): Viewer => ({ id, roles: ["USER"] });
const MODULES: ModuleCode[] = ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"];
let versionId = 0;
let typeId = 0;
const ids: Record<string, number> = {};
const nos: Record<string, string> = {};
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const indiaDate = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [[row]] = await db().query<RowDataPacket[]>(sql, params);
  return Number(row?.n ?? 0);
}

async function info(name: string, sender: number, fields: { status?: string; ack?: boolean; published?: number | null; withdrawn?: number; effective?: string; expires?: string } = {}): Promise<number> {
  seq += 1;
  const no = `I1103-${tag}-${seq}`.slice(0, 30);
  const status = fields.status ?? "PUBLISHED";
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO info_items (info_no, type_version_id, title, body, status, ack_required, effective_on, expires_on, form_data_json, created_by, published_at, withdrawn_by, withdrawn_at, created_at)
     VALUES (?, ?, ?, 'Body', ?, ?, ?, ?, JSON_OBJECT(), ?, ?, ?, ?, ?)`,
    [no, versionId, `I1103 ${name}`, status, fields.ack ?? false, fields.effective ?? null, fields.expires ?? null, sender, status === "DRAFT" ? null : hoursAgo(fields.published ?? 24), fields.withdrawn ? sender : null, fields.withdrawn ? hoursAgo(fields.withdrawn) : null, hoursAgo((fields.published ?? 24) + 1)],
  );
  ids[name] = result.insertId;
  nos[name] = no;
  return result.insertId;
}
async function recipient(name: string, userId: number, fields: { read?: number; acked?: number } = {}) {
  await db().query("INSERT INTO info_recipients (info_id, user_id, source, read_at, acknowledged_at) VALUES (?, ?, 'USER', ?, ?)", [ids[name], userId, fields.read === undefined ? null : hoursAgo(fields.read), fields.acked === undefined ? null : hoursAgo(fields.acked)]);
}
async function notice(name: string, userId: number, channel: "EMAIL" | "WHATSAPP", status: string) {
  const [n] = await db().query<ResultSetHeader>("INSERT INTO notifications (event_type, category, user_id, title, message, entity_type, entity_id) VALUES ('INFO_PUBLISHED', 'INFORMATION', ?, 't', 'm', 'INFO', ?)", [userId, ids[name]]);
  await db().query("INSERT INTO notification_deliveries (notification_id, channel, provider, status, failure_code) VALUES (?, ?, ?, ?, ?)", [n.insertId, channel, channel === "EMAIL" ? "RESEND" : "CEOITBOX", status, status === "FAILED" ? "BOUNCED" : null]);
}

beforeAll(async () => {
  p.admin = await createUser({ name: "I1103 Admin", roles: ["USER", "IT_ADMIN"] });
  p.hod = await createUser({ name: "I1103 Hod" });
  const deptA = await createDepartment(p.hod);
  await setDepartment(p.hod, deptA);
  p.top = await createUser({ name: "I1103 Top" });
  p.mid = await createUser({ name: "I1103 Mid", managerId: p.top });
  p.leaf = await createUser({ name: "I1103 Leaf", managerId: p.mid, departmentId: deptA });
  p.outsider = await createUser({ name: "I1103 Outsider" });
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('INFO', ?, 'I1103 circular', TRUE, ?)", [`I13_${tag}`, p.admin]);
  typeId = type.insertId;
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [typeId, p.admin]);
  versionId = version.insertId;

  await info("top-ack", p.top, { ack: true, published: 48 });
  await recipient("top-ack", p.mid, { read: 40, acked: 30 });
  await recipient("top-ack", p.leaf, { read: 20 });
  await recipient("top-ack", p.outsider);
  await info("mid-fyi", p.mid, { published: 72 });
  await recipient("mid-fyi", p.top, { read: 60 });
  await recipient("mid-fyi", p.outsider);
  await info("leaf-expired", p.leaf, { ack: true, published: 240, expires: indaYesterday() });
  await recipient("leaf-expired", p.top, { read: 200, acked: 190 });
  await recipient("leaf-expired", p.hod);
  await info("outsider-scheduled", p.outsider, { ack: true, published: 120, effective: indiaDate(1) });
  await recipient("outsider-scheduled", p.leaf);
  await info("top-withdrawn", p.top, { status: "WITHDRAWN", ack: true, published: 144, withdrawn: 24 });
  await recipient("top-withdrawn", p.mid);
  await info("top-draft", p.top, { status: "DRAFT" });
  await info("hod-archived", p.hod, { status: "ARCHIVED", ack: true, published: 96 });
  await recipient("hod-archived", p.leaf, { acked: 90 });
  await recipient("hod-archived", p.mid, { acked: 80 });
  await info("top-old", p.top, { ack: true, published: 60 * 24 }); // before the period: waiting now, lowest acknowledgement
  await recipient("top-old", p.leaf);
  for (let i = 0; i < 23; i += 1) await info(`bulk-${i}`, p.outsider, { published: 10 + i });

  await notice("top-ack", p.mid, "EMAIL", "SENT");
  await notice("top-ack", p.leaf, "EMAIL", "FAILED");
  await notice("top-ack", p.mid, "WHATSAPP", "DELIVERED");
  await notice("top-ack", p.leaf, "WHATSAPP", "SENT");
  await notice("top-ack", p.outsider, "WHATSAPP", "SKIPPED");
  await notice("top-ack", p.outsider, "EMAIL", "QUEUED");
}, 120_000);

function indaYesterday() {
  return indiaDate(-1);
}

const ctx = (viewer: Viewer, raw: Record<string, string> = {}) => infoBoardContext(viewer, { period: "30d", ...raw });
const itemTotal = async (viewer: Viewer, raw: Record<string, string>) => (await loadItemRegister(await ctx(viewer, { tab: "register", ...raw }))).page.total;
const recipientTotal = async (viewer: Viewer, raw: Record<string, string>) => (await loadRecipientRegister(await ctx(viewer, { tab: "register", list: "recipients", ...raw }))).page.total;
const deliveryTotal = async (viewer: Viewer, raw: Record<string, string>) => (await loadDeliveryRegister(await ctx(viewer, { tab: "register", list: "deliveries", ...raw }))).page.total;

const LIVE = "i.status IN ('PUBLISHED', 'ARCHIVED')";
const PUB = "i.status IN ('PUBLISHED', 'WITHDRAWN', 'ARCHIVED')";

describe("Overview KPI = independent SQL = register total (whole organisation)", () => {
  it("every record and recipient KPI agrees with SQL and with its list", async () => {
    const context = await ctx(admin(), { scope: "ORGANISATION" });
    expect(context.scope.kind).toBe("ORGANISATION");
    const data = await loadOverview(context);
    const { from, to, today } = context;
    const rc = "FROM info_recipients rc JOIN info_items i ON i.id = rc.info_id";
    const sql = {
      published: await count(`SELECT COUNT(*) AS n FROM info_items i WHERE ${PUB} AND i.published_at >= ? AND i.published_at < ?`, [from, to]),
      ack_required: await count(`SELECT COUNT(*) AS n FROM info_items i WHERE ${PUB} AND i.ack_required AND i.published_at >= ? AND i.published_at < ?`, [from, to]),
      active: await count("SELECT COUNT(*) AS n FROM info_items i WHERE i.status = 'PUBLISHED' AND (i.expires_on IS NULL OR i.expires_on >= ?) AND (i.effective_on IS NULL OR i.effective_on <= ?)", [today, today]),
      expired: await count("SELECT COUNT(*) AS n FROM info_items i WHERE i.status = 'PUBLISHED' AND i.expires_on < ?", [today]),
      eligible: await count(`SELECT COUNT(*) AS n ${rc} WHERE i.ack_required AND ${LIVE} AND i.published_at >= ? AND i.published_at < ?`, [from, to]),
      acked: await count(`SELECT COUNT(*) AS n ${rc} WHERE i.ack_required AND ${LIVE} AND i.published_at >= ? AND i.published_at < ? AND rc.acknowledged_at IS NOT NULL`, [from, to]),
      pending: await count(`SELECT COUNT(*) AS n ${rc} WHERE i.ack_required AND ${LIVE} AND i.published_at >= ? AND i.published_at < ? AND rc.acknowledged_at IS NULL`, [from, to]),
      opened: await count(`SELECT COUNT(*) AS n ${rc} WHERE ${LIVE} AND i.published_at >= ? AND i.published_at < ? AND rc.read_at IS NOT NULL`, [from, to]),
    };
    expect(data.now.published).toBe(sql.published);
    expect(await itemTotal(admin(), { scope: "ORGANISATION" })).toBe(sql.published);
    expect(data.now.ackRequired).toBe(sql.ack_required);
    expect(await itemTotal(admin(), { scope: "ORGANISATION", view: "ack_required" })).toBe(sql.ack_required);
    expect(data.now.states.ACTIVE).toBe(sql.active);
    expect(await itemTotal(admin(), { scope: "ORGANISATION", view: "all", state: "ACTIVE" })).toBe(sql.active);
    expect(data.now.states.EXPIRED).toBe(sql.expired);
    expect(await itemTotal(admin(), { scope: "ORGANISATION", view: "all", state: "EXPIRED" })).toBe(sql.expired);
    expect(data.recipients.eligible).toBe(sql.eligible);
    expect(await recipientTotal(admin(), { scope: "ORGANISATION" })).toBe(sql.eligible);
    expect(data.recipients.acknowledged).toBe(sql.acked);
    expect(await recipientTotal(admin(), { scope: "ORGANISATION", rview: "acked" })).toBe(sql.acked);
    expect(data.recipients.pending).toBe(sql.pending);
    expect(await recipientTotal(admin(), { scope: "ORGANISATION", rview: "pending" })).toBe(sql.pending);
    expect(data.recipients.opened).toBe(sql.opened);
    expect(await recipientTotal(admin(), { scope: "ORGANISATION", rview: "opened" })).toBe(sql.opened);
    expect(data.recipients.ackRate).toBe(Math.round((sql.acked / sql.eligible) * 1000) / 10);
    // The seeded records: drafts never count as published; withdrawn records leave the acknowledgement cohort.
    expect(sql.published).toBeGreaterThanOrEqual(29);
    const withdrawn = await recipientTotal(admin(), { scope: "ORGANISATION", rview: "reached", info: String(ids["top-withdrawn"]) });
    expect(withdrawn).toBe(0);
  });

  it("each lifecycle state is the register's state list; Scheduled and Expired come from the dates", async () => {
    const data = await loadOverview(await ctx(admin(), { scope: "ORGANISATION", itype: String(typeId) }));
    expect(data.now.states).toEqual({ DRAFT: 1, SCHEDULED: 1, ACTIVE: 26, EXPIRED: 1, WITHDRAWN: 1, ARCHIVED: 1 });
    for (const state of ["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED", "WITHDRAWN", "ARCHIVED"] as const) expect(await itemTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), view: "all", state }), state).toBe(data.now.states[state]);
    expect(data.byType.find((row) => row.id === typeId)?.published).toBe(29); // 23 bulk + 6 published (the draft never)
  });

  it("filters narrow the KPI and the register alike (sender, acknowledgement required)", async () => {
    const top = await loadOverview(await ctx(admin(), { scope: "ORGANISATION", sender: String(p.top) }));
    expect(top.now.published).toBe(2); // top-ack, top-withdrawn (top-old is before the period)
    expect(await itemTotal(admin(), { scope: "ORGANISATION", sender: String(p.top) })).toBe(2);
    expect(top.recipients).toMatchObject({ eligible: 3, acknowledged: 1, pending: 2, reached: 3, opened: 2 });
    const notAsked = await loadOverview(await ctx(admin(), { scope: "ORGANISATION", itype: String(typeId), ackreq: "no" }));
    expect(notAsked.now.ackRequired).toBe(0);
    expect(notAsked.now.published).toBe(24); // mid-fyi + 23 bulk
  });
});

describe("Acknowledgement Performance (people in the scope, D-559)", () => {
  it("rate, waiting now, ageing, departments and employees agree with the lists", async () => {
    const context = await ctx(admin(), { scope: "ORGANISATION", tab: "ack", itype: String(typeId) });
    const data = await loadAck(context);
    expect(data.recipients).toMatchObject({ eligible: 8, acknowledged: 4 }); // top-ack 3, leaf-expired 2, outsider-scheduled 1, hod-archived 2 (the withdrawn one leaves)
    expect(data.pending.total).toBe(await recipientTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), rview: "pending_now", basis: "received" }));
    expect(data.pendingList.page.total).toBe(data.pending.total);
    expect(Object.values(data.pending.aging).reduce((sum, value) => sum + value, 0)).toBe(data.pending.total);
    for (const bucket of context.buckets) expect(await recipientTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), rview: "pending_now", basis: "received", age: bucket.key }), bucket.key).toBe(data.pending.aging[bucket.key] ?? 0);
    expect(data.times.acknowledged).toBe(4);
    for (const row of data.departments) {
      expect(await recipientTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), basis: "received", rdept: String(row.id ?? 0) }), row.name).toBe(row.eligible);
      expect(await recipientTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), basis: "received", rview: "pending", rdept: String(row.id ?? 0) }), row.name).toBe(row.pending);
    }
    const leaf = data.employees.rows.find((row) => row.name === "I1103 Leaf")!;
    expect(leaf).toMatchObject({ eligible: 3, acknowledged: 1, pending: 2 });
    expect(await recipientTotal(admin(), { scope: "ORGANISATION", itype: String(typeId), basis: "received", rperson: String(p.leaf) })).toBe(3);
    expect(data.lowest.map((row) => row.id)).toContain(ids["top-old"]);
  });
});

describe("Notification Delivery: email is never a failure", () => {
  it("per channel counts equal the notice lists", async () => {
    const context = await ctx(admin(), { scope: "ORGANISATION", tab: "delivery", itype: String(typeId) });
    const data = await loadDelivery(context);
    const email = data.channels.find((row) => row.channel === "EMAIL")!;
    const whatsapp = data.channels.find((row) => row.channel === "WHATSAPP")!;
    expect(email).toMatchObject({ total: 3, sent: 1, delivered: 0, failed: 1, queued: 1, skipped: 0 });
    expect(whatsapp).toMatchObject({ total: 3, sent: 2, delivered: 1, failed: 0, skipped: 1 });
    const raw = { scope: "ORGANISATION", itype: String(typeId) };
    expect(await deliveryTotal(admin(), { ...raw, dview: "failed" })).toBe(1);
    expect(await deliveryTotal(admin(), { ...raw, dview: "sent" })).toBe(3);
    expect(await deliveryTotal(admin(), { ...raw, dview: "delivered", channel: "WHATSAPP" })).toBe(1);
    expect(await deliveryTotal(admin(), { ...raw, dview: "skipped" })).toBe(1);
    expect(await deliveryTotal(admin(), { ...raw, dview: "queued", channel: "EMAIL" })).toBe(1);
    // A sent email (no receipt) is not failed; the trend counts only real failures.
    expect(data.trend.points.reduce((sum, point) => sum + point.emailFailed, 0)).toBe(1);
    expect(data.trend.points.reduce((sum, point) => sum + point.whatsappFailed, 0)).toBe(0);
  });
});

describe("Scope on the server: My team = the whole reporting line; nothing widens it", () => {
  const numbers = (rows: { infoNo: string }[]) => rows.map((row) => row.infoNo).sort();
  it("records by the sender: top sees top, mid, leaf; mid sees mid, leaf; leaf only leaf", async () => {
    const register = async (viewer: Viewer) => (await loadItemRegister(await ctx(viewer, { scope: "TEAM", tab: "register", view: "all", size: "100" }))).rows;
    expect(numbers(await register(user(p.top)))).toEqual([nos["top-ack"], nos["mid-fyi"], nos["leaf-expired"], nos["top-withdrawn"], nos["top-draft"], nos["top-old"]].sort());
    expect(numbers(await register(user(p.mid)))).toEqual([nos["mid-fyi"], nos["leaf-expired"]].sort());
    expect(numbers(await register(user(p.leaf)))).toEqual([nos["leaf-expired"]]);
    const team = await loadOverview(await ctx(user(p.top), { scope: "TEAM" }));
    expect(team.now.published).toBe(4); // top-ack, mid-fyi, leaf-expired, top-withdrawn
  });

  it("the Acknowledgement tab counts the team as recipients, whoever sent the record", async () => {
    const data = await loadAck(await ctx(user(p.top), { scope: "TEAM", tab: "ack" }));
    expect(data.pending.total).toBe(3); // leaf: top-ack, outsider-scheduled (sent outside the team), top-old
    expect(data.employees.rows.map((row) => row.name).sort()).toEqual(["I1103 Leaf", "I1103 Mid", "I1103 Top"]);
    const forged = await loadEmployeeRanking(await ctx(user(p.mid), { scope: "ORGANISATION", tab: "ack" }));
    expect(forged.rows.every((row) => ["I1103 Mid", "I1103 Leaf"].includes(row.name))).toBe(true); // ORGANISATION isn't offered to mid
  });

  it("department: the HOD sees their people's records; a title or a name outside them stays hidden", async () => {
    const context = await ctx(user(p.hod), { scope: "DEPARTMENT", tab: "register", view: "all" });
    expect(context.scope.kind).toBe("DEPARTMENT");
    const rows = (await loadItemRegister(context)).rows;
    expect(numbers(rows)).toEqual([nos["leaf-expired"], nos["hod-archived"]].sort());
    expect(rows.find((row) => row.infoNo === nos["hod-archived"])!.title).toBe("I1103 hod-archived");
    expect(rows.find((row) => row.infoNo === nos["leaf-expired"])!.title).toBeNull(); // sent by leaf: sender and IT only
    const people = (await loadRecipientRegister(await ctx(user(p.hod), { scope: "DEPARTMENT", tab: "register", list: "recipients", rview: "reached", info: String(ids["leaf-expired"]), period: "90d" }))).rows;
    expect(people).toHaveLength(2);
    expect(people.map((row) => row.person).sort((a, b) => String(a).localeCompare(String(b)))).toEqual(["I1103 Hod", null]); // top is outside the department: masked, still counted
    // Searching a hidden title finds nothing.
    expect(await itemTotal(user(p.hod), { scope: "DEPARTMENT", view: "all", q: "leaf-expired" })).toBe(0);
    expect(await itemTotal(admin(), { scope: "ORGANISATION", view: "all", q: "leaf-expired" })).toBe(1);
  });

  it("a forged scope or filter can't widen it", async () => {
    const forged = await ctx(user(p.outsider), { scope: "ORGANISATION" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    const rows = (await loadItemRegister({ ...forged, query: { ...forged.query, view: "all", size: 100 } })).rows;
    expect(rows.every((row) => row.sender === "I1103 Outsider")).toBe(true);
    expect(await itemTotal(user(p.leaf), { scope: "TEAM", view: "all", sender: String(p.top) })).toBe(0);
    expect(await itemTotal(user(p.hod), { scope: "DEPARTMENT", view: "all", dept: "999999" })).toBe(0);
    expect(await recipientTotal(user(p.mid), { scope: "TEAM", rview: "reached", info: String(ids["top-ack"]) })).toBe(0); // sent by top, above mid
  });

  it("the export, called directly, keeps the scope, masks hidden names and audits", async () => {
    const session = { user: { id: p.mid, roles: ["USER"] as readonly string[], modules: MODULES as readonly ModuleCode[], name: "I1103 Mid" }, sessionId: "test" } as unknown as Parameters<typeof handleAnalyticsExport>[3];
    const call = (query: string, who = session) => handleAnalyticsExport(new NextRequest(`http://localhost/api/analytics/information/export?${query}`), "information", { information: informationExporter }, who);
    const response = await call("kind=register&format=csv&scope=TEAM&period=30d&view=all");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain(nos["mid-fyi"]);
    expect(text).toContain(nos["leaf-expired"]);
    expect(text).not.toContain(nos["top-ack"]);
    expect(text).not.toContain(nos["bulk-0"]);
    expect(text).not.toContain("I1103 leaf-expired"); // the title of a record mid didn't send
    const forged = await (await call("kind=register&format=csv&scope=ORGANISATION&period=30d&view=all")).text();
    expect(forged).not.toContain(nos["bulk-0"]);
    const recipients = await (await call("kind=recipients&format=csv&scope=TEAM&period=30d&rview=reached&info=" + ids["mid-fyi"])).text();
    expect(recipients).toContain("I1103 Top"); // mid sent it
    expect(recipients).toContain("I1103 Outsider");
    expect((await call("kind=everything&format=csv")).status).toBe(404);
    const noInfo = { ...session, user: { ...session!.user, modules: ["APPROVAL"] } } as typeof session;
    expect((await call("kind=register&format=csv", noInfo)).status).toBe(404);
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:information:register'", [p.mid]);
    expect(Number(audit?.n)).toBeGreaterThanOrEqual(2);
  });
});

describe("Register: server paging and sorting", () => {
  it("sorting is stable across pages: every record once, none missing", async () => {
    for (const sort of ["number", "title", "published", "recipients", "rate", "state", "expires", "sender"]) {
      for (const dir of ["asc", "desc"]) {
        const seen: number[] = [];
        let pages = 1;
        for (let page = 1; page <= pages; page += 1) {
          const result = await loadItemRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", view: "all", itype: String(typeId), sort, dir, size: "10", page: String(page) }));
          pages = result.page.pages;
          seen.push(...result.rows.map((row) => row.id));
        }
        expect(new Set(seen).size, `${sort} ${dir}`).toBe(seen.length);
        expect(seen.length, `${sort} ${dir}`).toBe(31);
      }
    }
  });

  it("a page past the end shows the last page", async () => {
    const result = await loadItemRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", view: "all", itype: String(typeId), size: "10", page: "99" }));
    expect(result.page.page).toBe(4);
    expect(result.rows).toHaveLength(1);
  });
});
