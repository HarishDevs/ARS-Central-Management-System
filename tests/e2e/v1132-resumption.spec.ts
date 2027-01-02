import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { db, raisePurchase, sessionCookie, userIdByLogin } from "./db";

// v1.132.0 (owner, 2 Jan 2027; D-860..D-866) through the real screens:
// (1) a ticket's Details show the requester's Mobile (tel: link) to those who
// can open it; a stranger gets 404 and never the number. (2) IT's Custom
// approval set-up has the mandatory Approval resumption behaviour. (3) the
// default Restart sends a resubmitted request back to the first approver, and
// the Review cycle shows the round, the resubmission and its label; (4) a
// request switched to Resume by the Super Admin goes back to the approver who
// asked. Server rules: tests/integration/v1132-resumption.int.test.ts.
test.describe.configure({ mode: "serial" });

const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const MOBILE = "919000012345"; // a made-up number
let ticketId = 0;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId, { tourDone: true })]);
}
async function sql<T>(text: string, params: unknown[] = []): Promise<T> {
  const conn = await db();
  try {
    const [rows] = await conn.query(text, params);
    return rows as T;
  } finally {
    await conn.end();
  }
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function shots(page: Page, part: Locator, name: string) {
  if (!SHOTS) return;
  await part.screenshot({ path: `${SHOTS}/${name}-light.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  await part.screenshot({ path: `${SHOTS}/${name}-dark.png` });
  await page.emulateMedia({ colorScheme: "light" });
}
async function phone(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/${name}-phone.png`, fullPage: true });
  if (size) await page.setViewportSize(size);
}
async function decide(page: Page, context: BrowserContext, loginId: string, path: string, button: "Approve" | "Ask for changes", comment?: string) {
  await as(context, loginId);
  await page.goto(path);
  if (comment) await page.getByLabel(/Comment/).first().fill(comment);
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page.getByText(button === "Approve" ? /Approved by/ : /Changes required/).first()).toBeVisible();
}
const pendingFor = async (requestId: number, loginId: string) => {
  const rows = await sql<{ n: number }[]>(
    "SELECT COUNT(*) AS n FROM approval_requests r JOIN JSON_TABLE(r.state_json, '$.tasks[*]' COLUMNS (approver INT PATH '$.approverId', status VARCHAR(20) PATH '$.status', round INT PATH '$.round')) t ON t.round = r.round WHERE r.id = ? AND t.status = 'PENDING' AND t.approver = ?",
    [requestId, await userIdByLogin(loginId)],
  );
  return Number(rows[0]!.n);
};

test.beforeAll(async () => {
  const req = await userIdByLogin("E2E_REQ");
  const mgr = await userIdByLogin("E2E_MGR");
  await sql("UPDATE users SET whatsapp_number = ? WHERE id = ?", [MOBILE, req]);
  const type = await sql<{ insertId: number }>("INSERT INTO module_types (module, code, name, created_by) VALUES ('TICKET', ?, ?, ?)", [`E2E_V1132_${tag}`, `E2E desk ${tag}`, req]);
  const version = await sql<{ insertId: number }>(
    "INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, published_at) VALUES (?, 1, 'PUBLISHED', '[]', ?, CURRENT_TIMESTAMP)",
    [type.insertId, JSON.stringify({ access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true })],
  );
  const [category] = await sql<{ id: number }[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  await sql("INSERT INTO ticket_request_types (type_id, category_id) VALUES (?, ?)", [type.insertId, category!.id]);
  await sql("INSERT INTO ticket_coordinators (type_id, user_id, added_by) VALUES (?, ?, ?)", [type.insertId, mgr, req]);
  const ticket = await sql<{ insertId: number }>(
    "INSERT INTO tickets (ticket_no, category_id, type_version_id, title, description, form_data_json, requester_id, priority, required_on, status, submission_key, submitted_at) VALUES (?, ?, ?, ?, 'The screen flickers.', '{}', ?, 'HIGH', DATE_ADD(CURRENT_DATE, INTERVAL 3 DAY), 'NEW', ?, UTC_TIMESTAMP())",
    [`IT-HW-E2E-${tag}`.slice(0, 40), category!.id, version.insertId, `Screen flickers ${tag}`, req, `e2e-v1132-${tag}`],
  );
  ticketId = ticket.insertId;
  for (const login of ["E2E_REQ", "E2E_MGR", "E2E_STAFF"]) await sql("UPDATE users SET module_access = 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET' WHERE login_id = ?", [login]);
});
test.afterAll(async () => {
  for (const login of ["E2E_REQ", "E2E_MGR", "E2E_STAFF"]) await sql("UPDATE users SET module_access = 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING' WHERE login_id = ?", [login]);
  await sql("UPDATE users SET whatsapp_number = NULL WHERE login_id = 'E2E_REQ' AND whatsapp_number = ?", [MOBILE]);
});

test("ticket Details: the coordinator sees the requester's Mobile as a call link; a stranger gets 404", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto(`/users/tickets/${ticketId}`);
  const mobile = page.getByTestId("ticket-requester-mobile");
  await expect(mobile).toHaveText("+91 90000 12345");
  await expect(mobile).toHaveAttribute("href", `tel:+${MOBILE}`);
  expect(await axe(page)).toEqual([]);
  await shots(page, page.locator("main"), "1-ticket-mobile");
  await phone(page, "1-ticket-mobile");

  await as(context, "E2E_STAFF");
  const response = await page.goto(`/users/tickets/${ticketId}`);
  expect(response?.status()).toBe(404);
  expect(await page.content()).not.toContain(MOBILE);
  expect(await page.content()).not.toContain("90000 12345");

  // No number on file: a dash.
  await sql("UPDATE users SET whatsapp_number = NULL WHERE login_id = 'E2E_REQ'");
  await as(context, "E2E_REQ");
  await page.goto(`/users/tickets/${ticketId}`);
  await expect(page.getByTestId("ticket-requester-mobile")).toHaveText("—");
  await sql("UPDATE users SET whatsapp_number = ? WHERE login_id = 'E2E_REQ'", [MOBILE]);
});

