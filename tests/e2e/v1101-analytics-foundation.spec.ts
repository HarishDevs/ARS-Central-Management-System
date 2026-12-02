import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.101.0 (D-532..D-541, owner's Analytics redesign, Stage 2): the shared
// Analytics foundation on the real screens. Old addresses redirect to the
// module addresses (filters kept); the sidebar's Analytics group; Ticket
// Analytics on the shared shell (filter toolbar with chips, Back / Forward,
// saved views, the shared export route); My team for a person with nobody
// below them; the meeting action-age table keeps its count column at 1440 px
// (audit bug 1); no sideways page scroll at 1920 / 1440 / 1024 / 768 / 390.
// Data: one ticket form of its own with 12 tickets, seeded by SQL.
const stamp = Date.now().toString(36).toUpperCase();
const formName = `E2E V1101 Scanner ${stamp}`;
const SHOTS = process.env.V1101_SHOTS;
const WIDE = "period=custom&from=2026-01-01&to=2030-12-31";
let typeId = 0;
let hardwareId = 0;
// The people this file gave a module to (only those lose it again afterwards; other files rely on theirs).
const granted: Record<"TICKET" | "MEETING", number[]> = { TICKET: [], MEETING: [] };

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
const tickets = (extra = "") => `/users/analytics/tickets?scope=ORGANISATION&${WIDE}&cat=${hardwareId}&form=${typeId}${extra}`;

test.beforeAll(async () => {
  const conn = await db();
  try {
    for (const code of ["TICKET", "MEETING"] as const) {
      const [missing] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE login_id LIKE 'E2E%' AND NOT FIND_IN_SET(?, COALESCE(module_access, ''))", [code]);
      granted[code] = missing.map((row) => Number(row.id));
      if (granted[code].length) await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), ?) WHERE id IN (?)", [code, granted[code]]);
    }
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id, department_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const [[hardware]] = await conn.query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
    hardwareId = Number(hardware!.id);
    const [type] = await conn.query<ResultSetHeader>("INSERT INTO module_types (module, code, name) VALUES ('TICKET', ?, ?)", [`E2E_V1101_${stamp}`, formName]);
    typeId = type.insertId;
    const [version] = await conn.query<ResultSetHeader>(
      "INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, published_at) VALUES (?, 1, 'PUBLISHED', '[]', ?, CURRENT_TIMESTAMP)",
      [typeId, JSON.stringify({ access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true })],
    );
    await conn.query("INSERT INTO ticket_request_types (type_id, category_id) VALUES (?, ?)", [typeId, hardwareId]);
    const statuses = ["NEW", "ASSIGNED", "IN_PROGRESS", "AWAITING_CONFIRMATION", "REOPENED", "CLOSED"] as const;
    const priorities = ["URGENT", "HIGH", "NORMAL"] as const;
    for (let index = 0; index < 12; index += 1) {
      const status = statuses[index % statuses.length]!;
      const requester = index % 3 === 0 ? "E2E_STAFF" : "E2E_REQ";
      const assignee = status === "NEW" ? null : index % 2 ? id("E2E_HOD") : id("E2E_ADMIN");
      const finished = status === "AWAITING_CONFIRMATION" || status === "CLOSED";
      const minutesAgo = (minutes: number | null) => (minutes === null ? "NULL" : `UTC_TIMESTAMP() - INTERVAL ${Math.round(minutes)} MINUTE`);
      await conn.query(
        `INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, requester_department_id, priority, status, close_kind, required_on, assignee_id, due_at, submitted_at, first_response_at, assigned_at, resolved_at, closed_at, reopen_count, submission_key)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, DATE(UTC_TIMESTAMP() + INTERVAL 2 DAY), ?, ${minutesAgo(index % 3 === 1 ? 120 : -48 * 60)}, ${minutesAgo(180 + index)}, ${minutesAgo(assignee ? 90 + index : null)}, ${minutesAgo(assignee ? 90 + index : null)}, ${minutesAgo(finished ? 30 : null)}, ${minutesAgo(status === "CLOSED" ? 10 : null)}, ?, ?)`,
        [`E2E-V1101-${stamp}-${String(index + 1).padStart(3, "0")}`, hardwareId, version.insertId, `V1101 scanner ${index + 1}`, id(requester), people.find((row) => row.login_id === requester)!.department_id, priorities[index % priorities.length], status, status === "CLOSED" ? "CONFIRMED" : null, assignee, status === "REOPENED" ? 1 : 0, `e2e-v1101-${stamp}-${index}`],
      );
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    for (const code of ["TICKET", "MEETING"] as const) {
      if (granted[code].length) await conn.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), CONCAT(',', ?, ','), ',')) WHERE id IN (?)", [code, granted[code]]);
    }
    await conn.query("DELETE FROM analytics_views WHERE target = 'analytics_tickets' AND name LIKE 'E2E V1101%'");
  } finally {
    await conn.end();
  }
});

