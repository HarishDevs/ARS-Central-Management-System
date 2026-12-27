import { expect, test, type BrowserContext } from "@playwright/test";
import type mysql from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.128.0 (WORKER A1): IT Assets registration and the secure profile,
// through the real pages: register a laptop through the form (with an
// invoice), the duplicate serial message, the profile's history, the
// employee acknowledging a handover in My assets, another employee being
// refused the profile, and the profile on a phone. Own data only (made here).
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36).toUpperCase();
const EXEC = `E2E_A1_EXEC_${stamp}`;
const ADMIN = `E2E_A1_ADMIN_${stamp}`;
const EMP = `E2E_A1_EMP_${stamp}`;
const OTHER = `E2E_A1_OTHER_${stamp}`;
const SERIAL = `A1-${stamp}-01`;
const PDF = Buffer.from("%PDF-1.4\n%v1128 invoice sample\n%%EOF\n");
let profilePath = "";
let seededAssetId = 0;

async function user(conn: mysql.Connection, loginId: string, name: string, role: string | null): Promise<number> {
  const [result] = await conn.query<mysql.ResultSetHeader>("INSERT INTO users (login_id, name, email, sign_in_method, active, module_access) VALUES (?, ?, ?, 'GOOGLE', TRUE, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')", [loginId, name, `${loginId.toLowerCase()}@example.test`]);
  await conn.query("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [result.insertId, role ? ["USER", role] : ["USER"]]);
  return result.insertId;
}

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

test.beforeAll(async () => {
  const conn = await db();
  try {
    await conn.query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
    const execId = await user(conn, EXEC, `A1 Exec ${stamp}`, "ASSET_IT_EXEC");
    await user(conn, ADMIN, `A1 Admin ${stamp}`, "ASSET_IT_ADMIN");
    const empId = await user(conn, EMP, `A1 Employee ${stamp}`, null);
    await user(conn, OTHER, `A1 Other ${stamp}`, null);
    // An asset already allocated to the employee, waiting for acknowledgement (as allocateAssets leaves it).
    const [category] = await conn.query<mysql.RowDataPacket[]>("SELECT id FROM asset_categories WHERE code = 'MONITOR'");
    const token = `a1e2e${stamp}`.padEnd(22, "x").slice(0, 22);
    const [asset] = await conn.query<mysql.ResultSetHeader>(
      "INSERT INTO assets (asset_tag, qr_token, is_draft, category_id, name, status, specs_json, custodian_user_id, created_by) VALUES (?, ?, FALSE, ?, ?, 'ALLOCATED', JSON_OBJECT('screen', '24 inch'), ?, ?)",
      [`ARS-E2E-${stamp}`.slice(0, 40), token, category[0]!.id, `A1 Monitor ${stamp}`, empId, execId],
    );
    seededAssetId = asset.insertId;
    const [handover] = await conn.query<mysql.ResultSetHeader>("INSERT INTO asset_handovers (handover_no, kind, user_id, issued_by) VALUES (?, 'ISSUE', ?, ?)", [`HND-E2E-${stamp}`.slice(0, 30), empId, execId]);
    await conn.query("INSERT INTO asset_allocations (asset_id, user_id, handover_id, start_at, allocated_by) VALUES (?, ?, ?, UTC_TIMESTAMP(), ?)", [seededAssetId, empId, handover.insertId, execId]);
    await conn.query("INSERT INTO asset_events (asset_id, event_type, to_status, actor_id, summary) VALUES (?, 'ALLOCATE', 'ALLOCATED', ?, 'Allocated (e2e setup)')", [seededAssetId, execId]);
  } finally {
    await conn.end();
  }
});

test("v1128 an IT Executive registers a laptop with an invoice through the form", async ({ page, context }) => {
  await as(context, EXEC);
  await page.goto("/users/it-assets/register/new");
  await expect(page.getByRole("heading", { name: "Register an asset" })).toBeVisible();
  // No financial inputs for an IT Executive.
  await expect(page.getByLabel("Purchase cost (₹)")).toHaveCount(0);
  await page.getByLabel("Category").selectOption({ label: "Laptop" });
  // The category's specification fields appear once it is chosen.
  await page.getByLabel("Processor").fill("Intel i5-1345U");
  await page.getByLabel("RAM (GB)").fill("16");
  await page.getByLabel("Storage").fill("512 GB SSD");
  await page.getByLabel("Name", { exact: true }).fill(`E2E Latitude ${stamp}`);
  await page.getByLabel("Serial number").fill(SERIAL);
  await page.getByLabel("Choose the invoice").setInputFiles({ name: "invoice-e2e.pdf", mimeType: "application/pdf", buffer: PDF });
  await page.getByLabel("Starting status").selectOption("AVAILABLE");
  await page.getByRole("button", { name: "Register asset" }).click();
  await expect(page).toHaveURL(/\/users\/it-assets\/\d+\?saved=submitted/);
  profilePath = new URL(page.url()).pathname;
  await expect(page.getByTestId("asset-saved")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^ARS-LAP-\d{5}$/);
  await expect(page.getByTestId("form-qr")).toBeVisible();
  // The invoice was stored, but an IT Executive (no financial right) can't open it.
  await page.goto(`${profilePath}?tab=documents`);
  await expect(page.getByTestId("documents-withheld")).toContainText("1 invoice");
});

test("v1128 the same serial number in the same category is refused with a clear message", async ({ page, context }) => {
  await as(context, EXEC);
  await page.goto("/users/it-assets/register/new");
  await page.getByLabel("Category").selectOption({ label: "Laptop" });
  await page.getByLabel("Name", { exact: true }).fill(`E2E duplicate ${stamp}`);
  await page.getByLabel("Serial number").fill(SERIAL.toLowerCase().replace(/-/g, " "));
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText(/This serial number is already registered \(ARS-LAP-\d{5}\)/).first()).toBeVisible();
  await expect(page).toHaveURL(/\/register\/new$/);
});

