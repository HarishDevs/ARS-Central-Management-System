import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.110.0 (D-641): /users/overdue?scope=team, the WhatsApp team summary's
// button: the manager's team who have something overdue, grouped by employee;
// since v1.113.0 (D-663) the DIRECT reports by default (as the daily report),
// with a "Whole team" toggle (everyone below, D-538); the own view with its tabs; a
// person with nobody reporting to them sees their own items only. 390 and
// 1366 wide, no sideways scroll, axe. The server side (team = daily run =
// SQL, the signed PDF link) is in tests/integration/v1110-overdue-whatsapp.
// All seeded people and tasks are removed afterwards. Names are made up.
const tag = Date.now().toString(36).toUpperCase();
const login = { mgr: `E2E_TM_${tag}`, ravi: `E2E_TR_${tag}`, lata: `E2E_TL_${tag}`, calm: `E2E_TC_${tag}` };
const ids: Record<keyof typeof login, number> = { mgr: 0, ravi: 0, lata: 0, calm: 0 };
const tasks: number[] = [];
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  // CI-SHARD-1: after a client-side switch (Whole team) the page's <title> is put back a moment
  // after the new content shows; axe once ran in between ("document-title: html", CI run 51380770065).
  await expect(page).toHaveTitle(/\S/);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function noSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, "the page scrolls sideways").toBeLessThanOrEqual(client + 1);
}
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async () => {
  const connection = await db();
  try {
    const add = async (key: keyof typeof login, name: string, managerId: number | null) => {
      const [result] = await connection.query<ResultSetHeader>(
        "INSERT INTO users (login_id, name, email, sign_in_method, reporting_manager_id, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', ?, TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,MEETING')",
        [login[key], name, `${login[key].toLowerCase()}@example.test`, managerId],
      );
      await connection.query("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'USER'", [result.insertId]);
      ids[key] = result.insertId;
    };
    await add("mgr", "Mira Manager", null);
    await add("ravi", "Ravi Report", ids.mgr);
    await add("lata", "Lata Level", ids.ravi); // two levels below Mira
    await add("calm", "Calm Colleague", ids.mgr); // nothing overdue
    const [[general]] = await connection.query<RowDataPacket[]>("SELECT v.id FROM module_types mt JOIN module_type_versions v ON v.type_id = mt.id AND v.status = 'PUBLISHED' WHERE mt.module = 'TASK' AND mt.code = 'GENERAL' LIMIT 1");
    const task = async (who: number, title: string, days: number) => {
      const [result] = await connection.query<ResultSetHeader>(
        "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json) VALUES (?, ?, ?, 'HIGH', 'OPEN', ?, ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY), '{}')",
        [`TM-${tag}-${tasks.length + 1}`, general!.id, title, ids.mgr, who, ids.mgr, days],
      );
      tasks.push(result.insertId);
    };
    await task(ids.ravi, `Sample stock report ${tag}`, 4);
    await task(ids.ravi, `Sample supplier list ${tag}`, 2);
    await task(ids.lata, `Sample rack layout ${tag}`, 6);
    await task(ids.mgr, `Sample budget review ${tag}`, 1);
  } finally {
    await connection.end();
  }
});

test.afterAll(async () => {
  const connection = await db();
  try {
    if (tasks.length) await connection.query("DELETE FROM tasks WHERE id IN (?)", [tasks]);
    const people = Object.values(ids).filter(Boolean);
    if (people.length) {
      await connection.query("UPDATE users SET reporting_manager_id = NULL, active = FALSE WHERE id IN (?)", [people]);
      await connection.query("DELETE FROM user_roles WHERE user_id IN (?)", [people]);
    }
  } finally {
    await connection.end();
  }
});

