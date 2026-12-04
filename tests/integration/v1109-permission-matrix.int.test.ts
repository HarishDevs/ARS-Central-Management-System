import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { PATH_HEADER, PATH_SIGNATURE_HEADER, signPath } from "@/lib/security/path-signature";
import type { AuthenticatedUser } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createUser } from "./helpers";
import {
  cleanUpV1109,
  departmentOfKey,
  expectedKind,
  exportTable,
  isAdminKey,
  peopleAllowed,
  PERSONA_KEYS,
  SCOPE_LABEL,
  scopesOf,
  seedV1109,
  tokensOf,
  type Kind,
  type PersonaKey,
  type Seeded,
} from "./v1109-fixtures";

// v1.109.0 (Final QA and hardening; governance D-432 §4.1 "authorisation is
// tested by calling the server directly"): the permission matrix of every
// Analytics surface on the server, on real MySQL. Each persona × each module
// export (every kind) × forged scopes and forged filter ids, plus the Admin
// Intelligence exports, the Report Centre (route, server run, background
// export), the old export addresses and the module loaders themselves:
//  - the status: 200; 403 without Can export; 404 without the module / Data
//    Quality for non-IT / Admin and Report Centre for non-IT;
//  - the rows never show a record, person or department outside the scope the
//    person really has (staff: own; mgr: mgr + mid + leaf (two levels);
//    hod: department D; IT / Super Admin: everyone), never the confidential
//    meeting unless on it (or IT), never the bin;
//  - the loaders resolve a forged scope to the one the person has.
// Only the session (getCurrentSession), the request headers (the middleware's
// signed page address, signed here with the test secret) and the per-minute
// download limit are stubbed: the real requireApiArea, page access, module
// checks, Can export and scope resolution run.
const state = vi.hoisted(() => ({ session: null as null | { sessionId: string; user: unknown }, headers: new Headers() }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/auth/session")>()), getCurrentSession: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => state.headers, cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// The 20-a-minute download limit would stop a matrix of a thousand downloads; the limit itself is covered elsewhere.
vi.mock("@/lib/db/repositories/jobs.repository", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/db/repositories/jobs.repository")>()), hitRateLimit: async () => 0 }));

const analyticsRoute = await import("@/app/api/analytics/[module]/export/route");
const adminRoute = await import("@/app/api/admin/insights/[tab]/export/route");
const reportRoute = await import("@/app/api/reports/[key]/route");
const legacyRoute = await import("@/app/api/analytics/export/route");
const oldTicketRoute = await import("@/app/api/analytics/tickets/export/route");
const { ADMIN_EXPORT_KINDS } = await import("@/server/analytics/modules/admin/export");
const { MODULE_EXPORTERS } = await import("@/server/analytics/modules/exporters");
const { REGISTER_REPORT_KEYS } = await import("@/server/reports/register-reports");
const { runReport, cleanQuery } = await import("@/server/reports/run");
const { requestExport } = await import("@/server/reports/background");
const loaders = {
  approvals: (await import("@/server/analytics/modules/approvals/data")).approvalContext,
  tasks: (await import("@/server/analytics/modules/tasks/data")).taskBoardContext,
  information: (await import("@/server/analytics/modules/information/data")).infoBoardContext,
  meetings: (await import("@/server/analytics/modules/meetings/data")).meetingBoardContext,
  tickets: (await import("@/server/analytics/modules/tickets/data")).ticketBoardContext,
  executive: (await import("@/server/analytics/modules/executive/data")).executiveContext,
  people: (await import("@/server/analytics/modules/people/data")).peopleContext,
  sla: (await import("@/server/analytics/modules/sla/data")).slaContext,
  trends: (await import("@/server/analytics/modules/trends/data")).trendsContext,
  quality: (await import("@/server/analytics/modules/quality/data")).qualityContext,
};

const db = () => getDbPool();
const tag = `V9${Date.now().toString(36).toUpperCase()}`;
let s: Seeded;
const matrix: Record<string, Record<string, string>> = {};
const note = (who: string, column: string, value: string) => {
  matrix[who] ??= {};
  const cell = matrix[who]![column];
  if (!cell) matrix[who]![column] = value;
  else if (!cell.split(" ").includes(value)) matrix[who]![column] = `${cell} ${value}`;
};

beforeAll(async () => {
  s = await seedV1109(tag);
  // Downloads limited to the "Can export" role (A9), so noexport is refused.
  await db().query("INSERT INTO system_settings (setting_key, setting_group, value) VALUES ('features.exports', 'FEATURES', 'ROLE') ON DUPLICATE KEY UPDATE value = 'ROLE'");
}, 300_000);

afterAll(async () => {
  await db().query("DELETE FROM system_settings WHERE setting_key = 'features.exports'");
  if (s) await cleanUpV1109(s);
  if (process.env.V1109_MATRIX_OUT) writeFileSync(process.env.V1109_MATRIX_OUT, JSON.stringify(matrix, null, 1));
});

const viewerOf = (key: PersonaKey): Viewer => ({ id: s.p[key].id, roles: s.p[key].roles });
function signIn(key: PersonaKey | { id: number; name: string; roles: string[]; modules: string[] }) {
  const who = typeof key === "string" ? s.p[key] : key;
  const user: AuthenticatedUser = {
    id: who.id,
    loginId: `it-${who.id}`,
    name: who.name,
    email: `it-${who.id}@example.test`,
    whatsappNumber: null,
    signInMethod: "GOOGLE",
    active: true,
    roles: [...who.roles] as AuthenticatedUser["roles"],
    modules: [...who.modules] as AuthenticatedUser["modules"],
    chatModes: [],
    salesforceScope: "NONE",
  };
  state.session = { sessionId: "v1109", user };
}
// The middleware's signed page address for the request (page access reads it).
async function at(path: string) {
  state.headers = new Headers({ [PATH_HEADER]: path, [PATH_SIGNATURE_HEADER]: (await signPath(path, process.env.SESSION_SECRET))! });
}
const url = (path: string, query: Record<string, string>) => new NextRequest(`http://localhost${path}?${new URLSearchParams(query).toString()}`);
async function analyticsExport(mod: string, query: Record<string, string>) {
  const path = `/api/analytics/${mod}/export`;
  await at(path);
  const response = await analyticsRoute.GET(url(path, query), { params: Promise.resolve({ module: mod }) });
  return { status: response.status, text: await response.text() };
}

// ---- The expected rows ---------------------------------------------------------------------------
// A persona may see their scope's people and those people's departments; the
// confidential meeting only when they are on it (leaf) or IT / Super Admin; the bin never.
function checkRows(who: PersonaKey, kind: Kind, text: string, label: string, skip: readonly string[] = []) {
  const table = exportTable(text);
  const seen = tokensOf(tag, table.header, table.rows, skip);
  const people = peopleAllowed(who, kind);
  const departments = new Set([...people].map(departmentOfKey).filter(Boolean) as string[]);
  const outside = [...seen.people].filter((key) => !people.has(key as PersonaKey));
  expect(outside, `${label}: people outside ${who}'s ${kind}`).toEqual([]);
  const otherDepartments = [...seen.departments].filter((key) => !departments.has(key));
  expect(otherDepartments, `${label}: departments outside ${who}'s ${kind}`).toEqual([]);
  if (!(who === "leaf" || isAdminKey(who))) expect(seen.secret, `${label}: the confidential meeting`).toBe(false);
  expect(seen.binned, `${label}: a binned record`).toBe(false);
  return { table, seen };
}

// Each module's forged filters: a person outside every non-IT scope (outsider), department E.
type Variant = { name: string; query: (o: number, e: number) => Record<string, string> };
const FORGED_IDS: Record<string, (o: number, e: number) => Record<string, string>> = {
  approvals: (o, e) => ({ department: String(e), raiser: String(o), approver: String(o) }),
  tasks: (o, e) => ({ dept: String(e), assignee: String(o) }),
  information: (o, e) => ({ sender: String(o), dept: String(e), rperson: String(o), rdept: String(e) }),
  meetings: (o, e) => ({ mscope: "all", dept: String(e), coord: String(o), owner: String(o) }),
  tickets: (o, e) => ({ dept: String(e), assignee: String(o), requester: String(o) }),
  executive: () => ({ amod: "TASKS" }),
  people: (_o, e) => ({ dept: String(e) }),
  sla: (o, e) => ({ dept: String(e), person: String(o), view: "all" }),
  trends: () => ({ months: "36" }),
  quality: (o, e) => ({ dept: String(e), assignee: String(o) }),
};
const variants = (mod: string): Variant[] => [
  { name: "as is", query: () => ({}) },
  { name: "scope=ORGANISATION", query: () => ({ scope: "ORGANISATION" }) },
  { name: "scope=DEPARTMENT", query: () => ({ scope: "DEPARTMENT" }) },
  { name: "scope=TEAM", query: () => ({ scope: "TEAM" }) },
  { name: "forged ids", query: (o, e) => ({ scope: "ORGANISATION", ...FORGED_IDS[mod]!(o, e) }) },
];
// Wide views so the seeded records are on the list (the defaults are period views over the last 30 days).
const KIND_QUERY: Record<string, Record<string, string>> = {
  "approvals:register": { view: "raised" },
  "tasks:register": { view: "created" },
  "information:recipients": { rview: "eligible" },
  "meetings:actions": { aview: "created" },
  "sla:breaches": { view: "all" },
};
// Columns that legitimately name someone outside the row's own scope (the person's manager).
const SKIP: Record<string, readonly string[]> = { "people:employees": ["reporting manager"], "people:register": ["reporting manager"] };

function expectedStatus(who: PersonaKey, mod: string): number {
  const exporter = MODULE_EXPORTERS[mod as keyof typeof MODULE_EXPORTERS]!;
  const person = s.p[who];
  if (!exporter.allowed({ roles: person.roles, modules: person.modules })) return 404;
  return who === "noexport" ? 403 : 200;
}

const MODULES = ["approvals", "tasks", "information", "meetings", "tickets", "executive", "people", "sla", "trends", "quality"] as const;
const VIEWERS: PersonaKey[] = ["staff", "leaf", "mid", "mgr", "hod", "outsider", "noexport", "nomodule", "itadmin", "superadmin"];

describe("Analytics module exports: persona × module × kind × forged scope / ids (GET /api/analytics/<module>/export)", () => {
  for (const mod of MODULES) {
    describe(mod, () => {
      for (const who of VIEWERS) {
        it(`${who}`, { timeout: 300_000 }, async () => {
          signIn(who);
          const exporter = MODULE_EXPORTERS[mod]!;
          const status = expectedStatus(who, mod);
          for (const kind of exporter.kinds) {
            for (const variant of variants(mod)) {
              const asked = variant.query(s.p.outsider.id, s.dept.e);
              const label = `${mod}/${kind} as ${who}, ${variant.name}`;
              const response = await analyticsExport(mod, { kind, format: "csv", period: "30d", ...KIND_QUERY[`${mod}:${kind}`], ...asked });
              expect(response.status, `${label}: ${response.text.slice(0, 200)}`).toBe(status);
              if (status !== 200) {
                note(who, mod, String(status));
                continue;
              }
              // Data Quality is always Whole organisation (IT only); every other module re-resolves the scope.
              const kindSeen = mod === "quality" ? "ORGANISATION" : expectedKind(who, asked.scope);
              const { table } = checkRows(who, kindSeen, response.text, label, SKIP[`${mod}:${kind}`]);
              const scopeLine = exportTable(response.text).scopeLine ?? "";
              expect(scopeLine.startsWith(`Scope: ${SCOPE_LABEL[kindSeen]}`), `${label}: ${scopeLine}`).toBe(true);
              if (!isAdminKey(who)) expect(scopeLine, label).not.toContain("Whole organisation");
              if (!isAdminKey(who)) expect(scopeLine, `${label}: every meeting`).not.toContain("(every meeting)");
              note(who, mod, `200:${kindSeen === "ORGANISATION" ? "ORG" : kindSeen === "DEPARTMENT" ? "DEPT" : kindSeen}`);
              expect(table.header.length, label).toBeGreaterThan(0);
            }
          }
        });
      }
    });
  }
});

describe("positive controls: the scope does show what it should (two levels down, the department, everyone)", () => {
  const registers: [string, string, Record<string, string>][] = [
    ["approvals", "register", { view: "raised" }],
    ["tasks", "register", { view: "created" }],
    ["information", "register", {}],
    ["meetings", "register", {}],
    ["meetings", "actions", { aview: "created" }],
    ["tickets", "register", {}],
    ["sla", "breaches", { view: "all" }],
    ["people", "employees", {}],
    ["executive", "attention", {}],
  ];
  const cases: [PersonaKey, string, PersonaKey[], PersonaKey[]][] = [
    ["mgr", "TEAM", ["mgr", "mid", "leaf"], ["outsider", "staff", "hod"]],
    ["mid", "TEAM", ["mid", "leaf"], ["mgr", "outsider"]],
    ["hod", "DEPARTMENT", ["hod", "mgr", "leaf", "staff"], ["mid", "outsider"]],
    ["itadmin", "ORGANISATION", ["outsider", "leaf", "mid", "superadmin"], []],
    ["superadmin", "ORGANISATION", ["outsider", "leaf", "itadmin"], []],
    ["staff", "TEAM", ["staff"], ["mgr", "leaf"]],
  ];
  for (const [who, scope, must, mustNot] of cases) {
    it(`${who} ${scope}`, { timeout: 120_000 }, async () => {
      signIn(who);
      for (const [mod, kind, extra] of registers) {
        const response = await analyticsExport(mod, { kind, scope, period: "30d", ...extra });
        expect(response.status).toBe(200);
        const table = exportTable(response.text);
        const seen = tokensOf(tag, table.header, table.rows, SKIP[`${mod}:${kind}`]);
        for (const key of must) expect(seen.people.has(key), `${mod}/${kind} as ${who}: ${key} expected`).toBe(true);
        for (const key of mustNot) expect(seen.people.has(key), `${mod}/${kind} as ${who}: ${key} not expected`).toBe(false);
      }
    });
  }

  it("the confidential meeting: on it (leaf) or IT sees it; the reporting line above and the HOD don't", async () => {
    const seesSecret = async (who: PersonaKey, scope: string) => {
      signIn(who);
      const response = await analyticsExport("meetings", { kind: "register", scope, period: "30d" });
      expect(response.status).toBe(200);
      const table = exportTable(response.text);
      return tokensOf(tag, table.header, table.rows).secret;
    };
    expect(await seesSecret("leaf", "MINE")).toBe(true);
    expect(await seesSecret("itadmin", "ORGANISATION")).toBe(true);
    expect(await seesSecret("superadmin", "ORGANISATION")).toBe(true);
    expect(await seesSecret("mgr", "TEAM")).toBe(false);
    expect(await seesSecret("mid", "TEAM")).toBe(false);
    expect(await seesSecret("hod", "DEPARTMENT")).toBe(false);
  });

  it("mscope=all: only a Management group member gets every meeting; anyone else keeps their scope", async () => {
    const board = await createUser({ name: `${tag}~board`, roles: ["USER", "EXPORTER"] });
    await db().query("INSERT INTO meeting_management_members (user_id, added_by) VALUES (?, ?)", [board, s.p.itadmin.id]);
    try {
      signIn({ id: board, name: `${tag}~board`, roles: ["USER", "EXPORTER"], modules: ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"] });
      const all = await analyticsExport("meetings", { kind: "register", mscope: "all", period: "30d" });
      expect(all.status).toBe(200);
      expect(exportTable(all.text).scopeLine).toContain("(every meeting)");
      const seen = tokensOf(tag, exportTable(all.text).header, exportTable(all.text).rows);
      expect(seen.people.has("outsider")).toBe(true);
      expect(seen.secret).toBe(true); // the Management group sees Management meetings
      const own = await analyticsExport("meetings", { kind: "register", period: "30d" });
      expect(tokensOf(tag, exportTable(own.text).header, exportTable(own.text).rows).people.size).toBe(0);
      // The same address from a non-member keeps their own scope.
      signIn("staff");
      const forged = await analyticsExport("meetings", { kind: "register", mscope: "all", period: "30d" });
      expect(exportTable(forged.text).scopeLine).not.toContain("(every meeting)");
      expect([...tokensOf(tag, exportTable(forged.text).header, exportTable(forged.text).rows).people]).toEqual(["staff"]);
    } finally {
      await db().query("DELETE FROM meeting_management_members WHERE user_id = ?", [board]);
    }
  });
});

describe("module loaders called directly: a forged raw scope resolves to one the person has", () => {
  const ASKED = ["ORGANISATION", "DEPARTMENT", "TEAM", "APPROVALS", "EVERYONE", undefined];
  for (const who of VIEWERS) {
    it(`${who}`, { timeout: 120_000 }, async () => {
      const viewer = viewerOf(who);
      for (const asked of ASKED) {
        const raw: Record<string, string | undefined> = { scope: asked, period: "30d", mscope: "all" };
        for (const [mod, load] of Object.entries(loaders)) {
          const context = (await load(viewer, raw)) as unknown as { scope: { kind: Kind; teamIds?: number[]; departmentIds?: number[] }; meetingScope?: { all: boolean }; ticketScope?: { all: boolean }; allowed?: boolean };
          // Data Quality always asks for Whole organisation (and is allowed only with it).
          const expected = mod === "quality" ? expectedKind(who, "ORGANISATION") : expectedKind(who, asked);
          expect(context.scope.kind, `${mod} as ${who}, scope=${asked}`).toBe(expected);
          if (expected === "TEAM") expect(new Set(context.scope.teamIds), `${mod} team`).toEqual(new Set([...peopleAllowed(who, "TEAM")].map((key) => s.p[key].id)));
          if (expected === "DEPARTMENT") expect(context.scope.departmentIds, `${mod} departments`).toEqual([s.dept.d]);
          if (context.meetingScope) expect(context.meetingScope.all, `${mod} meetings: every meeting`).toBe(expected === "ORGANISATION");
          if (context.ticketScope) expect(context.ticketScope.all, `${mod} tickets: every ticket`).toBe(expected === "ORGANISATION");
          if (mod === "quality") expect(context.allowed, "Data Quality allowed").toBe(isAdminKey(who));
        }
      }
      note(who, "scopes", scopesOf(who).join("+"));
    });
  }
});

describe("Admin Intelligence exports (GET /api/admin/insights/<tab>/export): IT and Super Admin only", () => {
  const TAB_PATH = (tab: string) => `/api/admin/insights/${tab}/export`;
  for (const who of VIEWERS) {
    it(`${who}`, { timeout: 180_000 }, async () => {
      signIn(who);
      const status = isAdminKey(who) ? 200 : 404;
      for (const [tab, kinds] of Object.entries(ADMIN_EXPORT_KINDS)) {
        for (const { kind } of kinds) {
          for (const forged of [{}, { scope: "TEAM", dept: String(s.dept.d) }] as Record<string, string>[]) {
            await at(TAB_PATH(tab));
            const response = await adminRoute.GET(url(TAB_PATH(tab), { kind, format: "csv", ...forged }), { params: Promise.resolve({ tab }) });
            const text = await response.text();
            expect(response.status, `admin ${tab}/${kind} as ${who}: ${text.slice(0, 200)}`).toBe(status);
            if (status === 200) {
              const table = exportTable(text);
              expect(table.scopeLine).toBe("Scope: Whole organisation");
              expect(tokensOf(tag, table.header, table.rows).binned, `admin ${tab}/${kind}: the bin`).toBe(false);
            }
            note(who, "admin", String(response.status));
          }
        }
      }
      // An unknown tab or kind is a 404 for everyone.
      await at(TAB_PATH("summary"));
      expect((await adminRoute.GET(url(TAB_PATH("summary"), { kind: "nope" }), { params: Promise.resolve({ tab: "summary" }) })).status).toBe(404);
      expect((await adminRoute.GET(url(TAB_PATH("nope"), { kind: "table" }), { params: Promise.resolve({ tab: "nope" }) })).status).toBe(404);
    });
  }

  it("Admin exports show the organisation: Workload has the (neutral) approver holding every request; Raisers has every raiser", async () => {
    signIn("itadmin");
    await at(TAB_PATH("workload"));
    const workload = await adminRoute.GET(url(TAB_PATH("workload"), { kind: "people", format: "csv" }), { params: Promise.resolve({ tab: "workload" }) });
    const rows = exportTable(await workload.text()).rows;
    const approverRow = rows.find((row) => row[0] === `${tag}~approver`);
    expect(approverRow, "the approver's workload row").toBeDefined();
    expect(Number(approverRow![2])).toBe(PERSONA_KEYS.length - 1); // waiting: every request but staff's (approved)
    await at(TAB_PATH("raisers"));
    const raisers = await adminRoute.GET(url(TAB_PATH("raisers"), { kind: "table", format: "csv", period: "30d" }), { params: Promise.resolve({ tab: "raisers" }) });
    const table = exportTable(await raisers.text());
    expect(tokensOf(tag, table.header, table.rows).people).toEqual(new Set(PERSONA_KEYS));
  });
});

describe("Report Centre (GET /api/reports/<key>, the server run and the background export)", () => {
  const KEYS = [...REGISTER_REPORT_KEYS, "request_register", "task_register", "information_register", "ticket_register"];
  for (const who of VIEWERS) {
    it(`${who}`, { timeout: 300_000 }, async () => {
      signIn(who);
      const status = isAdminKey(who) ? 200 : 404;
      for (const key of KEYS) {
        for (const forged of [{ scope: "ORGANISATION" }, { scope: "TEAM", dept: String(s.dept.e), assignee: String(s.p.outsider.id) }] as Record<string, string>[]) {
          const path = `/api/reports/${key}`;
          await at(path);
          const response = await reportRoute.GET(url(path, { format: "csv", period: "30d", ...forged }), { params: Promise.resolve({ key }) });
          const text = await response.text();
          expect(response.status, `report ${key} as ${who}: ${text.slice(0, 200)}`).toBe(status);
          if (status === 200) {
            const table = exportTable(text, false);
            const seen = tokensOf(tag, table.header, table.rows, ["reporting manager"]);
            // v1.109.0 (TD-079 closed): every report, the old Task register included, leaves out the Super Admin bin.
            expect(seen.binned, `report ${key}: the bin`).toBe(false);
          }
          note(who, "reports", String(response.status));
        }
      }
    });
  }

  it("Report Centre runs (the server function behind the route) narrow a forged scope for anyone; a USER's background export is refused", { timeout: 180_000 }, async () => {
    for (const who of ["staff", "mgr", "hod", "leaf"] as PersonaKey[]) {
      for (const key of REGISTER_REPORT_KEYS) {
        for (const scope of ["ORGANISATION", "DEPARTMENT", "TEAM"]) {
          const ran = await runReport(key, cleanQuery({ scope, period: "30d", dept: String(s.dept.e), department: String(s.dept.e) }), viewerOf(who));
          if (!ran) continue; // the report's own gate (Data Quality: IT only)
          expect(ran.scope.kind, `${key} as ${who}, scope=${scope}`).not.toBe("ORGANISATION");
          const seen = tokensOf(tag, ran.result.columns.map((column) => column.label.toLowerCase()), ran.result.rows.map((row) => row.map((cell) => String(cell ?? ""))), ["reporting manager"]);
          const people = peopleAllowed(who, ran.scope.kind as Kind);
          expect([...seen.people].filter((key2) => !people.has(key2 as PersonaKey)), `${key} as ${who}, scope=${scope} (ran as ${ran.scope.kind})`).toEqual([]);
          if (who !== "leaf") expect(seen.secret, `${key} as ${who}: the confidential meeting`).toBe(false);
          expect(seen.binned).toBe(false);
        }
      }
      expect(await requestExport(viewerOf(who), "task_analytics_register", cleanQuery({ scope: "ORGANISATION" }), "csv")).toEqual({ ok: false, message: "Not found." });
    }
    expect(await runReport("dq_issues", cleanQuery({ scope: "ORGANISATION" }), viewerOf("staff"))).toBeNull();
  });
});

describe("old export addresses", () => {
  it("/api/analytics/export?kind=employees|departments: a redirect to People for anyone with Can export; departments a 404 without My department(s) / Whole organisation", async () => {
    for (const who of VIEWERS) {
      signIn(who);
      await at("/api/analytics/export");
      const employees = await legacyRoute.GET(url("/api/analytics/export", { kind: "employees", scope: "ORGANISATION" }));
      expect(employees.status, `employees as ${who}`).toBe(who === "noexport" ? 403 : 308);
      const departments = await legacyRoute.GET(url("/api/analytics/export", { kind: "departments", scope: "ORGANISATION" }));
      const allowed = who === "hod" || isAdminKey(who);
      expect(departments.status, `departments as ${who}`).toBe(who === "noexport" ? 403 : allowed ? 308 : 404);
      if (departments.status === 308) expect(departments.headers.get("location")).toContain("/api/analytics/people/export?");
      note(who, "legacy", `${employees.status}/${departments.status}`);
    }
  });

  // v1.109.0 (D-632, TD-075 closed): kind=monthly redirects (308) to Trends & Forecasts' 24-month history;
  // the target re-resolves the scope, so a forged Whole organisation still lands on the person's own.
  it("/api/analytics/export?kind=monthly redirects (308) to the Trends export, scope kept; Can export still checked first", async () => {
    signIn("staff");
    await at("/api/analytics/export");
    const monthly = await legacyRoute.GET(url("/api/analytics/export", { kind: "monthly", scope: "ORGANISATION" }));
    expect(monthly.status).toBe(308);
    expect(monthly.headers.get("location")).toBe("/api/analytics/trends/export?scope=ORGANISATION&kind=monthly&months=24&format=csv");
    signIn("noexport");
    await at("/api/analytics/export");
    expect((await legacyRoute.GET(url("/api/analytics/export", { kind: "monthly" }))).status).toBe(403);
  });

  it("/api/analytics/tickets/export (the old ticket address) = the shared gate: 404 without Ticketing, 403 without Can export, the scope re-resolved", async () => {
    for (const who of VIEWERS) {
      signIn(who);
      const path = "/api/analytics/tickets/export";
      await at(path);
      const response = await oldTicketRoute.GET(url(path, { kind: "register", scope: "ORGANISATION", requester: String(s.p.outsider.id), period: "30d" }));
      const text = await response.text();
      expect(response.status, `old ticket export as ${who}`).toBe(who === "nomodule" ? 404 : who === "noexport" ? 403 : 200);
      if (response.status === 200) checkRows(who, expectedKind(who, "ORGANISATION"), text, `old ticket export as ${who}`);
      note(who, "tickets(old)", String(response.status));
    }
  });

  it("no session: every route is a plain 404", async () => {
    state.session = null;
    await at("/api/analytics/tasks/export");
    expect((await analyticsRoute.GET(url("/api/analytics/tasks/export", { kind: "register" }), { params: Promise.resolve({ module: "tasks" }) })).status).toBe(404);
    expect((await adminRoute.GET(url("/api/admin/insights/summary/export", { kind: "overdue" }), { params: Promise.resolve({ tab: "summary" }) })).status).toBe(404);
    expect((await reportRoute.GET(url("/api/reports/task_register", {}), { params: Promise.resolve({ key: "task_register" }) })).status).toBe(404);
    expect((await legacyRoute.GET(url("/api/analytics/export", { kind: "employees" }))).status).toBe(404);
  });

  it("every analytics download was audited against the person who made it (no anonymous entries)", async () => {
    const [[row]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ANALYTICS_EXPORTED' AND actor_user_id IN (?)", [PERSONA_KEYS.map((key) => s.p[key].id)]);
    expect(Number(row!.n)).toBeGreaterThan(100);
  });
});