test("v1128 the profile shows the complete history; an IT Admin opens the invoice", async ({ page, context }) => {
  await as(context, ADMIN);
  await page.goto(`${profilePath}?tab=history`);
  const history = page.getByTestId("asset-history");
  await expect(history).toContainText(/Registered as ARS-LAP-\d{5}/);
  await expect(history).toContainText("Invoice added: invoice-e2e.pdf");
  await page.goto(`${profilePath}?tab=documents`);
  const link = page.getByRole("link", { name: "invoice-e2e.pdf", exact: true });
  await expect(link).toBeVisible();
  const response = await page.request.get((await link.getAttribute("href")) ?? "");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/pdf");
});

test("v1128 an employee acknowledges a handover in My assets; another employee can't open the asset", async ({ page, context }) => {
  await as(context, EMP);
  await page.goto("/users/it-assets/mine");
  const pending = page.getByTestId("pending-handovers");
  await expect(pending).toContainText(`A1 Monitor ${stamp}`);
  await pending.getByLabel(/I have received the assets/).check();
  await pending.getByRole("button", { name: "Acknowledge receipt" }).click();
  await expect(page.getByText("Receipt acknowledged. Thank you.")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("pending-handovers")).toHaveCount(0);
  await expect(page.getByTestId("handover-history")).toContainText("Acknowledged");
  // The holder's compact profile: no purchase details, and Report a problem.
  await page.goto(`/users/it-assets/${seededAssetId}`);
  await expect(page.getByTestId("report-problem")).toBeVisible();
  await expect(page.getByText("Purchase cost")).toHaveCount(0);

  await as(context, OTHER);
  const refused = await page.goto(`/users/it-assets/${seededAssetId}`);
  expect(refused?.status()).toBe(404);
  // The asset's own Register / History pages are staff only.
  expect((await page.goto("/users/it-assets/register"))?.status()).toBe(404);
});

test("v1128 the profile works on a phone", async ({ page, context }) => {
  await as(context, ADMIN);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(profilePath);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("asset-summary")).toBeVisible();
  // Nothing scrolls the page sideways.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByRole("navigation", { name: "Asset sections" }).getByRole("link", { name: "History" }).click();
  await expect(page.getByTestId("asset-history")).toBeVisible();
});