test("old Analytics addresses redirect to the module addresses, keeping every filter", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto("/users/analytics");
  await expect(page).toHaveURL(/\/users\/analytics\/executive$/);
  await page.goto(`/users/analytics?board=tickets&scope=ORGANISATION&${WIDE}&cat=${hardwareId}&tab=status`);
  await expect(page).toHaveURL(new RegExp(`/users/analytics/tickets\\?scope=ORGANISATION&period=custom&from=2026-01-01&to=2030-12-31&cat=${hardwareId}&tab=status$`));
  await expect(page.getByTestId("ticket-tab-status")).toHaveAttribute("aria-current", "page");
  await page.goto("/users/analytics?board=employees&period=90d");
  await expect(page).toHaveURL(/\/users\/analytics\/people\?period=90d&tab=employees$/);
  await page.goto("/users/analytics?status=APPROVED&period=7d");
  await expect(page).toHaveURL(/\/users\/analytics\/approvals\?status=APPROVED&period=7d$/);
  await page.goto("/admin/insights/analytics?board=departments");
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/people\?tab=departments$/);
  // An address that isn't a module is a 404 (the registry decides).
  const missing = await page.goto("/users/analytics/everything");
  expect(missing?.status()).toBe(404);
});

// Analytics allows 40 page loads a minute per person (C04): the tests below share the load out.
test("the sidebar's Analytics group lists the modules; Tickets opens on the shared shell", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/users/analytics/executive");
  const nav = page.getByRole("navigation", { name: /main|sidebar|primary/i }).first();
  for (const label of ["Executive", "Approvals", "Tickets", "People & Departments", "Data Quality"]) await expect(nav.getByRole("link", { name: label, exact: true })).toBeAttached();
  await page.goto(tickets());
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "tickets");
  await expect(page.getByTestId("detail-nav").or(page.getByRole("navigation", { name: /breadcrumb/i })).first()).toContainText("Analytics");
  await expect(page.getByTestId("kpi-raised")).toContainText("12");
  await expect(page.getByTestId("kpi-raised")).toHaveAttribute("data-metric", "k_raised");
  await expect(page.getByTestId("center-refreshed")).toContainText("As of");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tickets-desktop-1440.png`, fullPage: true });
});

test("filters: Apply, chips that remove one filter, Reset, Back and Forward", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/users/analytics/tickets?scope=ORGANISATION&${WIDE}&form=${typeId}`);
  await page.getByTestId("tf-prio").selectOption("URGENT");
  await page.getByTestId("tf-apply").click();
  await expect(page).toHaveURL(/prio=URGENT/);
  await expect(page.getByTestId("kpi-raised")).toContainText("4"); // every third of 12 is Urgent
  const chips = page.getByTestId("filter-chip");
  await expect(chips.filter({ hasText: /^Priority: / })).toHaveCount(1);
  await expect(chips.filter({ hasText: "Ticket form:" })).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/prio=URGENT/);
  await expect(page.getByTestId("kpi-raised")).toContainText("12");
  await page.goForward();
  await expect(page).toHaveURL(/prio=URGENT/);
  await chips.filter({ hasText: /^Priority: / }).click();
  await expect(page).not.toHaveURL(/prio=/);
  await expect(page.getByTestId("kpi-raised")).toContainText("12");
  await page.getByTestId("tf-reset").click();
  await expect(page).toHaveURL(/\/users\/analytics\/tickets$/);
});

