import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, motionSettled, sessionCookie } from "./db";
import { pickPerson } from "./people";

// v1.111.0 (D-648, owner 5 Dec 2026: "if I am not an approver I don't need
// this delegatee field at all"). Out of office through the real screens: a
// person who isn't an approver sees no delegate picker and saves the dates
// alone; an approver still sees it and can't save without one. A fresh
// non-approver is made here, so nothing other specs did to E2E_STAFF / E2E_REQ
// (pending approvals, steps naming them) can change the answer.
test.describe.configure({ mode: "serial" });

const LOGIN = "E2E_OOO_PLAIN";

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId, { tourDone: true })]);
}
async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
  await motionSettled(page);
}
const indiaDay = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
const dmy = (day: string) => `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}`;

async function chooseDays(page: Page, from: string, to: string) {
  await page.getByTestId("delegation-dates-button").click();
  const start = page.locator("#d-dates-start");
  await start.fill(dmy(from));
  await start.press("Tab");
  const due = page.locator("#d-dates-due");
  await due.fill(dmy(to));
  await due.press("Enter");
  await expect(page.locator('main input[type="hidden"][name="endsOn"]')).toHaveValue(to);
}

test.beforeAll(async () => {
  const conn = await db();
  try {
    const [designation] = await conn.query<import("mysql2/promise").RowDataPacket[]>("SELECT id FROM designations WHERE code = 'E2E_EXEC'");
    await conn.query(
      "INSERT IGNORE INTO users (login_id, name, email, sign_in_method, designation_id, active, last_login_at, module_access) VALUES (?, 'Omkar Plain', 'e2e_ooo_plain@example.test', 'GOOGLE', ?, TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK')",
      [LOGIN, designation[0]!.id],
    );
    await conn.query("INSERT IGNORE INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u JOIN roles r ON r.code = 'USER' WHERE u.login_id = ?", [LOGIN]);
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    // Close what this spec opened so later specs see nobody away.
    await conn.query(
      "UPDATE delegations d JOIN users u ON u.id = d.user_id SET d.ended_at = CURRENT_TIMESTAMP WHERE d.ended_at IS NULL AND (u.login_id = ? OR (u.login_id = 'E2E_MGR' AND d.reason = 'v1111 e2e'))",
      [LOGIN],
    );
  } finally {
    await conn.end();
  }
});

test("someone who isn't an approver sees no delegate picker and saves the dates alone", async ({ page, context }) => {
  await as(context, LOGIN);
  await page.goto("/users/delegation");
  await settle(page);
  await expect(page.locator("#d-delegate")).toHaveCount(0);
  await expect(page.getByTestId("delegation-no-delegate")).toContainText("You aren't an approver");
  await chooseDays(page, indiaDay(40), indiaDay(41));
  await page.getByRole("button", { name: "Set out of office" }).click();
  await expect(page.getByText(/Saved\. You've been told\./)).toBeVisible();
  await expect(page.getByText("Choose a person.")).toHaveCount(0);
  await expect(page.getByText(/Omkar Plain is out of office \(not an approver: no delegate\)/)).toBeVisible();
  const conn = await db();
  try {
    const [rows] = await conn.query<import("mysql2/promise").RowDataPacket[]>(
      "SELECT d.delegate_id FROM delegations d JOIN users u ON u.id = d.user_id WHERE u.login_id = ? AND d.ended_at IS NULL",
      [LOGIN],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delegate_id).toBeNull();
  } finally {
    await conn.end();
  }
  // Ending it early works without a delegate.
  await page.getByRole("button", { name: "End now" }).click();
  await page.getByRole("button", { name: "Yes, end it" }).click();
  await expect(page.getByText("Ended early")).toBeVisible();
});

test("an approver still sees the picker, can't save without a delegate, and can with one", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto("/users/delegation");
  await settle(page);
  await expect(page.locator("#d-delegate")).toBeVisible();
  await expect(page.getByTestId("delegation-no-delegate")).toHaveCount(0);
  await chooseDays(page, indiaDay(70), indiaDay(71));
  await page.locator("#d-reason").fill("v1111 e2e");
  await page.getByRole("button", { name: "Set out of office" }).click();
  await expect(page.locator("#delegateId-error")).toBeVisible();
  await pickPerson(page, page.locator("#d-delegate"), "Harini");
  await page.getByRole("button", { name: "Set out of office" }).click();
  await expect(page.getByText(/Saved\. Both of you have been told\./)).toBeVisible();
});

test("IT setting one for someone else follows that person, not IT", async ({ page, context }) => {
  const conn = await db();
  let plain = 0;
  let manager = 0;
  try {
    const [rows] = await conn.query<import("mysql2/promise").RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN (?, 'E2E_MGR')", [LOGIN]);
    plain = Number(rows.find((row) => row.login_id === LOGIN)!.id);
    manager = Number(rows.find((row) => row.login_id === "E2E_MGR")!.id);
  } finally {
    await conn.end();
  }
  await as(context, "E2E_ADMIN");
  await page.goto(`/admin/users/${plain}`);
  await settle(page);
  await expect(page.getByTestId("delegation-no-delegate")).toContainText("This person isn't an approver");
  await expect(page.locator("#d-delegate")).toHaveCount(0);
  await page.goto(`/admin/users/${manager}`);
  await settle(page);
  await expect(page.locator("#d-delegate")).toBeVisible();
  await expect(page.getByTestId("delegation-no-delegate")).toHaveCount(0);
});
