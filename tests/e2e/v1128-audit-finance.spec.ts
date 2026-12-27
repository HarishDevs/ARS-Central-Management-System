import { expect, test, type BrowserContext } from "@playwright/test";
import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.128.0 (spec §10, §12, §15): the audit, depreciation, disposal and
// report journeys in the browser, on their own data (people, locations and
// assets made by SQL):
//   1. physical audit on a phone viewport: start, scan by typing the Asset ID
//      (verified + a mismatch), submit (the unscanned one goes missing),
//      reconcile (mark missing, keep record), approve the reconciliation;
//   2. depreciation: compute the next open month, send it for approval,
//      Management approves on the request page → locked;
//   3. retire (approved) → dispose (approved) → complete with the data wipe;
//   4. reports: filter the register, download the Excel export and the PDF.
// The server rules are in tests/integration/v1128-audit-finance.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
let n = 0;

async function sql<T extends RowDataPacket[] | ResultSetHeader>(query: string, params: unknown[] = []): Promise<T> {
  const conn = await db();
  try {
    return (await conn.query<T>(query, params))[0];
  } finally {
    await conn.end();
  }
}
async function person(name: string, roles: string[]): Promise<{ id: number; login: string; name: string }> {
  const login = `e2e1128af-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  await sql("INSERT IGNORE INTO designations (code, name, is_approver) VALUES ('IT_APPROVER', 'Test approver', TRUE)");
  const [designation] = await sql<RowDataPacket[]>("SELECT id FROM designations WHERE code = 'IT_APPROVER'");
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, designation_id, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', ?, TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`, designation!.id],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function location(): Promise<number> {
  const made = await sql<ResultSetHeader>("INSERT INTO asset_locations (code, name, kind) VALUES (?, ?, 'OFFICE')", [`E2E-L-${tag}-${++n}`, `E2E office ${tag} ${n}`]);
  return made.insertId;
}
async function asset(createdBy: number, extra: { status?: string; locationId?: number | null; cost?: string; code?: string } = {}): Promise<{ id: number; assetTag: string }> {
  const [category] = await sql<RowDataPacket[]>("SELECT id FROM asset_categories WHERE code = ?", [extra.code ?? "ACCESSORY"]);
  const assetTag = `E2E-AF-${tag}-${++n}`;
  const money = extra.cost ?? null;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO assets (asset_tag, qr_token, is_draft, category_id, name, serial_no, status, location_id, purchase_cost, capitalized_cost, dep_method, useful_life_months, residual_value, pro_rata, dep_start_date, purchase_date, created_by) VALUES (?, ?, FALSE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MONTH', ?, ?, ?)",
    [assetTag, crypto.randomBytes(16).toString("base64url").slice(0, 22), category!.id, `E2E audit kit ${n}`, `SN-${tag}-${n}`, extra.status ?? "AVAILABLE", extra.locationId ?? null, money, money, money ? "SLM" : "NONE", money ? 24 : null, money ? "0.00" : null, money ? "2026-10-01" : null, money ? "2026-10-01" : null, createdBy],
  );
  await sql("INSERT INTO asset_events (asset_id, event_type, to_status, actor_id, summary) VALUES (?, 'REGISTERED', ?, ?, 'Registered (e2e)')", [made.insertId, extra.status ?? "AVAILABLE", createdBy]);
  return { id: made.insertId, assetTag };
}
async function as(context: BrowserContext, login: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(login)]);
}
const statusOf = async (id: number) => String((await sql<RowDataPacket[]>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status);
async function approvalTypes(context: BrowserContext, page: import("@playwright/test").Page, adminLogin: string) {
  const [types] = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_DEPRECIATION'");
  if (Number(types!.n)) return;
  await as(context, adminLogin);
  await page.goto("/users/it-assets/settings");
  await page.getByRole("button", { name: /set up approval types/i }).click();
  await expect.poll(async () => Number((await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_DEPRECIATION'"))[0]!.n)).toBe(1);
}

test.beforeAll(async () => {
  await sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
});

test("physical audit on a phone: scan by Asset ID, a discrepancy, submit, reconcile", async ({ page, context }) => {
  const admin = await person("Aria Admin", ["USER", "ASSET_IT_ADMIN"]);
  const auditor = await person("Otto Auditor", ["USER", "ASSET_IT_AUDITOR"]);
  const here = await location();
  const there = await location();
  const ok = await asset(admin.id, { locationId: here });
  const moved = await asset(admin.id, { locationId: here });
  const lost = await asset(admin.id, { locationId: here });
  const audit = await sql<ResultSetHeader>("INSERT INTO asset_audits (audit_no, title, location_id, status, starts_on, due_on, created_by) VALUES (?, ?, ?, 'PLANNED', CURDATE(), CURDATE(), ?)", [`AUD-E2E-${tag}`, `E2E audit ${tag}`, here, admin.id]);
  await sql("INSERT INTO asset_audit_auditors (audit_id, user_id) VALUES (?, ?)", [audit.insertId, auditor.id]);

  // The auditor starts it (they can manage audits) on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await as(context, auditor.login);
  await page.goto(`/users/it-assets/audits/${audit.insertId}`);
  await page.getByRole("button", { name: "Start the audit" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByTestId("open-scan")).toBeVisible();
  await expect(page.getByTestId("count-pending")).toHaveText("3");

  await page.getByTestId("open-scan").click();
  await expect(page.getByTestId("audit-scan")).toBeVisible();
  // 1: typed Asset ID, where it should be → verified.
  await page.getByLabel(/Or type the Asset ID/).fill(ok.assetTag);
  await page.getByTestId("scanner-manual").getByRole("button", { name: "Look up" }).click();
  await expect(page.getByTestId("verify-asset")).toContainText(ok.assetTag);
  await page.getByTestId("verify-send").click();
  await expect(page.getByTestId("scan-results")).toContainText(/verified/i);
  // 2: found in another office → mismatch.
  await page.getByLabel(/Or type the Asset ID/).fill(moved.assetTag);
  await page.getByTestId("scanner-manual").getByRole("button", { name: "Look up" }).click();
  await page.getByLabel("Where is it?").selectOption(String(there));
  await page.getByTestId("verify-send").click();
  await expect(page.getByTestId("scan-results")).toContainText(/mismatch|differs|different/i);

  // Submit: the unscanned one becomes missing.
  await page.goto(`/users/it-assets/audits/${audit.insertId}`);
  await page.getByRole("button", { name: "Submit the audit" }).click();
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByTestId("count-missing")).toHaveText("1");
  await expect(page.getByTestId("count-mismatch")).toHaveText("1");

  // The IT Assets admin reconciles on a desktop.
  await page.setViewportSize({ width: 1280, height: 900 });
  await as(context, admin.login);
  await page.goto(`/users/it-assets/audits/${audit.insertId}?result=DISCREPANCY`);
  const lostRow = page.getByTestId(`audit-item-${lost.assetTag}`);
  await lostRow.getByLabel("Resolution").selectOption("MARK_MISSING");
  await lostRow.getByRole("button", { name: "Resolve" }).click();
  await expect.poll(() => statusOf(lost.id)).toBe("MISSING");
  const movedRow = page.getByTestId(`audit-item-${moved.assetTag}`);
  await movedRow.getByLabel("Resolution").selectOption("KEEP_RECORD");
  await movedRow.getByRole("button", { name: "Resolve" }).click();
  await expect(movedRow).toContainText("Keep");
  await page.getByRole("button", { name: "Approve the reconciliation" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT status FROM asset_audits WHERE id = ?", [audit.insertId]))[0]!.status)).toBe("RECONCILED");
});

test("depreciation: compute the next open month, send for approval, Management approves → locked", async ({ page, context }) => {
  const admin = await person("Abe Admin", ["USER", "ASSET_IT_ADMIN"]);
  const finance = await person("Fiona Finance", ["USER", "ASSET_FINANCE"]);
  const management = await person("Mona Management", ["USER", "ASSET_MANAGEMENT"]);
  await asset(admin.id, { cost: "24000.00", code: "MOBILE" });
  await approvalTypes(context, page, admin.login);
  // Months are computed in order: the next open month (shared database).
  const periods = await sql<RowDataPacket[]>("SELECT period_month, status FROM asset_dep_periods WHERE book = 'BOOK' ORDER BY period_month");
  test.skip(periods.some((row) => row.status === "PENDING_APPROVAL"), "another month is waiting for approval in this database");
  const open = periods.find((row) => row.status !== "LOCKED");
  const lastLocked = [...periods].reverse().find((row) => row.status === "LOCKED");
  const now = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);
  const next = (month: string) => {
    const [y, m] = month.split("-").map(Number) as [number, number];
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  };
  const month = open ? String(open.period_month) : lastLocked ? next(String(lastLocked.period_month)) : now;
  test.skip(month > now, "every month up to this one is already locked in this database");

  await as(context, finance.login);
  await page.goto("/users/it-assets/finance");
  await expect(page.getByTestId("lock-note")).toContainText("locked");
  await page.getByTestId("compute-period").getByLabel("Month").selectOption(month);
  await page.getByTestId("compute-period").getByRole("button", { name: "Compute" }).click();
  await expect(page.getByRole("status").or(page.getByRole("alert")).filter({ hasText: /computed|assets/i }).first()).toBeVisible();
  await page.goto("/users/it-assets/finance");
  await expect(page.getByTestId(`period-${month}`)).toContainText("Computed");
  await page.getByTestId("submit-period").getByRole("button", { name: "Send for approval" }).click();
  await page.getByRole("button", { name: "Send for approval", exact: true }).last().click();
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT status FROM asset_dep_periods WHERE book = 'BOOK' AND period_month = ?", [month]))[0]!.status)).toBe("PENDING_APPROVAL");
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT request_id FROM asset_dep_periods WHERE book = 'BOOK' AND period_month = ?", [month]))[0]?.request_id ?? null).not.toBeNull();
  const [period] = await sql<RowDataPacket[]>("SELECT request_id FROM asset_dep_periods WHERE book = 'BOOK' AND period_month = ?", [month]);

  await as(context, management.login);
  await page.goto(`/users/requests/${period!.request_id}`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT status FROM asset_dep_periods WHERE book = 'BOOK' AND period_month = ?", [month]))[0]!.status)).toBe("LOCKED");
  await as(context, finance.login);
  await page.goto("/users/it-assets/finance");
  await expect(page.getByTestId(`period-${month}`)).toContainText("locked");
  // Excel export of the period.
  const download = page.waitForEvent("download");
  await page.getByTestId("period-export").click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
});

test("retire (approved) → dispose (approved) → complete with the data wipe", async ({ page, context }) => {
  const admin = await person("Ari Admin", ["USER", "ASSET_IT_ADMIN"]);
  const finance = await person("Faye Finance", ["USER", "ASSET_FINANCE"]);
  const management = await person("Max Management", ["USER", "ASSET_MANAGEMENT"]);
  const item = await asset(admin.id, { cost: "12000.00", code: "MOBILE" });
  await approvalTypes(context, page, admin.login);

  await as(context, admin.login);
  await page.goto(`/users/it-assets/disposals?asset=${item.id}`);
  const retire = page.getByTestId("retire-form");
  await expect(retire.getByLabel("Asset ID")).toHaveValue(item.assetTag); // preselected
  await retire.getByLabel("Reason").fill("End of life");
  await retire.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent for approval/i }).first()).toBeVisible();
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT request_id FROM asset_retirements WHERE asset_id = ?", [item.id]))[0]?.request_id ?? null).not.toBeNull();
  const [retirement] = await sql<RowDataPacket[]>("SELECT request_id FROM asset_retirements WHERE asset_id = ?", [item.id]);
  await as(context, management.login);
  await page.goto(`/users/requests/${retirement!.request_id}`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(() => statusOf(item.id)).toBe("RETIRED");

  await as(context, admin.login);
  await page.goto(`/users/it-assets/disposals?asset=${item.id}`);
  const dispose = page.getByTestId("dispose-form");
  await expect(dispose.getByLabel("Asset ID")).toHaveValue(item.assetTag);
  await dispose.getByLabel("Method").selectOption("SALE");
  await dispose.getByLabel(/Expected value/).fill("5000");
  await dispose.getByLabel("Reason").fill("Sold to staff");
  await dispose.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent for approval/i }).first()).toBeVisible();
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT id, disposal_no, request_id FROM asset_disposals WHERE asset_id = ?", [item.id]))[0]?.request_id ?? null).not.toBeNull();
  const [disposal] = await sql<RowDataPacket[]>("SELECT id, disposal_no, request_id FROM asset_disposals WHERE asset_id = ?", [item.id]);
  for (const approver of [finance, management]) {
    await as(context, approver.login);
    await page.goto(`/users/requests/${disposal!.request_id}`);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  }
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT status FROM asset_disposals WHERE id = ?", [disposal!.id]))[0]!.status)).toBe("APPROVED");

  await as(context, admin.login);
  await page.goto("/users/it-assets/disposals");
  const complete = page.getByTestId(`complete-${disposal!.disposal_no}`);
  await complete.getByLabel(/Final value/).fill("5200");
  await complete.getByLabel(/data on it has been wiped/).check();
  await complete.getByRole("button", { name: "Complete the disposal" }).click();
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  await expect.poll(() => statusOf(item.id)).toBe("DISPOSED");
  await page.reload();
  await expect(page.getByTestId(`gain-${disposal!.disposal_no}`)).toContainText("₹"); // financial viewer sees the gain/loss
});

test("reports: filter the register, download Excel and PDF; an employee can't open reports", async ({ page, context }) => {
  const exec = await person("Rex Exec", ["USER", "ASSET_IT_EXEC"]);
  const employee = await person("Emil Employee", ["USER"]);
  const office = await location();
  const mine = await asset(exec.id, { locationId: office });
  await asset(exec.id, { locationId: null });

  await as(context, exec.login);
  await page.goto("/users/it-assets/reports?report=register");
  await page.getByTestId("report-filters").getByLabel("Location").selectOption(String(office));
  await page.getByTestId("report-apply").click();
  await expect(page).toHaveURL(/location=/);
  await expect(page.getByTestId("report-table")).toContainText(mine.assetTag);
  await expect(page.getByTestId("report-count")).toContainText("1 row");
  // An IT Executive never sees cost columns.
  await expect(page.getByTestId("report-table").locator("thead")).not.toContainText(/cost/i);

  const excel = page.waitForEvent("download");
  await page.getByTestId("report-xlsx").click();
  expect((await excel).suggestedFilename()).toMatch(/\.xlsx$/);
  const pdfHref = await page.getByTestId("report-pdf").getAttribute("href");
  const pdf = await page.request.get(pdfHref!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");

  // The register page's export link lands on the same report with its filters.
  await page.goto(`/users/it-assets/reports?report=register&q=${encodeURIComponent(mine.assetTag)}`);
  await expect(page.getByTestId("report-count")).toContainText("1 row");

  // An employee gets the plain "not found" for the page and the export.
  await as(context, employee.login);
  const response = await page.goto("/users/it-assets/reports");
  expect(response?.status()).toBe(404);
  const api = await page.request.get("/api/it-assets/reports/register?format=csv");
  expect(api.status()).toBe(404);
});
