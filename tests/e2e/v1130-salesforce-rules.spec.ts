import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { E2E_ENV } from "../../playwright.config";
import { db, sessionCookie } from "./db";
import { MOCK_SALESFORCE_URL } from "./mock-salesforce";
import { createProject } from "./work-helpers";

// v1.130.0 (D-820..D-828): Salesforce rules through the real screens, against
// the local Salesforce stand-in (tests/e2e/mock-salesforce.ts: made-up demo
// orders only, read-only). Self-sufficient (CI runs 6 shards on fresh
// databases): it connects the stand-in itself and disconnects after. A
// project owner builds "A Salesforce record matches conditions" (object,
// a typed condition, the task mapping, the panel fields), counts the
// matches, publishes, checks now; one task per matching record, the
// linked task's Salesforce panel ("Open in Salesforce", "Assignee not
// matched"), the run history; checking again makes nothing new. Old Dealer
// 360 addresses show the retired page (API: 410). Axe on each screen;
// screenshots (light, dark, phone) when E2E_SHOTS_DIR is set.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const projectName = `E2E Salesforce rules ${stamp}`;
const ruleName = `Demo orders ${stamp}`;
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
let ruleUrl = "";
let ruleId = 0;

function encrypt(plain: string): string {
  const key = Buffer.from(E2E_ENV.ENCRYPTION_KEY, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
async function sql<T extends RowDataPacket[]>(query: string, params: unknown[] = []): Promise<T> {
  const conn = await db();
  try {
    const [rows] = await conn.query<T>(query, params);
    return rows;
  } finally {
    await conn.end();
  }
}
async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page, include?: string) {
  await page.waitForLoadState("networkidle");
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  if (include) builder = builder.include(include);
  const result = await builder.analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function shots(page: Page, part: Locator, name: string) {
  if (!SHOTS) return;
  // A tall window, so a long card is captured whole (the sticky header never lies over it).
  const size = page.viewportSize();
  if (size) await page.setViewportSize({ width: size.width, height: 2400 });
  await part.screenshot({ path: `${SHOTS}/${name}-light.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  await part.screenshot({ path: `${SHOTS}/${name}-dark.png` });
  await page.emulateMedia({ colorScheme: "light" });
  if (size) await page.setViewportSize(size);
}
async function phone(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/${name}-phone.png`, fullPage: true });
  if (size) await page.setViewportSize(size);
}

test.beforeAll(async ({ request }) => {
  await request.post(`${MOCK_SALESFORCE_URL}/soqls/reset`);
  await sql("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await sql("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'integration@example.test' WHERE id = 1", [MOCK_SALESFORCE_URL, encrypt("e2e-fake-access-token")]);
  await sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('ai.salesforce.rules', 'AI_DATA', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
});
test.afterAll(async () => {
  await sql("UPDATE project_automations SET enabled = FALSE WHERE trigger_type = 'SALESFORCE_RECORD'");
  await sql("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
});

test("a project owner builds a Salesforce rule: object, a typed condition, the task mapping (with axe)", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const projectUrl = await createProject(page, projectName);
  await page.goto(`${projectUrl}/settings`);
  await page.getByTestId("add-automation").click();
  await expect(page).toHaveURL(/\/automations\/\d+$/);
  ruleUrl = page.url();
  ruleId = Number(/\/automations\/(\d+)$/.exec(ruleUrl)![1]);
  await page.getByLabel("Automation name").fill(ruleName);

  await page.getByTestId("trigger-type").locator("button[aria-haspopup]").click();
  await page.getByRole("menuitemradio", { name: "A Salesforce record matches conditions" }).click();
  const editor = page.getByTestId("salesforce-trigger");
  await expect(editor).toContainText("Read-only");
  // Objects the integration user can read (no Share / History tables).
  const object = editor.getByLabel("Object", { exact: true });
  await expect(object.locator("option", { hasText: "Demo Order (Demo_Order__c)" })).toHaveCount(1);
  await expect(object.locator("option", { hasText: "Demo_Order__Share" })).toHaveCount(0);
  await object.selectOption({ label: "Demo Order (Demo_Order__c)" });
  await expect(editor.getByTestId("sf-conditions")).toBeVisible();

  // A condition typed by the field: Stage is a picklist, so its values are a list.
  await editor.getByTestId("sf-add-condition").click();
  const condition = editor.getByTestId("sf-condition");
  await condition.getByLabel("Condition 1", { exact: true }).selectOption({ label: "Stage (Stage__c)" });
  await condition.getByLabel("Compare", { exact: true }).selectOption({ label: "equals" });
  await condition.getByLabel("Value", { exact: true }).selectOption({ label: "Approved" });
  // Secrets are never offered.
  await expect(condition.getByLabel("Condition 1", { exact: true }).locator("option", { hasText: "Password" })).toHaveCount(0);
  await expect(condition.getByLabel("Condition 1", { exact: true }).locator("option", { hasText: "PAN" })).toHaveCount(0);
  await editor.getByTestId("sf-only-new").uncheck();

  // The task: title from the record, the Owner as assignee, panel fields.
  await editor.getByLabel(/^Title/).fill("Deliver {{Name}}");
  await editor.getByLabel(/^Description/).fill("Amount {{Amount__c}}, delivery {{Delivery_Date__c}}");
  await editor.getByLabel(/^Assignee from/).selectOption({ label: "Owner ID (OwnerId)" });
  await editor.getByLabel("Add a field to the panel", { exact: true }).selectOption({ label: "Order Number (Name)" });
  await editor.getByLabel("Add a field to the panel", { exact: true }).selectOption({ label: "Amount (Amount__c)" });
  await editor.getByLabel("Add a field to the panel", { exact: true }).selectOption({ label: "Stage (Stage__c)" });
  await expect(editor.getByTestId("sf-panel-fields")).toContainText("Order Number");

  await editor.getByTestId("sf-count").click();
  await expect(editor.getByTestId("sf-count-result")).toHaveText("2 records match now.");
  expect(await axe(page, "[data-testid=salesforce-trigger]")).toEqual([]);
  await shots(page, page.getByTestId("trigger-card"), "v1130-rule-builder-salesforce");
  await shots(page, editor.getByTestId("sf-mapping"), "v1130-field-mapping");
  await phone(page, "v1130-rule-builder");

  await expect(page.getByTestId("rule-publish")).toBeEnabled();
  await page.getByTestId("rule-publish").click();
  await expect(page.getByText(/Published \(version 1\)\. Salesforce is checked/).first()).toBeVisible();
});

test("check now: one task per matching record; again makes nothing new; run history (with axe)", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto(ruleUrl);
  const status = page.getByTestId("sf-status");
  await expect(status).toBeVisible();
  await status.getByTestId("sf-check-now").click();
  await expect(page.getByText("Checked: 2 records read, 2 new tasks.")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("sf-linked")).toHaveText("2");
  // Checking again within a minute is refused; once allowed, nothing new.
  await page.getByTestId("sf-check-now").click();
  await expect(page.getByText("It was checked less than a minute ago. Try again shortly.")).toBeVisible();
  await sql("UPDATE salesforce_rule_state SET checked_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE), cursor_stamp = NULL, cursor_id = NULL WHERE automation_id = ?", [ruleId]);
  await page.getByTestId("sf-check-now").click();
  await expect(page.getByText("Checked: 2 records read, 0 new tasks.")).toBeVisible();
  const links = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM salesforce_rule_links WHERE automation_id = ?", [ruleId]);
  expect(Number(links[0]!.n)).toBe(2);

  await page.reload();
  const runs = page.getByTestId("run-log");
  await expect(runs).toContainText("Created");
  expect(await axe(page)).toEqual([]);
  await shots(page, status, "v1130-salesforce-status");
  await shots(page, runs, "v1130-run-history");
  // Nothing secret was ever asked of Salesforce.
  const soqls = (await (await page.request.get(`${MOCK_SALESFORCE_URL}/soqls`)).json()) as string[];
  expect(soqls.join(" ")).not.toMatch(/Password__c|PAN_Number__c/);
});

test("the linked task shows its Salesforce record; the fallback is flagged (with axe)", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const rows = await sql<RowDataPacket[]>("SELECT l.task_id, l.assignee_matched, t.title FROM salesforce_rule_links l JOIN tasks t ON t.id = l.task_id WHERE l.automation_id = ? ORDER BY l.record_id", [ruleId]);
  expect(rows.map((row) => String(row.title))).toEqual(["Deliver DEMO-ORD-001", "Deliver DEMO-ORD-002"]);
  expect(rows.map((row) => Boolean(row.assignee_matched))).toEqual([true, false]);

  await page.goto(`/users/tasks/${rows[0]!.task_id}`);
  const panel = page.getByTestId("salesforce-record-panel");
  await expect(panel).toContainText("Salesforce Demo Order");
  await expect(panel).toContainText("DEMO-ORD-001");
  await expect(panel).toContainText("Approved");
  await expect(panel).not.toContainText("fake-password");
  await expect(panel.getByTestId("open-in-salesforce")).toHaveAttribute("href", /\/lightning\/r\/Demo_Order__c\/a0XDEMO00000001AAA\/view$/);
  await expect(panel.getByTestId("open-in-salesforce")).toHaveAttribute("target", "_blank");
  await expect(panel.getByTestId("assignee-not-matched")).toHaveCount(0);
  expect(await axe(page, "[data-testid=salesforce-record-panel]")).toEqual([]);
  await shots(page, panel, "v1130-task-salesforce-panel");
  await phone(page, "v1130-task-salesforce-panel");

  await page.goto(`/users/tasks/${rows[1]!.task_id}`);
  await expect(page.getByTestId("assignee-not-matched")).toBeVisible();
  await shots(page, page.getByTestId("salesforce-record-panel"), "v1130-task-assignee-not-matched");
});

test("Dealer 360 is retired: old addresses show a friendly page; its API answers 410 (with axe)", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  for (const path of ["/users/dealer-360", "/users/dealer-360/001E2E000000001AAA"]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Dealer 360 has been retired" })).toBeVisible();
  }
  const retired = page.getByTestId("dealer360-retired");
  await expect(retired.getByRole("link", { name: /Home/ })).toBeVisible();
  // No Dealer 360 in the menu any more.
  await expect(page.getByRole("link", { name: "Dealer 360" })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await shots(page, retired, "v1130-dealer360-retired");
  await phone(page, "v1130-dealer360-retired");
  const api = await page.request.get("/api/dealer-360/accounts");
  expect(api.status()).toBe(410);
});

test("general pages: privacy, terms and Help describe Salesforce rules and the retirement", async ({ page, context }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Salesforce records in project rules" })).toBeVisible();
  await expect(page.getByText(/Dealer 360 was retired/).first()).toBeVisible();
  await page.goto("/terms");
  // v1.131.0 (Template Hub) moved the privacy and terms dates to 2 January 2027.
  await expect(page.getByText("Effective 2 January 2027")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Salesforce records in project rules" })).toBeVisible();
  await as(context, "E2E_REQ");
  await page.goto("/users/help");
  await expect(page.getByText("Tasks from Salesforce records (Salesforce rules)").first()).toBeVisible();
});
