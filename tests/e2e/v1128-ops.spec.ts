import { expect, test, type BrowserContext } from "@playwright/test";
import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";
import { pickPerson } from "./people";

// v1.128.0 (worker B): the IT Assets operations journeys in the browser, on
// their own data (people and assets made by SQL):
//   1. maintenance: open a record for an asset, start the repair, close it;
//   2. Excel import: upload a CSV, preview (one row with a problem), download
//      the error report, import the valid row;
//   3. licences: add a licence and assign a seat to a person;
//   4. masters: add a category;
//   5. settings: set up the approval types.
// The server rules are in tests/integration/v1128-ops.int.test.ts.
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
  const login = `e2e1128op-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function asset(createdBy: number): Promise<{ id: number; assetTag: string }> {
  const [category] = await sql<RowDataPacket[]>("SELECT id FROM asset_categories WHERE code = 'ACCESSORY'");
  const assetTag = `E2E-OP-${tag}-${++n}`;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO assets (asset_tag, qr_token, is_draft, category_id, name, serial_no, status, dep_method, created_by) VALUES (?, ?, FALSE, ?, ?, ?, 'AVAILABLE', 'NONE', ?)",
    [assetTag, crypto.randomBytes(16).toString("base64url").slice(0, 22), category!.id, `E2E repair kit ${n}`, `SN-OP-${tag}-${n}`, createdBy],
  );
  await sql("INSERT INTO asset_events (asset_id, event_type, to_status, actor_id, summary) VALUES (?, 'REGISTERED', 'AVAILABLE', ?, 'Registered (e2e)')", [made.insertId, createdBy]);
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

test("maintenance: open, start the repair, close (asset goes to inspection)", async ({ page, context }) => {
  const admin = await person("Mira Maint", ["USER", "ASSET_IT_ADMIN"]);
  const item = await asset(admin.id);
  await as(context, admin.login);
  await page.goto(`/users/it-assets/maintenance/new?asset=${item.id}`);
  await page.getByLabel("Problem or work to do").fill("Fan makes a grinding noise");
  await page.getByRole("button", { name: "Open record" }).click();
  await expect(page).toHaveURL(/\/users\/it-assets\/maintenance\/\d+/);
  await page.getByTestId("maintenance-start").getByRole("button", { name: "Start repair" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Start repair" }).click();
  await expect.poll(() => statusOf(item.id)).toBe("UNDER_REPAIR");
  await page.getByTestId("maintenance-close-open").click();
  await page.getByTestId("maintenance-close").getByLabel("What was done").fill("Replaced the fan");
  await page.getByTestId("maintenance-close").getByRole("button", { name: "Close record" }).click();
  await expect.poll(() => statusOf(item.id)).toBe("UNDER_INSPECTION");
  await page.goto("/users/it-assets/maintenance?state=closed");
  await expect(page.getByTestId("maintenance-list")).toContainText(item.assetTag);
});

test("Excel import: preview with a problem row, error report download, import the valid row", async ({ page, context }) => {
  const admin = await person("Ivo Import", ["USER", "ASSET_IT_EXEC", "ASSET_IT_ADMIN"]);
  await as(context, admin.login);
  await page.goto("/users/it-assets/import");
  const csv = ["Category,Asset name,Serial number", `ACCESSORY,E2E imported dock ${tag},IMP-${tag}-1`, `NO-SUCH-CATEGORY,Broken row ${tag},IMP-${tag}-2`].join("\n");
  await page.getByTestId("import-file").setInputFiles({ name: `e2e-${tag}.csv`, mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByTestId("import-check").click();
  await expect(page.getByTestId("import-counts")).toContainText("1 new");
  await expect(page.getByTestId("import-preview")).toContainText("Not imported");
  const download = page.waitForEvent("download");
  await page.getByTestId("import-error-report").click();
  expect((await download).suggestedFilename()).toMatch(/error-report\.xlsx$/);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-summary")).toContainText("1 created");
  const [made] = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM assets WHERE name = ? AND import_batch_id IS NOT NULL", [`E2E imported dock ${tag}`]);
  expect(Number(made!.n)).toBe(1);
  const [broken] = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM assets WHERE name = ?", [`Broken row ${tag}`]);
  expect(Number(broken!.n)).toBe(0);
});

test("licences: add a licence and assign a seat", async ({ page, context }) => {
  const exec = await person("Lena Licence", ["USER", "ASSET_IT_EXEC"]);
  const holder = await person("Seat Holder", ["USER"]);
  await as(context, exec.login);
  await page.goto("/users/it-assets/licences");
  await page.getByTestId("add-licence").click();
  const form = page.getByTestId("licence-form");
  await form.getByLabel("Name", { exact: true }).fill(`E2E Office ${tag}`);
  await form.getByLabel("Seats").fill("2");
  // An IT Executive never sees the cost field.
  await expect(form.getByLabel("Cost (₹)")).toHaveCount(0);
  await form.getByRole("button", { name: "Add" }).click();
  await expect(page).toHaveURL(/\/users\/it-assets\/licences\/\d+/);
  await page.getByTestId("assign-seat").click();
  await pickPerson(page, page.getByTestId("seat-person").getByRole("button", { name: "Person", exact: true }), holder.name);
  await page.getByTestId("seat-person").getByRole("button", { name: "Assign to person" }).click();
  await expect(page.getByTestId("seat-count")).toContainText("1 of 2");
  await expect(page.getByTestId("seat-list")).toContainText(holder.name);
});

test("masters: add a category", async ({ page, context }) => {
  const admin = await person("Max Masters", ["USER", "ASSET_IT_ADMIN"]);
  await as(context, admin.login);
  await page.goto("/users/it-assets/masters");
  await page.getByTestId("add-category").click();
  const form = page.getByTestId("category-form");
  const code = `E2E${tag}`.slice(0, 20);
  await form.getByLabel("Code").fill(code);
  await form.getByLabel("Name").fill(`E2E tablets ${tag}`);
  await form.getByLabel("Asset ID prefix").fill(`T${tag}`.slice(0, 8));
  await form.getByRole("button", { name: "Add field" }).click();
  await form.getByLabel("Field 1 key").fill("screen_in");
  await form.getByLabel("Field 1 label").fill("Screen (inches)");
  await form.getByLabel("Method").selectOption("NONE");
  await form.getByRole("button", { name: "Add category" }).click();
  await expect(page.getByTestId("category-list")).toContainText(`E2E tablets ${tag}`);
  const [row] = await sql<RowDataPacket[]>("SELECT spec_fields_json FROM asset_categories WHERE code = ?", [code]);
  expect(JSON.stringify(row!.spec_fields_json)).toContain("screen_in");
});

test("settings: approval types set up from IT Assets settings", async ({ page, context }) => {
  const admin = await person("Sid Settings", ["USER", "ASSET_IT_ADMIN"]);
  await as(context, admin.login);
  await page.goto("/users/it-assets/settings");
  const panel = page.getByTestId("approval-types");
  const setUp = panel.getByRole("button", { name: /set up approval types/i });
  if (await setUp.count()) {
    await setUp.click();
    await expect(panel.getByText("Not set up")).toHaveCount(0);
  }
  await expect(panel.getByText("Set up", { exact: true })).toHaveCount(5);
  await expect(page.getByText("Roles are assigned by a Super Admin in Admin → Users.")).toBeVisible();
});
