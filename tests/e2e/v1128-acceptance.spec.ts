import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { chooseDate, db, sessionCookie } from "./db";
import { pickPerson } from "./people";

// v1.128.0 final acceptance (spec §23), one test, on its own data:
// an IT Executive registers a laptop → Asset ID and QR → Finance records the
// purchase cost (purchase and warranty dates came with the registration) →
// allocated → the employee acknowledges → the employee changes department →
// the laptop is transferred to the new department (approved) → the employee
// reports a fault → maintenance record → repair completed → inspected → the
// laptop is returned → IT verifies its condition → allocated to another
// employee → a physical audit verifies it at its location → Finance views the
// depreciation schedule and book value → it is returned, retired and disposed
// of, each with its approval. The full history is checked at the end.
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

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
async function person(name: string, roles: string[], departmentId: number | null = null): Promise<{ id: number; login: string; name: string }> {
  const login = `e2e1128acc-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, department_id, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', ?, TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`, departmentId],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function as(context: BrowserContext, login: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(login)]);
}
const row = async (id: number) => (await sql<RowDataPacket[]>("SELECT status, custodian_user_id, department_id, location_id FROM assets WHERE id = ?", [id]))[0]!;
const statusOf = async (id: number) => String((await row(id)).status);
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function approve(page: Page, context: BrowserContext, login: string, requestId: number) {
  await as(context, login);
  await page.goto(`/users/requests/${requestId}`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
}
async function allocate(page: Page, employee: { name: string }, assetTag: string) {
  await page.goto("/users/it-assets/movements?tab=allocate");
  await pickPerson(page, page.getByLabel("Employee", { exact: true }), employee.name);
  await page.getByTestId("allocate-search").fill(assetTag);
  await page.getByRole("checkbox", { name: new RegExp(assetTag) }).check();
  await page.getByTestId("allocate-search").fill("");
  await page.getByRole("button", { name: /^Allocate/ }).click();
  await expect(page.getByTestId("allocate-handover")).toBeVisible();
}
async function inspectPass(page: Page, assetId: number) {
  await page.goto(`/users/it-assets/movements?inspect=${assetId}`);
  const form = page.getByTestId(`inspect-form-${assetId}`);
  await form.getByLabel("Result").selectOption("PASS");
  await form.getByRole("button", { name: "Record inspection" }).click();
}
async function returnIt(page: Page, assetId: number, condition: string) {
  await page.goto(`/users/it-assets/movements?return=${assetId}`);
  await page.getByLabel("Condition it came back in").selectOption(condition);
  await page.getByRole("button", { name: /^Receive/ }).click();
  await expect.poll(() => statusOf(assetId)).toBe("UNDER_INSPECTION");
}

test("v1128 §23: a laptop from registration to disposal, with history at every step", async ({ page, context }) => {
  await sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
  const sales = (await sql<ResultSetHeader>("INSERT INTO departments (code, name) VALUES (?, ?)", [`ACC1${tag}`.slice(0, 20), `Acceptance Sales ${tag}`])).insertId;
  const ops = (await sql<ResultSetHeader>("INSERT INTO departments (code, name) VALUES (?, ?)", [`ACC2${tag}`.slice(0, 20), `Acceptance Operations ${tag}`])).insertId;
  const office = (await sql<ResultSetHeader>("INSERT INTO asset_locations (code, name, kind) VALUES (?, ?, 'OFFICE')", [`ACC-L-${tag}`, `Acceptance office ${tag}`])).insertId;
  const exec = await person("Ivan Exec", ["USER", "ASSET_IT_EXEC"]);
  const admin = await person("Iris Admin", ["USER", "ASSET_IT_ADMIN"]);
  const finance = await person("Farah Finance", ["USER", "ASSET_FINANCE"]);
  const management = await person("Manu Management", ["USER", "ASSET_MANAGEMENT"]);
  const auditor = await person("Aldo Auditor", ["USER", "ASSET_IT_AUDITOR"]);
  const first = await person("Emma Employee", ["USER"], sales);
  const second = await person("Omar Other", ["USER"], ops);
  const serial = `ACC-${tag}-LAPTOP`;

  // The five approval types (IT Assets → Settings), once per database.
  if (!Number((await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_DISPOSE'"))[0]!.n)) {
    await as(context, admin.login);
    await page.goto("/users/it-assets/settings");
    await page.getByRole("button", { name: /set up approval types/i }).click();
    await expect.poll(async () => Number((await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_DISPOSE'"))[0]!.n)).toBe(1);
  }

  // 1. The IT Executive registers the laptop: Asset ID and QR code, purchase and warranty dates.
  await as(context, exec.login);
  await page.goto("/users/it-assets/register/new");
  await page.getByLabel("Category").selectOption({ label: "Laptop" });
  await page.getByLabel("Processor").fill("Test CPU 5");
  await page.getByLabel("RAM (GB)").fill("16");
  await page.getByLabel("Storage").fill("512 GB SSD");
  await page.getByLabel("Name", { exact: true }).fill(`Acceptance laptop ${tag}`);
  await page.getByLabel("Serial number").fill(serial);
  await chooseDate(page, "purchaseDate", today());
  await chooseDate(page, "warrantyEnd", `${Number(today().slice(0, 4)) + 3}${today().slice(4)}`);
  await page.getByRole("combobox", { name: /^Location/ }).selectOption({ label: `Acceptance office ${tag}` });
  await page.getByLabel("Starting status").selectOption("AVAILABLE");
  await page.getByRole("button", { name: "Register asset" }).click();
  await expect(page).toHaveURL(/\/users\/it-assets\/\d+\?saved=submitted/);
  const assetId = Number(new URL(page.url()).pathname.split("/").pop());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^ARS-LAP-\d{5}$/);
  const assetTag = (await page.getByRole("heading", { level: 1 }).textContent())!.trim();
  await expect(page.getByTestId("form-qr")).toBeVisible();
  expect((await sql<RowDataPacket[]>("SELECT qr_token FROM assets WHERE id = ?", [assetId]))[0]!.qr_token).toHaveLength(22);

  // 2. Finance records the purchase cost (IT Executives can't see or set costs).
  await as(context, finance.login);
  await page.goto(`/users/it-assets/${assetId}/edit`);
  await page.getByRole("textbox", { name: /^Purchase cost/ }).fill("90000");
  await page.getByRole("button", { name: /^Save/ }).first().click();
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT purchase_cost FROM assets WHERE id = ?", [assetId]))[0]!.purchase_cost)).toBe("90000.00");

  // 3. Allocated to the first employee, who acknowledges the handover.
  await as(context, exec.login);
  await allocate(page, first, assetTag);
  expect(await statusOf(assetId)).toBe("ALLOCATED");
  await as(context, first.login);
  await page.goto("/users/it-assets/mine");
  const pending = page.getByTestId("pending-handovers");
  await expect(pending).toContainText(`Acceptance laptop ${tag}`);
  await pending.getByLabel(/I have received the assets/).check();
  await pending.getByRole("button", { name: "Acknowledge receipt" }).click();
  await expect(page.getByText("Receipt acknowledged. Thank you.")).toBeVisible();

  // 4. The employee moves to Operations (HR, Admin → Users); the laptop's department follows by an approved transfer.
  await sql("UPDATE users SET department_id = ? WHERE id = ?", [ops, first.id]);
  await as(context, exec.login);
  await page.goto(`/users/it-assets/movements?transfer=${assetId}`);
  await page.getByTestId("transfer-form").getByLabel("To department").selectOption({ label: `Acceptance Operations ${tag}` });
  await expect(page.getByTestId("transfer-comparison")).toContainText(`Acceptance Operations ${tag}`);
  await page.getByTestId("transfer-form").getByLabel("Reason").fill("The holder moved to Operations");
  await page.getByRole("button", { name: "Send for approval" }).click();
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT request_id FROM asset_transfers WHERE asset_id = ?", [assetId]))[0]?.request_id ?? null).not.toBeNull();
  const [transfer] = await sql<RowDataPacket[]>("SELECT request_id FROM asset_transfers WHERE asset_id = ?", [assetId]);
  await approve(page, context, admin.login, Number(transfer!.request_id));
  await expect.poll(async () => Number((await row(assetId)).department_id)).toBe(ops);
  expect(Number((await row(assetId)).custodian_user_id)).toBe(first.id);

  // 5. A fault: the employee reports it; IT repairs it; inspection passes; still with the employee.
  await as(context, first.login);
  await page.goto(`/users/it-assets/maintenance/new?asset=${assetId}`);
  // An employee gets the short "Report a problem" form.
  await page.getByLabel("What is wrong?").fill("The keyboard stopped working");
  await page.getByRole("button", { name: "Report problem" }).click();
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT id FROM asset_maintenance WHERE asset_id = ?", [assetId])).length).toBe(1);
  const [maintenance] = await sql<RowDataPacket[]>("SELECT id FROM asset_maintenance WHERE asset_id = ?", [assetId]);
  await as(context, exec.login);
  await page.goto(`/users/it-assets/maintenance/${maintenance!.id}`);
  await page.getByTestId("maintenance-start").getByRole("button", { name: "Start repair" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Start repair" }).click();
  await expect.poll(() => statusOf(assetId)).toBe("UNDER_REPAIR");
  await page.getByTestId("maintenance-close-open").click();
  await page.getByTestId("maintenance-close").getByLabel("What was done").fill("Replaced the keyboard");
  await page.getByTestId("maintenance-close").getByRole("button", { name: "Close record" }).click();
  await expect.poll(() => statusOf(assetId)).toBe("UNDER_INSPECTION");
  await inspectPass(page, assetId);
  await expect.poll(() => statusOf(assetId)).toBe("ALLOCATED");

  // 6. Returned; IT verifies its condition; allocated to the second employee.
  await returnIt(page, assetId, "GOOD");
  await inspectPass(page, assetId);
  await expect.poll(() => statusOf(assetId)).toBe("AVAILABLE");
  await allocate(page, second, assetTag);
  expect(Number((await row(assetId)).custodian_user_id)).toBe(second.id);

  // 7. A physical audit at its location verifies it (phone screen, Asset ID typed).
  const audit = await sql<ResultSetHeader>("INSERT INTO asset_audits (audit_no, title, location_id, status, starts_on, due_on, created_by) VALUES (?, ?, ?, 'PLANNED', CURDATE(), CURDATE(), ?)", [`AUD-ACC-${tag}`, `Acceptance audit ${tag}`, office, admin.id]);
  await sql("INSERT INTO asset_audit_auditors (audit_id, user_id) VALUES (?, ?)", [audit.insertId, auditor.id]);
  await page.setViewportSize({ width: 390, height: 844 });
  await as(context, auditor.login);
  await page.goto(`/users/it-assets/audits/${audit.insertId}`);
  await page.getByRole("button", { name: "Start the audit" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByTestId("open-scan").click();
  await page.getByLabel(/Or type the Asset ID/).fill(assetTag);
  await page.getByTestId("scanner-manual").getByRole("button", { name: "Look up" }).click();
  await expect(page.getByTestId("verify-asset")).toContainText(assetTag);
  await page.getByTestId("verify-send").click();
  await expect(page.getByTestId("scan-results")).toContainText(/verified/i);
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT result FROM asset_audit_items WHERE audit_id = ? AND asset_id = ?", [audit.insertId, assetId]))[0]?.result)).toBe("VERIFIED");
  await page.setViewportSize({ width: 1280, height: 900 });

  // 8. Finance views the depreciation schedule and the book value; an IT Executive can't.
  await as(context, finance.login);
  await page.goto(`/users/it-assets/${assetId}?tab=depreciation`);
  await expect(page.getByTestId("dep-annual")).toBeVisible();
  await expect(page.getByTestId("dep-annual")).toContainText("₹");
  await as(context, exec.login);
  await page.goto(`/users/it-assets/${assetId}?tab=depreciation`);
  await expect(page.getByTestId("dep-annual")).toHaveCount(0);

  // 9. Returned at end of life, retired (Management approves), disposed (Finance, then Management approve), completed.
  await returnIt(page, assetId, "POOR");
  await inspectPass(page, assetId);
  await expect.poll(() => statusOf(assetId)).toBe("AVAILABLE");
  await as(context, admin.login);
  await page.goto(`/users/it-assets/disposals?asset=${assetId}`);
  const retire = page.getByTestId("retire-form");
  await retire.getByLabel("Reason").fill("End of life");
  await retire.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent for approval/i }).first()).toBeVisible();
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT request_id FROM asset_retirements WHERE asset_id = ?", [assetId]))[0]?.request_id ?? null).not.toBeNull();
  const [retirement] = await sql<RowDataPacket[]>("SELECT request_id FROM asset_retirements WHERE asset_id = ?", [assetId]);
  await approve(page, context, management.login, Number(retirement!.request_id));
  await expect.poll(() => statusOf(assetId)).toBe("RETIRED");

  await as(context, admin.login);
  await page.goto(`/users/it-assets/disposals?asset=${assetId}`);
  const dispose = page.getByTestId("dispose-form");
  await dispose.getByLabel("Method").selectOption("E_WASTE");
  await dispose.getByLabel(/Expected value/).fill("1500");
  await dispose.getByLabel("Reason").fill("Certified e-waste recycler");
  await dispose.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent for approval/i }).first()).toBeVisible();
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT id, disposal_no, request_id FROM asset_disposals WHERE asset_id = ?", [assetId]))[0]?.request_id ?? null).not.toBeNull();
  const [disposal] = await sql<RowDataPacket[]>("SELECT id, disposal_no, request_id FROM asset_disposals WHERE asset_id = ?", [assetId]);
  await approve(page, context, finance.login, Number(disposal!.request_id));
  await approve(page, context, management.login, Number(disposal!.request_id));
  await expect.poll(async () => String((await sql<RowDataPacket[]>("SELECT status FROM asset_disposals WHERE id = ?", [disposal!.id]))[0]!.status)).toBe("APPROVED");
  await as(context, admin.login);
  await page.goto("/users/it-assets/disposals");
  const complete = page.getByTestId(`complete-${disposal!.disposal_no}`);
  await complete.getByLabel(/Final value/).fill("1500");
  await complete.getByLabel(/data on it has been wiped/).check();
  await complete.getByRole("button", { name: "Complete the disposal" }).click();
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  await expect.poll(() => statusOf(assetId)).toBe("DISPOSED");

  // 10. The full history: every step is on the asset's timeline, in order.
  const events = (await sql<RowDataPacket[]>("SELECT event_type FROM asset_events WHERE asset_id = ? ORDER BY id", [assetId])).map((event) => String(event.event_type));
  const expected = ["REGISTERED", "ALLOCATE", "ACKNOWLEDGED", "TRANSFER_REQUESTED", "TRANSFERRED", "MAINTENANCE_OPENED", "REPAIR_START", "REPAIR_CLOSE", "INSPECT_PASS", "RETURN", "INSPECT_PASS", "ALLOCATE", "RETURN", "INSPECT_PASS", "RETIRE_REQUESTED", "RETIRE_APPROVED", "DISPOSAL_REQUESTED", "DISPOSE_COMPLETED"];
  let at = -1;
  for (const type of expected) {
    const next = events.indexOf(type, at + 1);
    expect(next, `${type} after position ${at} in ${events.join(", ")}`).toBeGreaterThan(at);
    at = next;
  }
  await page.goto(`/users/it-assets/${assetId}?tab=history`);
  const history = page.getByTestId("asset-history");
  await expect(history).toContainText(/Registered as ARS-LAP-\d{5}/);
  await expect(history).toContainText(/Disposed/);
});