test("saved views on a module: save the filters, then open them again", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(tickets("&prio=HIGH&tab=status"));
  await page.getByTestId("saved-view-menu").locator("summary").first().click();
  await page.getByTestId("save-view").click();
  await page.getByPlaceholder(/Purchase, this quarter/).fill(`E2E V1101 ${stamp}`);
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText(`Saved "E2E V1101 ${stamp}".`)).toBeVisible();
  await page.goto(tickets());
  await page.getByTestId("saved-view-menu").locator("summary").first().click();
  await page.getByTestId("saved-view-menu").getByRole("link", { name: `E2E V1101 ${stamp}` }).click();
  await expect(page).toHaveURL(/prio=HIGH/);
  await expect(page).toHaveURL(/tab=status/);
  await expect(page.getByTestId("ticket-tab-status")).toHaveAttribute("aria-current", "page");
});

test("exports go through the shared export route with the page's filters", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto(tickets("&tab=register"));
  const href = await page.getByTestId("export-register-csv").getAttribute("href");
  expect(href).toMatch(/^\/api\/analytics\/tickets\/export\?/);
  expect(href).toContain(`form=${typeId}`);
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain(`E2E-V1101-${stamp}-001`);
});

test("My team is offered to someone with nobody below them (their own records)", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.goto("/users/analytics/tickets?scope=TEAM");
  await expect(page.getByTestId("tf-scope")).toHaveValue("TEAM");
  await expect(page.getByTestId("ticket-analytics")).toContainText("all levels");
});

test("Meeting analytics: the action-age table keeps its count column at 1440 px (audit bug 1)", async ({ page, context }) => {
  await as(context, "E2E_HOD");
  await page.setViewportSize({ width: 1440, height: 1000 });
  // v1.103.0 (D-562, intended change): the table is on Meeting Analytics' Attendance & Actions tab.
  await page.goto("/users/analytics/meetings?scope=ORGANISATION&tab=actions");
  const section = page.getByRole("region", { name: "Open action items by age (now)" });
  await section.scrollIntoViewIfNeeded().catch(() => undefined);
  const header = section.getByRole("columnheader", { name: /Actions/ });
  await expect(header).toBeAttached();
  const clipped = await section.locator(".overflow-x-auto").first().evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(clipped).toBeLessThanOrEqual(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/meetings-desktop-1440.png`, fullPage: true });
});

test("no sideways page scroll at 1920, 1440, 1024, 768 and 390", async ({ page, context }) => {
  // The requester's manager: My team (the requester's tickets) is realistic data for the screenshots.
  await as(context, "E2E_MGR");
  const mine = `/users/analytics/tickets?scope=TEAM&${WIDE}&form=${typeId}`;
  for (const [width, height] of [
    [1920, 1080],
    [1440, 1000],
    [1024, 900],
    [768, 1000],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(mine);
    await expect(page.getByTestId("ticket-analytics")).toBeVisible();
    await noSidewaysScroll(page);
    if (SHOTS && (width === 1440 || width === 390)) await page.screenshot({ path: `${SHOTS}/tickets-team-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    if (width === 1440 || width === 390) {
      await page.goto(`${mine}&tab=register`);
      await noSidewaysScroll(page);
      await page.goto("/users/analytics/tasks?scope=TEAM");
      await noSidewaysScroll(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/tasks-team-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
  // Phone: the filters fold into a sheet behind a Filters button.
  await page.goto(mine);
  await expect(page.getByTestId("ticket-filters-toggle")).toBeVisible();
  await expect(page.getByTestId("tf-apply")).toBeHidden();
  await page.getByTestId("ticket-filters-toggle").click();
  await expect(page.getByTestId("tf-apply")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tickets-phone-390-filters.png` });
});