test("IT's Custom approval set-up: the Approval resumption behaviour, Restart selected by default", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/setup/custom-approval");
  const section = page.getByTestId("custom-resumption");
  await expect(section).toContainText("Approval resumption behaviour");
  await expect(section.getByRole("radio", { name: /Restart from first approver/ })).toBeChecked();
  await expect(section.getByRole("radio", { name: /Resume from requesting approver/ })).not.toBeChecked();
  await expect(section).toContainText("the entire approval workflow will restart from the first approver");
  await expect(section).toContainText("Previously completed approval levels will remain approved.");
  expect(await axe(page)).toEqual([]);
  await shots(page, section, "2-admin-resumption-field");
  await section.scrollIntoViewIfNeeded();
  await phone(page, "2-admin-resumption-field");
});

test("Restart (the default): changes asked at level 2 → the manager reviews again; the Review cycle shows round 2", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const path = await raisePurchase(page, `Restart journey ${tag}`, "85000");
  const id = Number(path.split("/").pop());
  await decide(page, context, "E2E_MGR", path, "Approve");
  await decide(page, context, "E2E_HOD", path, "Ask for changes", "Attach two quotes");

  await as(context, "E2E_REQ");
  await page.goto(path);
  await expect(page.getByTestId("resubmit-outcome")).toContainText("restarts from the first approver");
  await page.getByLabel(/Amount/).fill("82000");
  await page.getByRole("button", { name: "Resubmit", exact: true }).click();
  await expect(page.getByText("Resubmitted (round 2): restarted from the first approver", { exact: true })).toBeVisible();
  const cycle = page.getByTestId("review-cycle");
  await expect(cycle.getByTestId("review-policy")).toContainText("Restart from first approver");
  await expect(cycle.getByTestId("review-round")).toContainText("2");
  await expect(cycle.getByTestId("review-resubmissions")).toHaveText("1");
  await expect(cycle.getByTestId("review-approvers")).toContainText("Manoj Manager");
  await expect(cycle.getByTestId("review-change-requests")).toContainText("Attach two quotes");
  await expect(cycle.getByTestId("review-resubmission-label").first()).toHaveText("Restarted from the first approver");
  expect(await pendingFor(id, "E2E_MGR")).toBe(1);
  expect(await pendingFor(id, "E2E_HOD")).toBe(0);
  expect(await axe(page)).toEqual([]);
  await shots(page, cycle, "3-review-cycle-restart");
  await cycle.scrollIntoViewIfNeeded();
  await phone(page, "3-review-cycle-restart");

  await decide(page, context, "E2E_MGR", path, "Approve");
  await decide(page, context, "E2E_HOD", path, "Approve");
  await expect(page.getByText("Fully approved", { exact: true }).first()).toBeVisible();
});

test("Resume (set on one request by the Super Admin): back to the HOD who asked; the manager isn't asked again", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const path = await raisePurchase(page, `Resume journey ${tag}`, "85000");
  const id = Number(path.split("/").pop());

  await as(context, "E2E_SUPER");
  await page.goto(`/superadmin/control/request/${id}`);
  await page.getByTestId("set-resumption-open").click();
  const form = page.getByTestId("set-resumption");
  await form.getByRole("radio", { name: /Resume from requesting approver/ }).check();
  await form.getByLabel("Reason").fill("The manager has already checked the budget");
  await form.locator('button[type="submit"]').click();
  await page.getByRole("alertdialog").getByRole("button", { name: /^Yes, / }).click();
  await expect(page.getByText("Approval resumption behaviour changed for this request. The timeline shows it.")).toBeVisible();

  await decide(page, context, "E2E_MGR", path, "Approve");
  await decide(page, context, "E2E_HOD", path, "Ask for changes", "Wrong cost centre");
  await as(context, "E2E_REQ");
  await page.goto(path);
  await expect(page.getByTestId("resubmit-outcome")).toContainText("Harini HOD");
  await page.getByRole("button", { name: "Resubmit", exact: true }).click();
  await expect(page.getByText(/^Resubmitted \(round 2\): resumed from /).first()).toBeVisible();
  await expect(page.getByTestId("review-resubmission-label").first()).toHaveText("Resumed from Harini HOD");
  expect(await pendingFor(id, "E2E_HOD")).toBe(1);
  expect(await pendingFor(id, "E2E_MGR")).toBe(0);
  await shots(page, page.getByTestId("review-cycle"), "4-review-cycle-resume");
  await decide(page, context, "E2E_HOD", path, "Approve");
  await expect(page.getByText("Fully approved", { exact: true }).first()).toBeVisible();
});
