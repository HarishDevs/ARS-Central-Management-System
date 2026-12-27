import { expect, test, type BrowserContext } from "@playwright/test";
import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";

// v1.128.0: Super Admin → Control → IT Assets and the IT Assets calendar
// source in the browser, on their own data (people and assets made by SQL):
//   1. the Super Admin finds an asset from the control panel, opens it, sees
//      that the Asset ID can't change, forces the status with a reason
//      (confirmation summary), and the asset's history shows it;
//   2. an employee sees the return date of the asset they hold on the calendar.
// The server rules are in tests/integration/v1128-superadmin.int.test.ts.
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
  const login = `e2e1128s-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, active, last_login_at, module_access) VALUES (?, ?, ?, 'GOOGLE', TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function asset(createdBy: number, status = "AVAILABLE"): Promise<{ id: number; assetTag: string }> {
  const [category] = await sql<RowDataPacket[]>("SELECT id FROM asset_categories WHERE code = 'ACCESSORY'");
  const assetTag = `E2E-SA-${tag}-${++n}`;
  const made = await sql<ResultSetHeader>("INSERT INTO assets (asset_tag, qr_token, is_draft, category_id, name, serial_no, status, created_by) VALUES (?, ?, FALSE, ?, ?, ?, ?, ?)", [
    assetTag,
    crypto.randomBytes(16).toString("base64url").slice(0, 22),
    category!.id,
    `E2E SA kit ${n}`,
    `SN-SA-${tag}-${n}`,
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
const indiaDay = (offsetDays: number) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  await sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
});

test("Super Admin forces an asset's status from Control, with a reason", async ({ page, context }) => {
  const [superAdmin] = await sql<RowDataPacket[]>("SELECT id FROM users WHERE login_id = 'E2E_SUPER'");
  const item = await asset(Number(superAdmin!.id));
  await as(context, "E2E_SUPER");
  await page.goto("/superadmin/control");
  await page.getByTestId("control-assets-link").click();
  await expect(page).toHaveURL(/\/superadmin\/control\/asset$/);
  await page.getByTestId("asset-control-search").fill(item.assetTag);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByTestId("asset-control-results").getByRole("link", { name: item.assetTag }).click();
  await expect(page.getByTestId("asset-id-note")).toContainText("never changes");

  await page.getByTestId("asset-force-status-open").click();
  const form = page.getByTestId("asset-force-status");
  await form.getByLabel("New status").selectOption("MISSING");
  await form.getByLabel("Reason").fill("Not found in the e2e store room check");
  await form.getByRole("button", { name: "Set status" }).click();
  const summary = page.getByTestId("control-confirm-summary");
  await expect(summary).toContainText("Missing");
  await expect(summary).toContainText("e2e store room");
  await page.getByRole("button", { name: /^Yes, set status/ }).click();
  await expect(page.getByRole("heading", { name: "Earlier Super Admin changes" })).toBeVisible();
  await expect(page.getByText(/from Available to Missing/)).toBeVisible();
  const [row] = await sql<RowDataPacket[]>("SELECT status FROM assets WHERE id = ?", [item.id]);
  expect(row!.status).toBe("MISSING");
});

test("an employee sees the return date of the asset they hold on the calendar", async ({ page, context }) => {
  const exec = await person("Sana Exec", ["USER", "ASSET_IT_EXEC"]);
  const employee = await person("Ravi Holder", ["USER"]);
  const item = await asset(exec.id, "ALLOCATED");
  const due = indiaDay(3);
  await sql("INSERT INTO asset_allocations (asset_id, user_id, start_at, expected_return_on, allocated_by) VALUES (?, ?, UTC_TIMESTAMP(), ?, ?)", [item.id, employee.id, due, exec.id]);
  await sql("UPDATE assets SET custodian_user_id = ? WHERE id = ?", [employee.id, item.id]);
  await as(context, employee.login);
  await page.goto(`/users/calendar?view=day&date=${due}&k=asset`);
  const list = page.getByTestId("calendar-list");
  await expect(list.getByRole("link", { name: new RegExp(`Return due: E2E SA kit`) })).toHaveAttribute("href", `/users/it-assets/${item.id}`);
});
