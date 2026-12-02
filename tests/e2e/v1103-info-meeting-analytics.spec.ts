import fs from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.103.0 (D-558..D-567; owner's Analytics brief §7 04, 05, 06, Stage 3 part 2):
// Information Analytics (4 tabs), Meeting Analytics (4 tabs) and the Ticket
// Analytics enhancements, through the real screens: tabs, Apply / Reset /
// chips, Back / Forward, KPI → register with the same count, server pages and
// sorting, exports, the old ?board= addresses, the Management "all meetings"
// switch, email delivery shown as "confirmation not available" (never a
// failure), the Ticket "Closed (by closing date)" tile and its register, and no
// sideways page scroll at 1440 and 390 px. Data: ~24 information records with
// recipients and notices, ~30 meetings with participants and action items, all
// seeded by SQL and removed again in afterAll (D-555 / D-557: later files share
// this database).
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1103_SHOTS;
const WIDE = "period=custom&from=2026-01-01&to=2030-12-31";
const info = (extra = "") => `/users/analytics/information?scope=ORGANISATION&${WIDE}${extra}`;
const meetings = (extra = "") => `/users/analytics/meetings?scope=ORGANISATION&${WIDE}${extra}`;
const tickets = (extra = "") => `/users/analytics/tickets?scope=ORGANISATION&${WIDE}${extra}`;
const seeded = { infoType: 0, taskType: 0, mgmtAdded: false };
// Module access this file grants to the e2e people who lack it (taken back in afterAll, as v1101 does).
const granted: Record<"TICKET" | "MEETING" | "INFORMATION", number[]> = { TICKET: [], MEETING: [], INFORMATION: [] };

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function freshRateWindow(loginId: string) {
  const conn = await db();
  try {
    await conn.query("DELETE FROM rate_limit_hits WHERE bucket = CONCAT('analytics:', (SELECT id FROM users WHERE login_id = ?))", [loginId]);
  } finally {
    await conn.end();
  }
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
const numberOf = async (page: Page, testid: string) => Number(((await page.getByTestId(testid).locator("a, p.text-stat").first().textContent()) ?? "").replace(/[^\d]/g, ""));

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const conn = await db();
  try {
    for (const code of ["TICKET", "MEETING", "INFORMATION"] as const) {
      const [missing] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE login_id LIKE 'E2E%' AND NOT FIND_IN_SET(?, COALESCE(module_access, ''))", [code]);
      granted[code] = missing.map((row) => Number(row.id));
      if (granted[code].length) await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), ?) WHERE id IN (?)", [code, granted[code]]);
    }
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id, department_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const deptOf = (login: string) => (people.find((row) => row.login_id === login)!.department_id as number | null) ?? null;
    const everyone = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD", "E2E_ADMIN"];

    // --- Information: an Information type of its own, 24 records over the last 25 days.
    const [type] = await conn.query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('INFO', ?, 'Circular', TRUE, ?)", [`E2E1103I_${stamp}`.slice(0, 40), id("E2E_ADMIN")]);
    seeded.infoType = type.insertId;
    const [version] = await conn.query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [type.insertId, id("E2E_ADMIN")]);
    const subjects = ["Revised shift timings at the Raipur plant", "Safety week: helmet checks", "Holiday list for 2027", "New travel policy", "Quarterly stock audit schedule", "Canteen menu change", "Fire drill on Friday", "PPE issue procedure"];
    const senders = ["E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    for (let index = 0; index < 24; index += 1) {
      const hoursAgo = 6 + ((index * 23) % 25) * 24;
      const status = index % 11 === 5 ? "WITHDRAWN" : index % 13 === 7 ? "ARCHIVED" : "PUBLISHED";
      const expires = index % 6 === 0 ? "DATE(UTC_TIMESTAMP() - INTERVAL 2 DAY)" : "NULL";
      const [item] = await conn.query<ResultSetHeader>(
        `INSERT INTO info_items (info_no, type_version_id, title, body, status, ack_required, expires_on, form_data_json, created_by, published_at, withdrawn_by, withdrawn_at, created_at)
         VALUES (?, ?, ?, 'Please read.', ?, ?, ${expires}, JSON_OBJECT(), ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, ?, ${status === "WITHDRAWN" ? "UTC_TIMESTAMP() - INTERVAL 1 HOUR" : "NULL"}, UTC_TIMESTAMP() - INTERVAL ? HOUR)`,
        [`INF-V1103-${stamp}-${index + 1}`.slice(0, 30), version.insertId, `${subjects[index % subjects.length]} (${index + 1})`, status, index % 3 !== 2, id(senders[index % senders.length]!), hoursAgo, status === "WITHDRAWN" ? id(senders[index % senders.length]!) : null, hoursAgo + 1],
      );
      for (const [n, login] of everyone.entries()) {
        if (login === senders[index % senders.length]) continue;
        const read = (index + n) % 4 !== 0;
        const acked = read && (index + n) % 3 !== 0;
        await conn.query(
          `INSERT INTO info_recipients (info_id, user_id, source, read_at, acknowledged_at) VALUES (?, ?, 'USER', ${read ? `UTC_TIMESTAMP() - INTERVAL ${Math.max(1, hoursAgo - 2)} HOUR` : "NULL"}, ${acked ? `UTC_TIMESTAMP() - INTERVAL ${Math.max(1, hoursAgo - 5 - n)} HOUR` : "NULL"})`,
          [item.insertId, id(login)],
        );
        for (const channel of ["EMAIL", "WHATSAPP"] as const) {
          const [notice] = await conn.query<ResultSetHeader>("INSERT INTO notifications (event_type, category, user_id, title, message, entity_type, entity_id) VALUES ('INFO_PUBLISHED', 'INFORMATION', ?, 'Information', 'E2E V1103', 'INFO', ?)", [id(login), item.insertId]);
          const status = channel === "EMAIL" ? ((index + n) % 9 === 0 ? "FAILED" : (index + n) % 7 === 0 ? "SKIPPED" : "SENT") : (index + n) % 8 === 0 ? "FAILED" : (index + n) % 2 ? "READ" : "DELIVERED";
          await conn.query("INSERT INTO notification_deliveries (notification_id, channel, provider, status, failure_code) VALUES (?, ?, ?, ?, ?)", [notice.insertId, channel, channel === "EMAIL" ? "RESEND" : "CEOITBOX", status, status === "FAILED" ? "BOUNCED" : null]);
        }
      }
    }

    // --- Meetings: the built-in meeting types, 30 meetings over the last 25 days.
    const [types] = await conn.query<RowDataPacket[]>("SELECT id FROM meeting_types WHERE active = TRUE ORDER BY position, id LIMIT 3");
    const [taskType] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    seeded.taskType = Number(taskType[0]!.id);
    const titles = ["Weekly production review", "Safety committee", "Purchase planning", "Quality circle", "Dispatch coordination", "Maintenance shutdown planning"];
    const statuses = ["CLOSED", "MOM_APPROVED", "MOM_SUBMITTED", "AWAITING_MOM", "CANCELLED", "SCHEDULED"] as const;
    const coordinators = ["E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    const tick = (index: number, salt: number) => ((index + salt) % 5 === 0 ? null : (index + salt) % 3 !== 0);
    for (let index = 0; index < 30; index += 1) {
      const status = statuses[index % statuses.length]!;
      const startHoursAgo = status === "SCHEDULED" ? -48 : 4 + ((index * 17) % 25) * 24;
      const held = !["CANCELLED", "SCHEDULED"].includes(status);
      const extendedMinutes = index % 4 === 0 ? 15 + (index % 3) * 10 : 0;
      const coordinator = coordinators[index % coordinators.length]!;
      const [meeting] = await conn.query<ResultSetHeader>(
        `INSERT INTO meetings (meeting_no, title, type_id, department_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, actual_start, actual_end,
           points_on_time, started_on_time, ended_on_time, mom_on_time, mom_submitted_at, mom_decided_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'GENERAL', ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR + INTERVAL 60 MINUTE,
           ${held ? "UTC_TIMESTAMP() - INTERVAL ? HOUR" : "?"}, ${held ? `UTC_TIMESTAMP() - INTERVAL ? HOUR + INTERVAL ${60 + extendedMinutes} MINUTE` : "?"},
           ?, ?, ?, ?, ${["MOM_SUBMITTED", "MOM_APPROVED", "CLOSED"].includes(status) ? "UTC_TIMESTAMP() - INTERVAL ? HOUR + INTERVAL 3 HOUR" : "?"}, ${["MOM_APPROVED", "CLOSED"].includes(status) ? "UTC_TIMESTAMP() - INTERVAL ? HOUR + INTERVAL 9 HOUR" : "?"}, ?)`,
        [
          `MTG-V1103-${stamp}-${index + 1}`.slice(0, 30),
          `${titles[index % titles.length]} #${index + 1}`,
          Number(types[index % types.length]!.id),
          deptOf(coordinator === "E2E_ADMIN" ? "E2E_REQ" : coordinator),
          id(index % 5 === 0 ? "E2E_HOD" : "E2E_MGR"),
          id(coordinator),
          status,
          startHoursAgo,
          startHoursAgo,
          held ? startHoursAgo : null,
          held ? startHoursAgo : null,
          held ? tick(index, 1) : null,
          held ? tick(index, 2) : null,
          held ? extendedMinutes === 0 : null,
          held && status !== "AWAITING_MOM" ? tick(index, 3) : null,
          ["MOM_SUBMITTED", "MOM_APPROVED", "CLOSED"].includes(status) ? startHoursAgo : null,
          ["MOM_APPROVED", "CLOSED"].includes(status) ? startHoursAgo : null,
          id("E2E_ADMIN"),
        ],
      );
      for (const [n, login] of everyone.entries()) {
        const attendance = !held ? "UNMARKED" : (index + n) % 6 === 0 ? "ABSENT" : (index + n) % 7 === 0 ? "LATE" : (index + n) % 11 === 0 ? "EXCUSED" : "PRESENT";
        await conn.query("INSERT INTO meeting_participants (meeting_id, user_id, attendance) VALUES (?, ?, ?)", [meeting.insertId, id(login), attendance]);
      }
      if (["MOM_APPROVED", "CLOSED"].includes(status)) {
        for (let a = 0; a < 3; a += 1) {
          const owner = everyone[(index + a) % everyone.length]!;
          const dueHours = [-24 * 3, -24 * 12, -24 * 40, 24 * 5][(index + a) % 4]!;
          const taskStatus = (index + a) % 5 === 0 ? "COMPLETED" : (index + a) % 4 === 3 ? "OPEN" : "IN_PROGRESS";
          const [task] = await conn.query<ResultSetHeader>(
            `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, completed_at)
             VALUES (?, ?, ?, 'NORMAL', ?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? HOUR, JSON_OBJECT(), ${taskStatus === "COMPLETED" ? "UTC_TIMESTAMP() - INTERVAL 2 HOUR" : "NULL"})`,
            [`MTK-V1103-${stamp}-${index + 1}-${a}`.slice(0, 30), seeded.taskType, `Follow up: ${titles[index % titles.length]} point ${a + 1}`, taskStatus, id("E2E_ADMIN"), id(owner), id("E2E_ADMIN"), dueHours],
          );
          const confirmed = taskStatus === "COMPLETED" && a === 0;
          await conn.query("INSERT INTO meeting_actions (meeting_id, position, title, owner_id, task_id, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [meeting.insertId, a + 1, `Follow up point ${a + 1}`, id(owner), task.insertId, confirmed ? id("E2E_ADMIN") : null, confirmed ? new Date() : null]);
        }
      }
    }
    // The Manager joins the Management group for the "all meetings" check (removed in afterAll).
    const [added] = await conn.query<ResultSetHeader>("INSERT IGNORE INTO meeting_management_members (user_id, added_by) VALUES (?, ?)", [id("E2E_MGR"), id("E2E_ADMIN")]);
    seeded.mgmtAdded = added.affectedRows === 1;
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target IN ('analytics_information', 'analytics_meetings') AND name LIKE 'E2E V1103%'");
    // D-555 / D-557: the seeded records leave the shared e2e database (they have no history rows).
    await conn.query("DELETE d FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.entity_type = 'INFO' AND n.message = 'E2E V1103'");
    await conn.query("DELETE FROM notifications WHERE entity_type = 'INFO' AND message = 'E2E V1103'");
    await conn.query("DELETE r FROM info_recipients r JOIN info_items i ON i.id = r.info_id WHERE i.info_no LIKE 'INF-V1103-%'");
    await conn.query("DELETE FROM info_items WHERE info_no LIKE 'INF-V1103-%'");
    if (seeded.infoType) {
      await conn.query("DELETE FROM module_type_versions WHERE type_id = ?", [seeded.infoType]);
      await conn.query("DELETE FROM module_types WHERE id = ?", [seeded.infoType]);
    }
    await conn.query("DELETE a FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id WHERE m.meeting_no LIKE 'MTG-V1103-%'");
    await conn.query("DELETE FROM tasks WHERE task_no LIKE 'MTK-V1103-%'");
    await conn.query("DELETE p FROM meeting_participants p JOIN meetings m ON m.id = p.meeting_id WHERE m.meeting_no LIKE 'MTG-V1103-%'");
    await conn.query("DELETE FROM meetings WHERE meeting_no LIKE 'MTG-V1103-%'");
    if (seeded.mgmtAdded) await conn.query("DELETE FROM meeting_management_members WHERE user_id = (SELECT id FROM users WHERE login_id = 'E2E_MGR')");
    for (const code of ["TICKET", "MEETING", "INFORMATION"] as const) {
      if (granted[code].length) await conn.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), CONCAT(',', ?, ','), ',')) WHERE id IN (?)", [code, granted[code]]);
    }
  } finally {
    await conn.end();
  }
});