for (const width of [1366, 390]) {
  test(`a manager's team view at ${width}: direct reports with overdue items by default (D-663), Whole team on the toggle`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 });
    await as(context, login.mgr);
    await page.goto("/users/overdue?scope=team");
    await expect(page.getByRole("heading", { name: "My team's overdue items", level: 1 })).toBeVisible();
    const team = page.getByTestId("overdue-team");
    await expect(team).toHaveAttribute("data-reach", "DIRECT");
    const summary = team.getByTestId("overdue-team-table");
    await expect(summary.getByRole("rowheader", { name: "Ravi Report" })).toBeVisible();
    // Lata reports to Ravi (skip-level for Mira): not in Mira's direct-reports report
    await expect(summary.getByRole("rowheader", { name: "Lata Level" })).toHaveCount(0);
    await expect(team).not.toContainText(`Sample rack layout ${tag}`);
    await expect(summary).not.toContainText("Calm Colleague");
    await expect(summary.getByRole("columnheader", { name: "Reports To" })).toHaveCount(0);
    await expect(team.getByText("your direct reports")).toBeVisible();
    // their own items are in their own report: not a row of the team
    await expect(summary.getByRole("rowheader", { name: "Mira Manager" })).toHaveCount(0);
    await expect(team.getByRole("heading", { name: "Ravi Report (2)" })).toBeVisible();
    await expect(page.getByTestId("overdue-scope").getByRole("link", { name: "My team" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("overdue-team-reach").getByRole("link", { name: "Direct reports" })).toHaveAttribute("aria-current", "page");
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
    await shot(page, `overdue-team-direct-${width}`);
    const pdf = await page.request.get("/api/overdue-report/pdf?scope=team");
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");

    // Whole team (D-538): everyone below, with Reports To
    await page.getByTestId("overdue-team-reach").getByRole("link", { name: "Whole team" }).click();
    await expect(page).toHaveURL(/scope=team&team=whole/);
    const whole = page.getByTestId("overdue-team");
    await expect(whole).toHaveAttribute("data-reach", "WHOLE_TEAM");
    await expect(whole.getByTestId("overdue-team-table").getByRole("rowheader", { name: "Lata Level" })).toBeVisible();
    await expect(whole.getByText("Reports to Ravi Report")).toBeVisible();
    await expect(whole.getByText(`Sample rack layout ${tag}`)).toBeVisible();
    await expect(page.getByTestId("overdue-team-pdf")).toHaveAttribute("href", "/api/overdue-report/pdf?scope=team&team=whole");
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
    await shot(page, `overdue-team-whole-${width}`);
  });

  test(`the own view at ${width} with the Mine / My team tabs`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 });
    await as(context, login.mgr);
    await page.goto("/users/overdue");
    await expect(page.getByRole("heading", { name: "My overdue items", level: 1 })).toBeVisible();
    await expect(page.getByTestId("overdue-report").getByText(`Sample budget review ${tag}`)).toBeVisible();
    await expect(page.getByTestId("overdue-report")).not.toContainText(`Sample stock report ${tag}`);
    await expect(page.getByTestId("overdue-scope").getByRole("link", { name: "Mine" })).toHaveAttribute("aria-current", "page");
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
    await shot(page, `overdue-own-${width}`);
  });
}

test("a person with nobody reporting to them sees their own items only", async ({ page, context }) => {
  await as(context, login.lata);
  await page.goto("/users/overdue?scope=team");
  await expect(page.getByRole("heading", { name: "My overdue items", level: 1 })).toBeVisible();
  await expect(page.getByTestId("overdue-no-team")).toBeVisible();
  await expect(page.getByTestId("overdue-team")).toHaveCount(0);
  await expect(page.getByTestId("overdue-report").getByText(`Sample rack layout ${tag}`)).toBeVisible();
  await expect(page.getByTestId("overdue-scope")).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  expect((await page.request.get("/api/overdue-report/pdf?scope=team")).status()).toBe(404);

  // A middle manager's team is their direct reports: Ravi sees Lata, never Mira's other people.
  await as(context, login.ravi);
  await page.goto("/users/overdue?scope=team");
  const summary = page.getByTestId("overdue-team-table");
  await expect(summary.getByRole("rowheader", { name: "Lata Level" })).toBeVisible();
  await expect(summary.getByRole("rowheader", { name: "Ravi Report" })).toHaveCount(0);
  await expect(summary).not.toContainText("Mira Manager");
});

test("signed out: the page goes to sign-in, and a made-up PDF link is a 404", async ({ page, context }) => {
  await context.clearCookies();
  const response = await page.goto("/users/overdue?scope=team");
  expect(page.url()).toContain("/login");
  expect(response?.status()).toBeLessThan(500);
  expect((await page.request.get(`/api/overdue-file/${"A".repeat(43)}`)).status()).toBe(404);
});

