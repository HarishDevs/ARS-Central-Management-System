import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.99.0 (D-506..D-516, owner's Ticket Analytics brief and mockups 99–105):
// the redesigned Ticket board on the real screens: five tabs, the Apply-based
// filter bar (Category narrows Ticket form), Group by, the one Status table and
// the one Performance table with Total rows, server-side register pages, sort,
// search, Back keeps the state, drill-downs, export, and the phone layout with
// no sideways scroll. The data: one form of its own with 25 tickets seeded by SQL.

const stamp = Date.now().toString(36).toUpperCase();
const formName = `E2E V199 Printer ${stamp}`;
const SHOTS = process.env.V199_SHOTS ?? "test-results/v199";
const WIDE = "period=custom&from=2026-01-01&to=2030-12-31";
let typeId = 0;
let hardwareId = 0;
const ticketNos: string[] = [];

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

test.beforeAll(async () => {
  const conn = await db();
  try {
    await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), 'TICKET') WHERE login_id LIKE 'E2E%' AND NOT FIND_IN_SET('TICKET', module_access)");
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id, department_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const dept = (login: string) => people.find((row) => row.login_id === login)!.department_id as number | null;
    const [[hardware]] = await conn.query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
    hardwareId = Number(hardware!.id);
    const [type] = await conn.query<ResultSetHeader>("INSERT INTO module_types (module, code, name) VALUES ('TICKET', ?, ?)", [`E2E_V199_${stamp}`, formName]);
    typeId = type.insertId;
    const [version] = await conn.query<ResultSetHeader>(
      "INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, published_at) VALUES (?, 1, 'PUBLISHED', '[]', ?, CURRENT_TIMESTAMP)",
      [typeId, JSON.stringify({ access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true })],
    );
    await conn.query("INSERT INTO ticket_request_types (type_id, category_id) VALUES (?, ?)", [typeId, hardwareId]);
    await conn.query("INSERT INTO ticket_coordinators (type_id, user_id) VALUES (?, ?)", [typeId, id("E2E_MGR")]);
    // 25 tickets in the last few hours: a mix of statuses, priorities, assignees and dues.
    const statuses = ["NEW", "ASSIGNED", "IN_PROGRESS", "AWAITING_CONFIRMATION", "REOPENED", "CLOSED"] as const;
    const priorities = ["URGENT", "HIGH", "IMPORTANT", "ELEVATED", "NORMAL"] as const;
    for (let index = 0; index < 25; index += 1) {
      const status = statuses[index % statuses.length]!;
      const requester = index % 3 === 0 ? "E2E_STAFF" : "E2E_REQ";
      const assignee = status === "NEW" ? null : index % 2 ? id("E2E_HOD") : id("E2E_ADMIN");
      const finished = status === "AWAITING_CONFIRMATION" || status === "CLOSED";
      const no = `E2E-V199-${stamp}-${String(index + 1).padStart(3, "0")}`;
      ticketNos.push(no);
      // Times are worked out by MySQL in UTC (the app stores UTC; this connection has no time zone set).
      const minutesAgo = (minutes: number | null) => (minutes === null ? "NULL" : `UTC_TIMESTAMP() - INTERVAL ${Math.round(minutes)} MINUTE`);
      await conn.query(
        `INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, requester_department_id, priority, status, close_kind, required_on, assignee_id, due_at, submitted_at, first_response_at, assigned_at, resolved_at, closed_at, reopen_count, submission_key)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, DATE(UTC_TIMESTAMP() + INTERVAL 2 DAY), ?, ${minutesAgo(index % 3 === 1 ? 120 : -48 * 60)}, ${minutesAgo(120 + index)}, ${minutesAgo(assignee ? 60 + index : null)}, ${minutesAgo(assignee ? 60 + index : null)}, ${minutesAgo(finished ? 30 : null)}, ${minutesAgo(status === "CLOSED" ? 10 : null)}, ?, ?)`,
        [
          no,
          hardwareId,
          version.insertId,
          `V199 printer ${index + 1} ${index === 7 ? "paper jam" : "toner"}`,
          id(requester),
          dept(requester),
          priorities[index % priorities.length],
          status,
          status === "CLOSED" ? (index % 4 === 0 ? "AUTO" : "CONFIRMED") : null,
          assignee,
          status === "REOPENED" ? 1 : 0,
          `e2e-v199-${stamp}-${index}`,
        ],
      );
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), ',TICKET,', ',')) WHERE login_id LIKE 'E2E%' AND FIND_IN_SET('TICKET', module_access)");
  } finally {
    await conn.end();
  }
});