test("Information Analytics: four tabs; KPIs open the register with the same count", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(info());
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "information");
  await expect(page.getByTestId("info-tabs").getByRole("link")).toHaveCount(4);
  for (const kpi of ["kpi-published", "kpi-ack-required", "kpi-pending"]) {
    await page.goto(info());
    const shown = await numberOf(page, kpi);
    expect(shown, kpi).toBeGreaterThan(0);
    await page.getByTestId(kpi).getByRole("link").first().click();
    await expect(page).toHaveURL(/tab=register/);
    await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${shown.toLocaleString("en-IN")} `);
  }
  for (const tab of ["ack", "delivery"]) {
    await page.goto(info());
    await page.getByTestId(`info-tab-${tab}`).click();
    await expect(page.getByTestId("information-analytics")).toHaveAttribute("data-tab", tab);
  }
  // Email has no delivery receipt: "not available", never a failure.
  await expect(page.getByTestId("info-email-note")).toContainText(/not available/i);
  await expect(page.getByTestId("info-delivery-channels")).toContainText(/Not applicable/);
});

test("Information Analytics: Apply, chips, Reset, Back and Forward; register sorting across pages and export", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(info());
  await page.getByTestId("if-ackreq").selectOption({ index: 1 });
  await expect(page).not.toHaveURL(/ackreq=/); // nothing runs until Apply
  await page.getByTestId("if-apply").click();
  await expect(page).toHaveURL(/ackreq=/);
  await expect(page.getByTestId("filter-chip").first()).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/ackreq=/);
  await page.goForward();
  await expect(page).toHaveURL(/ackreq=/);
  await page.getByTestId("if-reset").click();
  await expect(page).not.toHaveURL(/ackreq=/);
  await page.goto(info(`&tab=register&view=all`));
  await page.getByTestId("info-register-table").getByRole("link", { name: /^Published/ }).first().click();
  await expect(page).toHaveURL(/sort=published/);
  await page.getByTestId("pager-link").filter({ hasText: "2" }).first().click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId("register-row")).toHaveCount(10);
  await page.getByTestId("info-export-menu").getByText(/Download|Export/i).first().click().catch(() => undefined);
  const href = await page.getByTestId("export-register-csv").getAttribute("href");
  expect(href).toMatch(/^\/api\/analytics\/information\/export\?/);
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain("INF-V1103-");
});

test("Meeting Analytics: four tabs; KPIs open the register with the same count; action ageing", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(meetings());
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "meetings");
  await expect(page.getByTestId("meeting-tabs").getByRole("link")).toHaveCount(4);
  await expect(page.getByTestId("meeting-analytics")).toContainText("Every meeting in the organisation.");
  for (const kpi of ["kpi-scheduled", "kpi-held", "kpi-cancelled"]) {
    await page.goto(meetings());
    const shown = await numberOf(page, kpi);
    expect(shown, kpi).toBeGreaterThan(0);
    await page.getByTestId(kpi).getByRole("link").first().click();
    await expect(page).toHaveURL(/tab=register/);
    await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${shown.toLocaleString("en-IN")} `);
  }
  await page.goto(meetings("&tab=performance"));
  await expect(page.getByTestId("meeting-ticks-note")).toBeVisible();
  await expect(page.getByTestId("meeting-by-coordinator")).toContainText("Manoj Manager");
  // Attendance & Actions: the action-age table keeps its count column at 1440 px (audit bug 1).
  await page.goto(meetings("&tab=actions"));
  const section = page.getByRole("region", { name: "Open action items by age (now)" });
  await expect(section.getByRole("columnheader").last()).toBeVisible();
  const clipped = await section.evaluate((element) => [...element.querySelectorAll(".overflow-x-auto")].reduce((max, box) => Math.max(max, box.scrollWidth - box.clientWidth), 0));
  expect(clipped).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("meeting-owner-register")).toContainText("Ravi Requester");
  const href = await page.getByTestId("export-owners-csv").getAttribute("href");
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
});

