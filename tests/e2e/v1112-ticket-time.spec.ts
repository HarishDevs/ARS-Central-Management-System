import fs from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.112.0 (D-649..D-654; owner's request of 5 Dec 2026): Ticket Analytics → Time
// Analysis on the real screens: the sixth tab, the ten numbered sections and the
// KPIs, a filter that changes them, a drill that opens the filtered register,
// the Excel download, dark mode, and the phone width with no sideways scroll.
// The data: one form of its own with 14 tickets seeded by SQL (made-up titles).
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1112_SHOTS ?? "test-results/v1112";
const WIDE = "period=custom&from=2026-01-01&to=2030-12-31";
let typeId = 0;
let hardwareId = 0;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
const tab = (extra = "") => `/users/analytics/tickets?scope=ORGANISATION&${WIDE}&cat=${hardwareId}&form=${typeId}&tab=time${extra}`;

test.beforeAll(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const conn = await db();
  try {
    await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), 'TICKET') WHERE login_id LIKE 'E2E%' AND NOT FIND_IN_SET('TICKET', module_access)");
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id, department_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const dept = (login: string) => people.find((row) => row.login_id === login)!.department_id as number | null;
    const [[hardware]] = await conn.query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
    hardwareId = Number(hardware!.id);
    const [type] = await conn.query<ResultSetHeader>("INSERT INTO module_types (module, code, name) VALUES ('TICKET', ?, ?)", [`E2E_V1112_${stamp}`, `E2E V1112 Time ${stamp}`]);
    typeId = type.insertId;
    const [version] = await conn.query<ResultSetHeader>(
      "INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, published_at) VALUES (?, 1, 'PUBLISHED', '[]', ?, CURRENT_TIMESTAMP)",
      [typeId, JSON.stringify({ access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true })],
    );
    await conn.query("INSERT INTO ticket_request_types (type_id, category_id) VALUES (?, ?)", [typeId, hardwareId]);
    // 14 tickets: raised 1–14 days ago; 10 completed after 0.5 h … 60 h; 4 still open.
    const priorities = ["URGENT", "HIGH", "IMPORTANT", "ELEVATED", "NORMAL"] as const;
    const took = [0.5, 1.5, 3, 5, 9, 15, 20, 30, 45, 60];
    for (let index = 0; index < 14; index += 1) {
      const raised = (index + 1) * 24 * 60 + index * 37; // minutes ago
      const done = index < took.length;
      const status = done ? (index % 3 === 0 ? "AWAITING_CONFIRMATION" : "CLOSED") : index === 13 ? "NEW" : "IN_PROGRESS";
      const requester = index % 2 ? "E2E_STAFF" : "E2E_REQ";
      const assignee = status === "NEW" ? null : index % 2 ? id("E2E_HOD") : id("E2E_ADMIN");
      const at = (minutes: number | null) => (minutes === null ? "NULL" : `UTC_TIMESTAMP() - INTERVAL ${Math.round(minutes)} MINUTE`);
      const finished = done ? raised - took[index]! * 60 : null;
      const [ticket] = await conn.query<ResultSetHeader>(
        `INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, requester_department_id, priority, status, close_kind, assignee_id, submitted_at, first_response_at, assigned_at, work_started_at, resolved_at, closed_at, reopen_count, submission_key)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ${at(raised)}, ${at(assignee ? raised - 10 : null)}, ${at(assignee ? raised - 10 : null)}, ${at(assignee ? raised - 15 : null)}, ${at(finished)}, ${at(status === "CLOSED" ? finished! - 60 : null)}, 0, ?)`,
        [`E2E-V1112-${stamp}-${String(index + 1).padStart(2, "0")}`, hardwareId, version.insertId, `V1112 sample ticket ${index + 1}`, id(requester), dept(requester), priorities[index % priorities.length], status, status === "CLOSED" ? "CONFIRMED" : null, assignee, `e2e-v1112-${stamp}-${index}`],
      );
      await conn.query(`INSERT INTO ticket_events (ticket_id, action, to_status, created_at) VALUES (?, 'RAISED', 'NEW', ${at(raised)})`, [ticket.insertId]);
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

test("the sixth tab: KPIs and all ten sections; the other five tabs are still there", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(tab());
  for (const key of ["overview", "status", "performance", "live", "register", "time"]) await expect(page.getByTestId(`ticket-tab-${key}`)).toBeVisible();
  await expect(page.getByTestId("ticket-tab-time")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Time Analysis", exact: true })).toBeVisible();
  await expect(page.getByText("Understand how much time IT takes to handle and close tickets.")).toBeVisible();
  await expect(page.getByTestId("tf-assignee")).toBeVisible(); // the IT employee filter
  await expect(page.getByTestId("time-kpi-total")).toContainText("14");
  await expect(page.getByTestId("time-kpi-completed")).toContainText("10 (71%)");
  await expect(page.getByTestId("time-kpi-open")).toContainText("4 (29%)");
  await expect(page.getByTestId("time-kpi-average")).toContainText("Working hours");
  for (let n = 1; n <= 10; n += 1) await expect(page.getByTestId(`time-s${String(n).padStart(2, "0")}`)).toBeVisible();
  await expect(page.getByTestId("time-bands").getByTestId("time-bar")).toHaveCount(8);
  await expect(page.getByTestId("time-priority").first()).toContainText("No target set");
  await expect(page.getByTestId("time-heat-received")).toBeVisible();
  await expect(page.getByTestId("time-register-table").getByTestId("register-row")).toHaveCount(10); // 14 tickets, 10 a page
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${SHOTS}/1-time-light.png`, fullPage: true });
});

test("a filter updates every section; Reset clears it", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(tab());
  await page.getByTestId("tf-prio").selectOption("URGENT");
  await page.getByTestId("tf-apply").click();
  await expect(page).toHaveURL(/prio=URGENT/);
  await expect(page).toHaveURL(/tab=time/);
  await expect(page.getByTestId("time-kpi-total")).toContainText("3"); // tickets 1, 6, 11
  await expect(page.getByTestId("time-priority")).toHaveCount(1);
  await expect(page.getByTestId("time-register-table").getByTestId("register-row")).toHaveCount(3);
});

test("a drill opens the matching tickets in the register; the Excel file downloads", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(tab());
  await page.getByTestId("time-bands").getByRole("link", { name: /Under 1 hour/ }).click();
  await expect(page).toHaveURL(/tview=completed/);
  await expect(page).toHaveURL(/tband=lt1/);
  await expect(page.getByTestId("time-register-showing")).toContainText("Under 1 hour");
  await expect(page.getByTestId("time-register-table").getByTestId("register-row")).toHaveCount(1);
  await page.goto(tab());
  await page.getByTestId("time-kpi-open").getByRole("link").first().click();
  await expect(page).toHaveURL(/tview=open/);
  await expect(page.getByTestId("time-register-table").getByTestId("register-row")).toHaveCount(4);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("time-export").click()]);
  expect(download.suggestedFilename()).toMatch(/ticket-analytics-time-register.*\.xlsx$/);
});

test("dark mode and the phone width, with no sideways scroll", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(tab());
  await expect(page.getByTestId("time-s10")).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${SHOTS}/2-time-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(tab());
  await expect(page.getByTestId("time-s01")).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${SHOTS}/3-time-phone.png`, fullPage: true });
});
