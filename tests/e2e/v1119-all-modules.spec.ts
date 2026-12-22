import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie } from "./db";
import { E2E_ENV } from "../../playwright.config";

// v1.119.0 (D-694 to D-698; owner 22 Dec 2026: "I want the Pico Bot to work
// for all the Modules as combined in a single go"): the All modules chat is
// the default in the floating Pico Bot and on the AI Assistant page; a
// cross-module question gets one answer with its record linked into the app
// and a "Sources" line; light and dark pass axe; a phone shows it all.
// The local mock provider (tests/e2e/mock-provider.ts) stands in for Claude.
// Made-up sample data only. Screenshots go to V1119_SHOTS when set.
test.describe.configure({ mode: "serial" });
const SHOTS = process.env.V1119_SHOTS ?? "";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const tag = Date.now().toString(36).toUpperCase();
const LOGIN = `PB_ALL_${tag}`;
const TASK_NO = `TSK-2026-${String(Date.now()).slice(-7)}`;
let taskId = 0;

function encrypt(plain: string): string {
  const key = Buffer.from(E2E_ENV.ENCRYPTION_KEY, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
async function sql<T = unknown>(text: string, params: unknown[] = []): Promise<T> {
  const conn = await db();
  try {
    return (await conn.query(text, params))[0] as T;
  } finally {
    await conn.end();
  }
}
async function setting(key: string, value: string | null, encrypted = false) {
  if (value === null) return sql("DELETE FROM system_settings WHERE setting_key = ?", [key]);
  return sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES (?, 'AI', 'STRING', ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), encrypted = VALUES(encrypted)", [key, encrypted, encrypted ? encrypt(value) : value]);
}
async function as(context: BrowserContext, theme: "light" | "dark" = "light") {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(LOGIN), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
}
async function shot(page: Page, name: string, locator?: import("@playwright/test").Locator) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  if (locator) await locator.screenshot({ path: path.join(SHOTS, name) });
  else await page.screenshot({ path: path.join(SHOTS, name) });
}
async function axe(page: Page, scope: string) {
  const result = await new AxeBuilder({ page }).include(scope).withTags(AXE_TAGS).analyze();
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)).toEqual([]);
}

test.beforeAll(async () => {
  await setting("ai.active_provider", "CLAUDE");
  await setting("ai.claude.api_key", "sk-ant-e2e-mock-key-0000", true);
  await setting("ai.claude.model", "mock-claude");
  await setting("ai.claude.business_data", "ALLOWED");
  await setting("ai.requests_per_minute", "60");
  // ai.all_modules_chat is deliberately left unset: the default (ON) must offer it.
  await setting("ai.all_modules_chat", null);
  const user = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, active, last_login_at, module_access, chat_modes) VALUES (?, ?, ?, 'GOOGLE', TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK,AI', 'APPROVAL,TASK')",
    [LOGIN, `Person ${LOGIN}`, `${LOGIN.toLowerCase()}@example.test`],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'USER'", [user.insertId]);
  const [version] = await sql<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types m ON m.id = v.type_id WHERE m.module = 'TASK' AND v.status = 'PUBLISHED' ORDER BY v.id LIMIT 1");
  const task = await sql<ResultSetHeader>(
    "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, assigned_at, due_at, form_data_json) VALUES (?, ?, ?, 'NORMAL', 'OPEN', ?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 DAY), JSON_OBJECT())",
    [TASK_NO, Number(version!.id), `Sample stock check ${tag}`, user.insertId, user.insertId, user.insertId],
  );
  taskId = task.insertId;
});

test.afterAll(async () => {
  for (const key of ["ai.active_provider", "ai.claude.api_key", "ai.claude.model", "ai.claude.business_data", "ai.requests_per_minute"]) await setting(key, null);
});