test("Meeting Analytics: Apply / Reset, register sorting across pages, the old address, Management sees all", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(meetings());
  await page.getByTestId("mf-type").selectOption({ index: 1 });
  await expect(page).not.toHaveURL(/mtype=/); // nothing runs until Apply
  await page.getByTestId("mf-apply").click();
  await expect(page).toHaveURL(/mtype=/);
  await expect(page.getByTestId("filter-chip").first()).toBeVisible();
  await page.getByTestId("mf-reset").click();
  await expect(page).not.toHaveURL(/mtype=/);
  await page.goto(meetings("&tab=register&view=all"));
  await page.getByTestId("meeting-register-table").getByRole("link", { name: /^Scheduled/ }).first().click();
  await expect(page).toHaveURL(/sort=scheduled/);
  await page.getByTestId("pager-link").filter({ hasText: "2" }).first().click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId("register-row")).toHaveCount(10);
  await page.getByTestId("register-row").first().getByRole("link").first().click();
  await expect(page).toHaveURL(/\/users\/meetings\/\d+/);
  // The old Analytics address still opens the module (owner's rule 15).
  await page.goto(`/users/analytics?board=meetings&scope=ORGANISATION&${WIDE}`);
  await expect(page).toHaveURL(/\/users\/analytics\/meetings\?/);
  await page.goto(`/users/analytics?board=information&scope=ORGANISATION`);
  await expect(page).toHaveURL(/\/users\/analytics\/information\?/);
  // A Management-group member switches to every meeting; the switch is re-checked on the server.
  await as(context, "E2E_MGR");
  await page.goto(`/users/analytics/meetings?${WIDE}`);
  await expect(page.getByTestId("meeting-mscope")).toBeVisible();
  await page.goto(`/users/analytics/meetings?${WIDE}&mscope=all`);
  await expect(page.getByTestId("meeting-analytics")).toContainText("Every meeting in the organisation.");
  // Someone outside the Management group can't use mscope=all from the address.
  await as(context, "E2E_STAFF");
  await page.goto(`/users/analytics/meetings?${WIDE}&mscope=all`);
  await expect(page.getByTestId("meeting-analytics")).not.toContainText("Every meeting in the organisation.");
  await expect(page.getByTestId("meeting-mscope")).toHaveCount(0);
});