const board = (extra = "") => `/users/analytics?board=tickets&scope=ORGANISATION&${WIDE}&cat=${hardwareId}&form=${typeId}${extra}`;
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("five tabs; This month by default; the Overview has the KPI cards, charts and the top overdue", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/users/analytics?board=tickets");
  await expect(page.getByRole("heading", { name: "Ticket Analytics", level: 1 })).toBeVisible();
  await expect(page.getByTestId("tf-period")).toHaveValue("this_month");
  for (const tab of ["overview", "status", "performance", "live", "register"]) await expect(page.getByTestId(`ticket-tab-${tab}`)).toBeVisible();

  await page.goto(board());
  await expect(page.getByTestId("kpi-raised")).toContainText("25");
  await expect(page.getByTestId("kpi-completed")).toContainText("Completed by IT");
  await expect(page.getByTestId("ticket-status-now").getByRole("img", { name: /Open tickets by status: 21 open/ })).toBeVisible();
  await expect(page.getByTestId("ticket-months").locator("svg rect").first()).toBeAttached();
  await expect(page.getByTestId("ticket-assignees").getByRole("link", { name: "View all" })).toBeVisible();
  await expect(page.getByTestId("ticket-overdue-now").getByRole("link", { name: ticketNos[1]! })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/1-overview-desktop.png`, fullPage: true });
});

test("Apply-based filters: Category narrows Ticket form in the browser, one navigation on Apply, Reset clears", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto(`/users/analytics?board=tickets&scope=ORGANISATION&${WIDE}`);
  const requests: string[] = [];
  page.on("request", (request) => request.resourceType() === "document" && requests.push(request.url()));
  await page.getByTestId("tf-cat").selectOption(String(hardwareId));
  await page.getByTestId("tf-form").selectOption(String(typeId));
  await page.getByTestId("tf-prio").selectOption("URGENT");
  expect(requests).toHaveLength(0); // nothing loads until Apply
  await page.getByTestId("tf-apply").click();
  await expect(page).toHaveURL(/prio=URGENT/);
  expect(new URL(page.url()).searchParams.get("cat")).toBe(String(hardwareId));
  expect(new URL(page.url()).searchParams.get("form")).toBe(String(typeId));
  expect(new URL(page.url()).searchParams.has("dept")).toBe(false); // empty choices stay out of the address
  expect(requests).toHaveLength(1);
  await expect(page.getByTestId("kpi-raised")).toContainText("5"); // 25 tickets, every fifth is Critical
  await page.getByTestId("tf-reset").click();
  // v1.101.0 (D-533): Reset opens the Ticket module address with nothing else (was ?board=tickets).
  await expect(page).toHaveURL(/\/users\/analytics\/tickets$/);
});

test("Status by Department: one table, Group by regroups, the Total row and a chart beside it", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(board("&tab=status"));
  const table = page.getByTestId("ticket-status-table");
  await expect(table.getByRole("columnheader", { name: /Department/ })).toBeVisible();
  await expect(table.getByTestId("grid-total")).toContainText("25");
  await expect(page.getByTestId("ticket-status-chart")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/2-status-desktop.png`, fullPage: true });
  await page.getByTestId("tf-group").selectOption("priority");
  await page.getByTestId("tf-apply").click();
  await expect(page).toHaveURL(/group=priority/);
  await expect(table.getByRole("columnheader", { name: /Priority/ })).toBeVisible();
  await expect(table.getByRole("rowheader", { name: "Critical" })).toBeVisible();
  await expect(table.getByTestId("grid-total")).toContainText("25");
  // A count opens the tickets behind it (drill-down to the register).
  await table.getByRole("row", { name: /Critical/ }).getByRole("link").first().click();
  await expect(page).toHaveURL(/tab=register/);
  expect(new URL(page.url()).searchParams.get("prio")).toBe("URGENT");
  await expect(page.getByTestId("register-row")).toHaveCount(5);
});