test("Super Admin: the channel setting (Email by default), the team PDF preview and WhatsApp it to me", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto("/superadmin/security/general");
  await expect(page.getByTestId("settings-general").getByLabel(/Overdue report channel/)).toHaveValue("EMAIL");
  const panel = page.getByTestId("overdue-preview");
  await panel.getByLabel("Person", { exact: true }).selectOption(String(ids.mgr));
  await expect(panel.getByTestId("overdue-preview-team-pdf")).toHaveAttribute("href", `/api/superadmin/overdue-report/preview?userId=${ids.mgr}&format=team-pdf`);
  const pdf = await page.request.get(`/api/superadmin/overdue-report/preview?userId=${ids.mgr}&format=team-pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  if (process.env.E2E_SHOTS_DIR) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${process.env.E2E_SHOTS_DIR}/sample-team-overdue-report-test-data.pdf`, await pdf.body());
  }
  const whatsapp = page.getByTestId("overdue-preview-whatsapp");
  await whatsapp.getByLabel(/Their team summary/).check();
  await whatsapp.getByRole("button", { name: "WhatsApp it to me" }).click();
  // CEOITBox isn't set up in the e2e server and the Super Admin has no number: it says so; nothing goes to the manager.
  await expect(whatsapp.getByText(/no WhatsApp number|Couldn't send the WhatsApp preview|sent to your WhatsApp/)).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.goto("/superadmin/connections/whatsapp");
  await expect(page.getByTestId("settings-whatsapp").getByLabel(/Overdue team summary template/)).toHaveValue("ars_overdue_team_summary_v1");
});

// v1.113.0 (D-664): an IT Admin sets "Team reports cover" on Admin → Users;
// the manager's team page and team PDF follow it; the list shows and filters
// it; the person sees it on their profile. Restored to DIRECT afterwards.
test("Admin → Users: Team reports cover = Whole team; the team page and PDF follow it", async ({ page, context }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await as(context, "E2E_ADMIN");
  await page.goto(`/admin/users/${ids.mgr}`);
  await expect(page.getByTestId("user-team-report-scope")).toHaveText("Direct reports only");
  const select = page.getByTestId("team-report-scope");
  await expect(select).toHaveValue("DIRECT");
  await select.selectOption("WHOLE_TEAM");
  await select.scrollIntoViewIfNeeded();
  await shot(page, "admin-user-team-reports-setting");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("user-team-report-scope")).toHaveText("Whole team (every level)");
  await expect(page.getByTestId("team-report-scope")).toHaveValue("WHOLE_TEAM");
  expect(await axe(page)).toEqual([]);
  await page.goto(`/admin/users?q=${login.mgr}&team=WHOLE_TEAM`);
  await expect(page.getByRole("row").filter({ hasText: login.mgr })).toHaveCount(1);
  await page.goto(`/admin/users?q=${login.mgr}&team=DIRECT`);
  await expect(page.getByRole("row").filter({ hasText: login.mgr })).toHaveCount(0);

  try {
    await as(context, login.mgr);
    await page.goto("/users/overdue?scope=team");
    const team = page.getByTestId("overdue-team");
    await expect(team).toHaveAttribute("data-reach", "WHOLE_TEAM");
    await expect(team.getByTestId("overdue-team-table").getByRole("rowheader", { name: "Lata Level" })).toBeVisible();
    await expect(team.getByText("everyone who reports to you, at every level")).toBeVisible();
    await expect(page.getByTestId("overdue-team-reach").getByRole("link", { name: /Whole team/ })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("overdue-team-reach").getByRole("link", { name: /Whole team/ })).toContainText("your setting");
    const pdf = await page.request.get("/api/overdue-report/pdf?scope=team");
    expect(pdf.status()).toBe(200);
    const direct = await page.request.get("/api/overdue-report/pdf?scope=team&team=direct");
    expect(direct.status()).toBe(200);
    if (SHOTS) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(`${SHOTS}/team-overdue-report-whole-team.pdf`, await pdf.body());
      writeFileSync(`${SHOTS}/team-overdue-report-direct-reports.pdf`, await direct.body());
    }
    await page.goto("/users/profile");
    await expect(page.getByTestId("profile-team-report-scope")).toContainText("Whole team (every level)");
  } finally {
    const connection = await db();
    try {
      await connection.query("UPDATE users SET team_report_scope = 'DIRECT' WHERE id = ?", [ids.mgr]);
    } finally {
      await connection.end();
    }
  }
});
