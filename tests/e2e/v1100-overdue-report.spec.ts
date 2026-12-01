import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, sessionCookie, userIdByLogin } from "./db";

// v1.100.0 (D-519..D-529): the daily overdue report's switches and "Send me a
// preview" on Super Admin → Security → General, the person's own report page
// and PDF, the manager's copy, and the refusals (the server checks too:
// tests/integration/v1100-overdue-report.int.test.ts calls the routes and the
// action directly).
async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
const tag = Date.now().toString(36).toUpperCase();
let taskId = 0;

test.beforeAll(async () => {
  // An overdue task for Ravi Requester (E2E_REQ), whose manager is E2E_MGR.
  const connection = await db();
  try {
    const requester = await userIdByLogin("E2E_REQ");
    const [[general]] = await connection.query<RowDataPacket[]>("SELECT v.id FROM module_types mt JOIN module_type_versions v ON v.type_id = mt.id AND v.status = 'PUBLISHED' WHERE mt.module = 'TASK' AND mt.code = 'GENERAL' LIMIT 1");
    const [result] = await connection.query<import("mysql2/promise").ResultSetHeader>(
      "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json) VALUES (?, ?, ?, 'HIGH', 'OPEN', ?, ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 DAY), '{}')",
      [`OVD-${tag}`, general!.id, `Overdue audit ${tag}`, requester, requester, requester],
    );
    taskId = result.insertId;
    // A person with nothing overdue (the empty state), whatever other specs left behind.
    const [fresh] = await connection.query<import("mysql2/promise").ResultSetHeader>(
      "INSERT INTO users (login_id, name, email, sign_in_method, active, last_login_at, module_access) VALUES (?, 'Nadia Nothing', ?, 'GOOGLE', TRUE, CURRENT_TIMESTAMP, 'APPROVAL,TASK')",
      [`E2E_OVD_${tag}`, `e2e_ovd_${tag.toLowerCase()}@example.test`],
    );
    await connection.query("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'USER'", [fresh.insertId]);
  } finally {
    await connection.end();
  }
});

test("Super Admin: the four switches and Send me a preview on Security → General", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.goto("/superadmin/security/general");
  await expect(page.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  const settings = page.getByTestId("settings-general");
  await expect(settings.getByRole("switch", { name: "Daily overdue report" })).not.toBeChecked(); // off by default
  await expect(settings.getByLabel(/Overdue report send hour/)).toHaveValue("9");
  await expect(settings.getByRole("switch", { name: "Attach the PDF to the overdue report" })).toBeChecked();
  await expect(settings.getByRole("switch", { name: "Copy the reporting manager on the overdue report" })).toBeChecked();
  const panel = page.getByTestId("overdue-preview");
  await expect(panel.getByRole("heading", { name: /send me a preview/i })).toBeVisible();
  expect(await axe(page)).toEqual([]);

  const requester = await userIdByLogin("E2E_REQ");
  await panel.getByLabel("Person").selectOption(String(requester));
  await expect(panel.getByTestId("overdue-preview-html")).toHaveAttribute("href", `/api/superadmin/overdue-report/preview?userId=${requester}&format=html`);
  const html = await page.request.get(`/api/superadmin/overdue-report/preview?userId=${requester}&format=html`);
  expect(html.status()).toBe(200);
  const body = await html.text();
  expect(body).toContain(`data-key="TASK:${taskId}"`);
  expect(body).toContain("Copied to your reporting manager, Manoj Manager.");
  const pdf = await page.request.get(`/api/superadmin/overdue-report/preview?userId=${requester}&format=pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  // Email it to me: email isn't set up in the e2e server, so it says so (it never goes to the person).
  await panel.getByRole("button", { name: "Email it to me" }).click();
  await expect(panel.getByText(/Preview of Ravi Requester's report|Couldn't send the preview/)).toBeVisible();

  // Switch it on and save: recorded in the history.
  // The switch is a visually hidden checkbox inside its label: click the label's text.
  await settings.getByText("Daily overdue report", { exact: true }).click();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved \d+ change/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("settings-general").getByRole("switch", { name: "Daily overdue report" })).toBeChecked();
  await page.getByTestId("settings-general").getByText("Daily overdue report", { exact: true }).click();
  await page.getByTestId("settings-general").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Saved \d+ change/)).toBeVisible();
});

test("IT and ordinary users can't use the preview", async ({ page, context }) => {
  const requester = await userIdByLogin("E2E_REQ");
  for (const login of ["E2E_ADMIN", "E2E_REQ"]) {
    await as(context, login);
    expect((await page.request.get(`/api/superadmin/overdue-report/preview?userId=${requester}&format=html`)).status(), login).toBe(404);
    expect((await page.goto("/superadmin/security/general"))?.status(), login).toBe(404);
  }
});

test("the person sees their own report and PDF; their manager may open it; nobody else", async ({ page, context }) => {
  const requester = await userIdByLogin("E2E_REQ");
  await as(context, "E2E_REQ");
  await page.goto("/users/overdue");
  await expect(page.getByRole("heading", { name: "My overdue items", level: 1 })).toBeVisible();
  const report = page.getByTestId("overdue-report");
  await expect(report.getByText(`Overdue audit ${tag}`)).toBeVisible();
  await expect(report.locator(`[data-key="TASK:${taskId}"]`)).toBeVisible();
  await expect(report.getByText("Copied to your reporting manager, Manoj Manager.")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  // No console errors on the report page (the v1.100.0 CI site audit caught a sandboxed frame's).
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.reload();
  await expect(report.locator(`[data-key="TASK:${taskId}"]`)).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(errors).toEqual([]);
  const own = await page.request.get("/api/overdue-report/pdf");
  expect(own.headers()["content-type"]).toBe("application/pdf");

  // Nothing overdue: the empty state.
  await as(context, `E2E_OVD_${tag}`);
  await page.goto("/users/overdue");
  await expect(page.getByText("Nothing is overdue")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  expect((await page.request.get(`/api/overdue-report/pdf?for=${requester}`)).status()).toBe(404);

  await as(context, "E2E_MGR");
  await page.goto(`/users/overdue?for=${requester}`);
  await expect(page.getByRole("heading", { name: "Overdue report: Ravi Requester", level: 1 })).toBeVisible();
  expect((await page.request.get(`/api/overdue-report/pdf?for=${requester}`)).status()).toBe(200);

  await as(context, "E2E_ADMIN");
  expect((await page.goto(`/users/overdue?for=${requester}`))?.status()).toBe(404);
  expect((await page.request.get(`/api/overdue-report/pdf?for=${requester}`)).status()).toBe(404);
});
