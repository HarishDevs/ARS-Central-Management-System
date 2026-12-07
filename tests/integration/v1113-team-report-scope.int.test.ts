import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { bulkSetTeamReportScope, updateUser } from "@/server/admin/users";
import { getUserForAdmin, listUsersForAdmin } from "@/lib/db/repositories/admin-users.repository";
import type { ParsedUserInput } from "@/server/admin/user-input";
import { checkImport, currentDataCsv, runImport } from "@/server/import/service";
import { parseCsv } from "@/server/import/csv";
import { availableScopes } from "@/server/analytics/scope";
import { sentTo } from "@/server/reports/schedules";
import { buildTeamReport, loadTeamMembers } from "@/server/reports/overdue/service";
import { createUser } from "./helpers";

// v1.113.0 (D-664): the per-person "Team reports cover" setting on MySQL: the
// column default, the admin edit and the bulk change (both audited), the
// Excel/CSV round trip, the team loader and the scope a SENT report (a
// schedule, an alert) uses. All names are made up.
const tag = Date.now().toString(36).toUpperCase();
const itAdmin = (id: number) => ({ id, roles: ["USER", "IT_ADMIN"] as const, sessionId: "trs", ipAddress: null });
const db = () => getDbPool();
const u = {} as Record<"admin" | "superAdmin" | "boss" | "mgr" | "a" | "c", number>;

async function input(id: number, change: Partial<ParsedUserInput> = {}): Promise<ParsedUserInput> {
  const user = (await getUserForAdmin(id))!;
  return {
    loginId: user.loginId,
    name: user.name,
    email: user.email,
    whatsappNumber: user.whatsappNumber,
    departmentId: user.departmentId,
    designationId: user.designationId,
    reportingManagerId: user.reportingManagerId,
    signInMethod: user.signInMethod,
    roles: user.roles,
    ...change,
  };
}
async function audits(id: number): Promise<{ action: string; metadata: Record<string, unknown> }[]> {
  const [rows] = await db().query<RowDataPacket[]>("SELECT action, metadata_json FROM audit_logs WHERE entity_type = 'USER' AND entity_id = ? ORDER BY id", [String(id)]);
  return rows.map((row) => ({ action: row.action as string, metadata: typeof row.metadata_json === "string" ? JSON.parse(row.metadata_json) : row.metadata_json }));
}
// One CSV line (quoted when needed), as Excel writes it.
const line = (cells: readonly string[]) => cells.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(",");
const scopeOf = async (id: number) => (await getUserForAdmin(id))!.teamReportScope;

beforeAll(async () => {
  u.admin = await createUser({ name: `TRS Admin ${tag}`, roles: ["USER", "IT_ADMIN"] });
  u.superAdmin = await createUser({ name: `TRS Super ${tag}`, roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] });
  u.boss = await createUser({ name: `TRS Boss ${tag}` });
  u.mgr = await createUser({ name: `TRS Manager ${tag}`, managerId: u.boss });
  u.a = await createUser({ name: `TRS Asha ${tag}`, managerId: u.mgr });
  u.c = await createUser({ name: `TRS Chetan ${tag}`, managerId: u.a }); // skip-level below mgr
});

afterAll(async () => {
  await getDbPool().end();
});

describe("the column", () => {
  it("everyone starts on DIRECT (the default)", async () => {
    for (const id of Object.values(u)) expect(await scopeOf(id)).toBe("DIRECT");
  });
});

describe("Admin → Users: edit and bulk change, audited", () => {
  it("the edit form saves it and the audit shows before / after", async () => {
    expect((await updateUser(u.mgr, await input(u.mgr, { teamReportScope: "WHOLE_TEAM" }), itAdmin(u.admin))).ok).toBe(true);
    expect(await scopeOf(u.mgr)).toBe("WHOLE_TEAM");
    const last = (await audits(u.mgr)).at(-1)!;
    expect(last.action).toBe("USER_UPDATED");
    expect((last.metadata.changes as Record<string, unknown>).teamReportScope).toEqual({ before: "DIRECT", after: "WHOLE_TEAM" });
  });

  it("a form without the field leaves it as it is", async () => {
    expect((await updateUser(u.mgr, await input(u.mgr, { name: `TRS Manager R ${tag}` }), itAdmin(u.admin))).ok).toBe(true);
    expect(await scopeOf(u.mgr)).toBe("WHOLE_TEAM");
  });

  it("the users list filters by it", async () => {
    const { items } = await listUsersForAdmin({ search: tag, status: "all", teamReportScope: "WHOLE_TEAM" }, { limit: 50, offset: 0 });
    expect(items.map((item) => item.id)).toEqual([u.mgr]);
    expect(items[0]!.teamReportScope).toBe("WHOLE_TEAM");
  });

  it("the bulk change: changed, already-on and the Super Admin (refused for an IT Admin) counted; each change audited", async () => {
    const result = await bulkSetTeamReportScope([u.boss, u.mgr, u.superAdmin], "WHOLE_TEAM", itAdmin(u.admin));
    expect(result.changed).toBe(1);
    expect(result.unchanged).toBe(1);
    expect([...result.refused.values()].reduce((sum, n) => sum + n, 0)).toBe(1);
    expect(await scopeOf(u.boss)).toBe("WHOLE_TEAM");
    expect(await scopeOf(u.superAdmin)).toBe("DIRECT");
    const last = (await audits(u.boss)).at(-1)!;
    expect(last).toMatchObject({ action: "USER_UPDATED", metadata: { source: "BULK_TEAM_REPORT_SCOPE", changes: { teamReportScope: { before: "DIRECT", after: "WHOLE_TEAM" } } } });
    await bulkSetTeamReportScope([u.boss, u.mgr], "DIRECT", itAdmin(u.admin));
    expect(await scopeOf(u.mgr)).toBe("DIRECT");
  });
});

