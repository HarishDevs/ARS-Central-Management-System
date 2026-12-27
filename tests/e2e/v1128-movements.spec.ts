import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";
import { pickPerson } from "./people";

// v1.128.0 (spec §8, §9, §18): the movements journeys in the browser, on
// their own data (each test creates its people and assets by SQL):
//   1. allocate two assets (asset + accessory) → handover PDF opens → the
//      employee acknowledges (in My assets);
//   2. transfer with approval (IT asks, the IT Assets admin approves on the
//      request page) → the new holder has it;
//   3. return → inspection queue → pass → available again;
//   4. QR scanning page on a phone viewport: manual Asset ID entry; another
//      person's asset shows "not found";
//   5. exit clearance: start → receive all → clear → printable note.
// The server rules are in tests/integration/v1128-movements.int.test.ts.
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
async function person(name: string, roles: string[], managerId: number | null = null): Promise<{ id: number; login: string; name: string }> {
  const login = `e2e1128m-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  await sql("INSERT IGNORE INTO designations (code, name, is_approver) VALUES ('IT_APPROVER', 'Test approver', TRUE)");
  const [designation] = await sql<RowDataPacket[]>("SELECT id FROM designations WHERE code = 'IT_APPROVER'");
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, reporting_manager_id, designation_id, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', ?, ?, TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`, managerId, designation!.id],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function asset(createdBy: number, status = "AVAILABLE"): Promise<{ id: number; assetTag: string }> {
  const [category] = await sql<RowDataPacket[]>("SELECT id FROM asset_categories WHERE code = 'ACCESSORY'");
  const assetTag = `E2E-MV-${tag}-${++n}`;
  const made = await sql<ResultSetHeader>("INSERT INTO assets (asset_tag, qr_token, is_draft, category_id, name, serial_no, status, created_by) VALUES (?, ?, FALSE, ?, ?, ?, ?, ?)", [
    assetTag,
    crypto.randomBytes(16).toString("base64url").slice(0, 22),
    category!.id,
    `E2E kit ${n}`,
    `SN-${tag}-${n}`,
    status,
    createdBy,
  ]);
  await sql("INSERT INTO asset_events (asset_id, event_type, to_status, actor_id, summary) VALUES (?, 'REGISTERED', ?, ?, 'Registered (e2e)')", [made.insertId, status, createdBy]);
  return { id: made.insertId, assetTag };
}
async function as(context: BrowserContext, login: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(login)]);
}
const statusOf = async (id: number) => String((await sql<RowDataPacket[]>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status);

test.beforeAll(async () => {
  await sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
});

async function allocateInUi(page: Page, employee: { name: string }, tags: string[]) {
  await page.goto("/users/it-assets/movements?tab=allocate");
  await pickPerson(page, page.getByLabel("Employee", { exact: true }), employee.name);
  for (const assetTag of tags) {
    await page.getByTestId("allocate-search").fill(assetTag);
    await page.getByRole("checkbox", { name: new RegExp(assetTag) }).check();
  }
  await page.getByTestId("allocate-search").fill("");
  await page.getByRole("button", { name: /^Allocate/ }).click();
  await expect(page.getByTestId("allocate-handover")).toBeVisible();
}

test("allocate an asset and an accessory, open the handover PDF, the employee acknowledges", async ({ page, context }) => {
  const exec = await person("Esha Exec", ["USER", "ASSET_IT_EXEC"]);
  const employee = await person("Eli Employee", ["USER"]);
  const [a, b] = [await asset(exec.id), await asset(exec.id)];
  await as(context, exec.login);
  await allocateInUi(page, employee, [a.assetTag, b.assetTag]);
  expect(await statusOf(a.id)).toBe("ALLOCATED");
  expect(await statusOf(b.id)).toBe("ALLOCATED");
  // The handover PDF (same signed-in context).
  const href = await page.getByTestId("allocate-handover").getByRole("link").getAttribute("href");
  const pdf = await page.request.get(href!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  // Someone else gets a plain 404.
  const stranger = await person("Sam Stranger", ["USER"]);
  await as(context, stranger.login);
  expect((await page.request.get(href!)).status()).toBe(404);
  // The employee acknowledges in My assets (WORKER A1's page).
  await as(context, employee.login);
  const handoverId = href!.split("/").pop();
  await page.goto(`/users/it-assets/mine?handover=${handoverId}`);
  const pending = page.getByTestId("pending-handovers");
  await pending.getByLabel(/I have received the assets/).check();
  await pending.getByRole("button", { name: "Acknowledge receipt" }).click();
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT acknowledged_at FROM asset_handovers WHERE id = ?", [handoverId]))[0]!.acknowledged_at).not.toBeNull();
});

test("transfer with approval: IT asks, the IT Assets admin approves, the new holder has it", async ({ page, context }) => {
  const admin = await person("Ada Admin", ["USER", "ASSET_IT_ADMIN"]);
  const exec = await person("Ezra Exec", ["USER", "ASSET_IT_EXEC"]);
  const from = await person("Fay From", ["USER"]);
  const to = await person("Tom To", ["USER"]);
  const item = await asset(exec.id);
  // The approval types (IT Assets → Settings, WORKER B's page) exist once per database.
  const [types] = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_TRANSFER'");
  if (!Number(types!.n)) {
    await as(context, admin.login);
    await page.goto("/users/it-assets/settings");
    await page.getByRole("button", { name: /set up approval types/i }).click();
    await expect.poll(async () => Number((await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM workflow_definitions WHERE code = 'ASSET_TRANSFER'"))[0]!.n)).toBe(1);
  }
  await as(context, exec.login);
  await allocateInUi(page, from, [item.assetTag]);
  await page.goto(`/users/it-assets/movements?transfer=${item.id}`);
  await pickPerson(page, page.getByLabel("To employee"), to.name);
  // Previous vs new assignment, before sending.
  const comparison = page.getByTestId("transfer-comparison");
  await expect(comparison).toContainText(from.name);
  await expect(comparison).toContainText(to.name);
  await page.getByLabel("Reason").fill("Moved to the other team");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent for approval/i }).first()).toBeVisible();
  expect(await statusOf(item.id)).toBe("ALLOCATED");
  // The approval request is raised just after the row is saved: wait for its number.
  await expect.poll(async () => (await sql<RowDataPacket[]>("SELECT request_id FROM asset_transfers WHERE asset_id = ? ORDER BY id DESC LIMIT 1", [item.id]))[0]?.request_id ?? null).not.toBeNull();
  const [transfer] = await sql<RowDataPacket[]>("SELECT request_id FROM asset_transfers WHERE asset_id = ? ORDER BY id DESC LIMIT 1", [item.id]);
  await page.reload();
  await expect(page.getByTestId("transfer-list")).toContainText("Waiting for approval");
  // The admin approves on the request page.
  await as(context, admin.login);
  await page.goto(`/users/requests/${transfer!.request_id}`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(async () => Number((await sql<RowDataPacket[]>("SELECT custodian_user_id FROM assets WHERE id = ?", [item.id]))[0]!.custodian_user_id)).toBe(to.id);
  const allocations = await sql<RowDataPacket[]>("SELECT user_id, end_reason FROM asset_allocations WHERE asset_id = ? ORDER BY id", [item.id]);
  expect(allocations.map((row) => [Number(row.user_id), row.end_reason])).toEqual([
    [from.id, "TRANSFERRED"],
    [to.id, null],
  ]);
});

test("return, inspection queue, pass: available again", async ({ page, context }) => {
  const exec = await person("Ivy Exec", ["USER", "ASSET_IT_EXEC"]);
  const holder = await person("Hal Holder", ["USER"]);
  const item = await asset(exec.id);
  await as(context, exec.login);
  await allocateInUi(page, holder, [item.assetTag]);
  await page.goto(`/users/it-assets/movements?return=${item.id}`);
  await expect(page.getByRole("checkbox", { name: new RegExp(item.assetTag) })).toBeChecked();
  await page.getByLabel("Condition it came back in").selectOption("FAIR");
  await page.getByRole("button", { name: /^Receive/ }).click();
  await expect.poll(() => statusOf(item.id)).toBe("UNDER_INSPECTION");
  await page.goto(`/users/it-assets/movements?inspect=${item.id}`);
  const row = page.getByTestId(`inspect-form-${item.id}`);
  await row.getByLabel("Result").selectOption("PASS");
  await row.getByRole("button", { name: "Record inspection" }).click();
  await expect.poll(() => statusOf(item.id)).toBe("AVAILABLE");
  await page.goto("/users/it-assets/movements?tab=stock");
  await expect(page.getByTestId("stock-table")).toBeVisible();
});

test("QR scanning page on a phone: manual Asset ID entry, another person's asset is not shown", async ({ page, context }) => {
  const exec = await person("Ola Exec", ["USER", "ASSET_IT_EXEC"]);
  const holder = await person("Pia Phone", ["USER"]);
  const other = await person("Quinn Other", ["USER"]);
  const mine = await asset(exec.id, "ALLOCATED");
  await sql("UPDATE assets SET custodian_user_id = ? WHERE id = ?", [holder.id, mine.id]);
  await sql("INSERT INTO asset_allocations (asset_id, user_id, start_at, allocated_by) VALUES (?, ?, UTC_TIMESTAMP(), ?)", [mine.id, holder.id, exec.id]);
  await page.setViewportSize({ width: 390, height: 844 });
  await as(context, holder.login);
  await page.goto("/users/it-assets/scan");
  await expect(page.getByRole("button", { name: "Start the camera" })).toBeVisible();
  await page.getByLabel(/Or type the Asset ID/).fill(mine.assetTag.toLowerCase());
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByTestId("scan-found")).toContainText(mine.assetTag);
  await expect(page.getByTestId("scan-history-list")).toContainText(mine.assetTag);
  // No sideways scrolling on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await as(context, other.login);
  await page.goto("/users/it-assets/scan");
  await page.getByLabel(/Or type the Asset ID/).fill(mine.assetTag);
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page.getByTestId("scan-not-found")).toBeVisible();
  await expect(page.getByTestId("scan-answer")).not.toContainText(holder.name);
});

test("exit clearance: start, receive all, clear, print the note", async ({ page, context }) => {
  const hrAdmin = await person("Hema HR-IT", ["USER", "ASSET_IT_ADMIN", "ASSET_HR"]);
  const leaver = await person("Lee Leaver", ["USER"]);
  const [a, b] = [await asset(hrAdmin.id), await asset(hrAdmin.id)];
  await as(context, hrAdmin.login);
  await allocateInUi(page, leaver, [a.assetTag, b.assetTag]);
  await page.goto("/users/it-assets/exit");
  await pickPerson(page, page.getByLabel("Employee who is leaving"), leaver.name);
  await page.getByRole("button", { name: "Start exit clearance" }).click();
  await page.getByRole("link", { name: "Open the clearance" }).click();
  await expect(page.getByTestId("exit-held-list")).toContainText(a.assetTag);
  // Clearing is refused while assets are held.
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, clear" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /still hold 2 assets/ })).toBeVisible();
  await page.getByRole("button", { name: "Receive all" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, receive all" }).click();
  await expect.poll(() => statusOf(a.id)).toBe("UNDER_INSPECTION");
  await page.reload();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, clear" }).click();
  await expect(page.getByTestId("exit-clearance-note")).toContainText(leaver.name);
  await expect(page.getByRole("button", { name: "Print clearance note" })).toBeVisible();
});