test("Ticket Analytics: Closed (by closing date) beside Completed by IT, and its register", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(tickets());
  await expect(page.getByTestId("kpi-completed")).toContainText("By the IT completion date");
  const shown = await numberOf(page, "kpi-closed-by-date");
  const link = page.getByTestId("kpi-closed-by-date").getByRole("link").first();
  if (await link.count()) await link.click();
  else await page.goto(tickets("&tab=register&view=closed"));
  await expect(page).toHaveURL(/tab=register.*view=closed/);
  await expect(page.getByTestId("register-view").filter({ hasText: "Closed in the period (by closing date)" })).toHaveAttribute("aria-current", "page");
  if (shown) await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${shown.toLocaleString("en-IN")} `);
});

test("every new tab: no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(240_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const pages: [string, string][] = [
    ...["overview", "ack", "delivery", "register"].map((tab): [string, string] => [`information-${tab}`, info(`&period=30d&tab=${tab}`).replace(`&${WIDE}`, "")]),
    ...["overview", "performance", "actions", "register"].map((tab): [string, string] => [`meetings-${tab}`, meetings(`&period=30d&tab=${tab}`).replace(`&${WIDE}`, "")]),
    ["tickets-overview", tickets("&period=30d").replace(`&${WIDE}`, "")],
  ];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const [name, address] of pages) {
      await freshRateWindow("E2E_ADMIN");
      await page.goto(address);
      await expect(page.getByTestId("analytics-shell")).toBeVisible();
      await noSidewaysScroll(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
  await page.goto(meetings());
  await expect(page.getByTestId("filters-toggle")).toBeVisible();
  await expect(page.getByTestId("mf-apply")).toBeHidden();
});