test("Performance Analysis: one table, Analyse by, ten columns, the Total row, sort and search", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(board("&tab=performance&group=assignee"));
  const table = page.getByTestId("ticket-performance-table");
  for (const name of ["Raised", "Open", "Completed by IT", "Closed", "Auto closed", "Reopened", "First response", "Resolution", "Rating"]) await expect(table.getByRole("columnheader", { name: new RegExp(`^${name}`) })).toBeVisible();
  await expect(table.getByTestId("grid-total")).toContainText("25");
  await expect(table.getByRole("rowheader", { name: "Not assigned" })).toBeVisible();
  await table.getByRole("button", { name: "Raised", exact: true }).click();
  await table.getByTestId("grid-search").fill("Not assigned");
  await expect(table.locator("tbody tr")).toHaveCount(2); // the row and the Total
  await page.screenshot({ path: `${SHOTS}/3-performance-desktop.png`, fullPage: true });
});

test("Ticket Register: server-side pages, rows per page, sort, search, Back keeps the state, rows open the ticket", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(board("&tab=register"));
  await expect(page.getByTestId("register-row")).toHaveCount(10);
  await expect(page.getByTestId("pager-showing")).toHaveText("Showing 1–10 of 25 tickets");
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId("pager-showing")).toHaveText("Showing 11–20 of 25 tickets");
  await page.getByRole("link", { name: "Last page" }).click();
  await expect(page.getByTestId("pager-showing")).toHaveText("Showing 21–25 of 25 tickets");
  await page.goBack();
  await expect(page.getByTestId("pager-showing")).toHaveText("Showing 11–20 of 25 tickets");
  await page.getByTestId("page-size").selectOption("25");
  await expect(page).toHaveURL(/size=25/);
  await expect(page.getByTestId("register-row")).toHaveCount(25);
  await page.getByTestId("register-sort").filter({ hasText: "Ticket number" }).click();
  await expect(page.getByTestId("register-row").first()).toContainText(ticketNos[0]!);
  await page.getByTestId("register-sort").filter({ hasText: "Ticket number" }).click();
  await expect(page).toHaveURL(/dir=desc/);
  await expect(page.getByTestId("register-row").first()).toContainText(ticketNos[24]!);
  await page.getByTestId("register-search").fill("paper jam");
  await page.getByTestId("register-search").press("Enter");
  await expect(page.getByTestId("register-row")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/4-register-desktop.png`, fullPage: true });
  await page.getByTestId("register-row").getByRole("link", { name: ticketNos[7]! }).click();
  await expect(page).toHaveURL(/\/users\/tickets\/\d+/);
});

test("Live Operations ignores the period; Overdue drill-down and export carry the filters", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto(`/users/analytics?board=tickets&scope=ORGANISATION&period=custom&from=2020-01-01&to=2020-01-31&cat=${hardwareId}&form=${typeId}&tab=live`);
  const overdue = page.getByTestId("ticket-overdue-register");
  await expect(overdue.getByTestId("register-row").first()).toBeVisible(); // the 2020 period doesn't hide current overdue tickets
  await expect(page.getByTestId("ticket-assignees-table").getByRole("rowheader", { name: "Not assigned" })).toBeVisible();
  const csv = await page.request.get(`/api/analytics/tickets/export?board=tickets&scope=ORGANISATION&${WIDE}&cat=${hardwareId}&form=${typeId}&kind=register&format=csv`);
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain(ticketNos[0]!);
  expect(text.split(ticketNos[0]!.slice(0, -3)).length - 1).toBe(25);
  await page.goto(board());
  await page.getByTestId("kpi-open").getByRole("link", { name: /overdue/ }).click();
  await expect(page).toHaveURL(/view=overdue/);
  await expect(page).toHaveURL(new RegExp(`form=${typeId}`));
});

test("phone: two KPI columns, the Filters button opens the bar, no sideways scroll on any tab", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(board());
  await expect(page.getByTestId("ticket-filters-toggle")).toBeVisible();
  await expect(page.getByTestId("tf-apply")).toBeHidden();
  await page.getByTestId("ticket-filters-toggle").click();
  await expect(page.getByTestId("tf-apply")).toBeVisible();
  await page.getByTestId("ticket-filters-toggle").click();
  const [first, second] = await Promise.all([page.getByTestId("kpi-raised").boundingBox(), page.getByTestId("kpi-completed").boundingBox()]);
  expect(Math.abs(first!.y - second!.y)).toBeLessThan(4); // side by side
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${SHOTS}/5-overview-phone.png`, fullPage: true });
  for (const tab of ["status", "performance", "live", "register"]) {
    await page.goto(board(`&tab=${tab}`));
    await expect(page.getByTestId("ticket-analytics")).toHaveAttribute("data-tab", tab);
    await noSidewaysScroll(page);
  }
  await page.screenshot({ path: `${SHOTS}/6-register-phone.png`, fullPage: true });
});