test("Pico Bot opens on the All modules chat with cross-module starters; one question gets one linked answer with its Sources", async ({ page, context }) => {
  await as(context);
  await page.goto("/users");
  await page.getByTestId("picbot-launcher").click();
  const panel = page.getByRole("dialog", { name: "Pico Bot" });
  await expect(page.getByTestId("picbot-scope")).toHaveText("Using: All modules");
  const starters = page.getByTestId("picbot-starters");
  await expect(starters.getByRole("button")).toHaveCount(3);
  // The panel grows out of the bot (a scale animation): measure once it has.
  await page.waitForFunction(() => document.querySelector('[data-testid="picbot-panel"]')?.getAnimations().every((animation) => animation.playState === "finished"));
  for (const box of await starters.getByRole("button").all()) expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await starters.getByRole("button", { name: /across everything/ }).click();
  await expect(panel.getByLabel("Message Pico Bot")).toHaveValue("What's pending with me today across everything?");
  await panel.getByLabel("Message Pico Bot").press("Enter");
  const answer = page.getByTestId("picbot-answer");
  await expect(answer).toContainText(`All modules answer for Person ${LOGIN}.`);
  await expect(answer.getByText("Tasks", { exact: true })).toBeVisible(); // a section per module
  const link = answer.getByRole("link", { name: TASK_NO });
  await expect(link).toHaveAttribute("href", `/users/tasks/${taskId}`);
  await expect(page.getByTestId("picbot-sources")).toHaveText(/^Sources: .*Tasks/);
  await axe(page, '[data-testid="picbot-panel"]');
  await shot(page, "picbot-all-modules-light.png");
  await link.click();
  // A task link opens the task (its pane on the page, /users?task=<id>).
  await expect(page).toHaveURL(new RegExp(`(/users/tasks/|[?&]task=)${taskId}$`));
});

test("dark theme and a phone: the answer, links and Sources stay readable; axe passes", async ({ page, context }) => {
  await as(context, "dark");
  await page.goto("/users");
  await page.getByTestId("picbot-launcher").click();
  const panel = page.getByRole("dialog", { name: "Pico Bot" });
  await expect(page.getByTestId("picbot-scope")).toHaveText("Using: All modules");
  await panel.getByLabel("Message Pico Bot").fill("Anything open across everything?");
  await panel.getByLabel("Message Pico Bot").press("Enter");
  await expect(page.getByTestId("picbot-answer").getByRole("link", { name: TASK_NO })).toBeVisible();
  await expect(page.getByTestId("picbot-sources")).toBeVisible();
  await axe(page, '[data-testid="picbot-panel"]');
  await shot(page, "picbot-all-modules-dark.png");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await page.getByTestId("picbot-launcher").click();
  // Open the chat just asked from Your chats.
  await page.getByRole("button", { name: "Your chats" }).click();
  await page.getByTestId("picbot-history").getByText("Anything open across everything?").first().click();
  await page.waitForFunction(() => document.querySelector('[data-testid="picbot-panel"]')?.getAnimations().every((animation) => animation.playState === "finished"));
  const box = (await page.getByTestId("picbot-panel").boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("picbot-sources")).toBeVisible();
  await shot(page, "picbot-all-modules-phone-dark.png");
});

test("the AI Assistant page also starts on All modules, links records and shows Sources (light and dark, axe)", async ({ page, context }) => {
  for (const theme of ["light", "dark"] as const) {
    await as(context, theme);
    await page.goto("/users/ai/assistant");
    await expect(page.getByRole("button", { name: "Give me my team's overdue items in approvals, tasks and tickets" })).toBeVisible();
    await page.getByLabel("Your question").fill(`Anything open across my modules? (${theme})`);
    await page.getByLabel("Your question").press("Enter");
    const answer = page.getByTestId("ai-answer");
    await expect(answer).toContainText("All modules answer");
    await expect(answer.getByRole("link", { name: TASK_NO })).toHaveAttribute("href", `/users/tasks/${taskId}`);
    await expect(page.getByTestId("ai-sources").last()).toContainText("Tasks");
    await axe(page, "main");
    await shot(page, `assistant-all-modules-${theme}.png`);
    await page.getByTestId("ai-strip").getByRole("link", { name: "New chat" }).click();
    await expect(page).toHaveURL(/\/users\/ai\/assistant$/);
  }
});