describe("Excel / CSV import and export", () => {
  it("the export has the column with each person's value; importing it back changes nothing", async () => {
    await db().query("UPDATE users SET team_report_scope = 'WHOLE_TEAM' WHERE id = ?", [u.boss]);
    const csv = await currentDataCsv("users");
    const { header, rows } = parseCsv(csv);
    expect(header.at(-1)).toBe("team_report_scope");
    const login = (await getUserForAdmin(u.boss))!.loginId;
    const bossRow = rows.find((row) => row.cells[0] === login)!.cells;
    expect(bossRow.at(-1)).toBe("WHOLE_TEAM");
    const plan = await checkImport("users", [line(header), line(bossRow)].join("\n"), itAdmin(u.admin));
    expect(plan.summary).toMatchObject({ update: 0, error: 0 });
  });

  it("a written value is set (audited by the import); an empty one keeps the current value; a wrong one is an error", async () => {
    const login = (await getUserForAdmin(u.a))!.loginId;
    const { header, rows } = parseCsv(await currentDataCsv("users"));
    const row = rows.find((candidate) => candidate.cells[0] === login)!.cells;
    const withValue = (value: string) => [line(header), line([...row.slice(0, -1), value])].join("\n");

    expect((await runImport("users", withValue("whole team"), "trs.csv", itAdmin(u.admin))).ok).toBe(true);
    expect(await scopeOf(u.a)).toBe("WHOLE_TEAM");
    expect(await checkImport("users", withValue(""), itAdmin(u.admin))).toMatchObject({ summary: { update: 0, error: 0 } });
    expect((await runImport("users", withValue(""), "trs.csv", itAdmin(u.admin))).ok).toBe(true);
    expect(await scopeOf(u.a)).toBe("WHOLE_TEAM");
    const bad = await checkImport("users", withValue("EVERYONE"), itAdmin(u.admin));
    expect(bad.summary.error).toBe(1);
    expect(JSON.stringify(bad)).toContain("Write DIRECT or WHOLE_TEAM, or leave it empty.");
    expect((await runImport("users", withValue("DIRECT"), "trs.csv", itAdmin(u.admin))).ok).toBe(true);
    expect(await scopeOf(u.a)).toBe("DIRECT");
  });
});

describe("who a team report covers", () => {
  it("DIRECT: direct reports only (the skip-level person is out); WHOLE_TEAM: every level", async () => {
    await db().query("UPDATE users SET team_report_scope = 'DIRECT' WHERE id = ?", [u.boss]);
    expect((await loadTeamMembers(u.boss)).map((member) => member.id)).toEqual([u.mgr]);
    expect((await buildTeamReport(u.boss)).reach).toBe("DIRECT");
    await db().query("UPDATE users SET team_report_scope = 'WHOLE_TEAM' WHERE id = ?", [u.boss]);
    expect((await buildTeamReport(u.boss)).reach).toBe("WHOLE_TEAM");
    const whole = (await loadTeamMembers(u.boss, undefined, undefined, "WHOLE_TEAM")).map((member) => member.id).sort((x, y) => x - y);
    expect(whole).toEqual([u.mgr, u.a, u.c].sort((x, y) => x - y));
  });

  it("a SENT report (schedule, alert) uses the recipient's setting; interactive Analytics keeps the whole line", async () => {
    const team = async (viewer: Parameters<typeof availableScopes>[0]) => (await availableScopes(viewer)).find((scope) => scope.kind === "TEAM")!;
    const direct = await team(sentTo({ id: u.mgr, roles: ["USER"], teamReportScope: "DIRECT" }));
    expect([...direct.teamIds!].sort((x, y) => x - y)).toEqual([u.mgr, u.a].sort((x, y) => x - y));
    expect(direct.label).toBe("My team (direct reports)");
    const whole = await team(sentTo({ id: u.mgr, roles: ["USER"], teamReportScope: "WHOLE_TEAM" }));
    expect([...whole.teamIds!].sort((x, y) => x - y)).toEqual([u.mgr, u.a, u.c].sort((x, y) => x - y));
    const page = await team({ id: u.mgr, roles: ["USER"] });
    expect([...page.teamIds!].sort((x, y) => x - y)).toEqual([u.mgr, u.a, u.c].sort((x, y) => x - y));
    expect(page.label).toBe("My team");
  });
});
