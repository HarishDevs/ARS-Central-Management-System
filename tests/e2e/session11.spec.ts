import { expect, test, type BrowserContext } from "@playwright/test";
import { raisePurchase, sessionCookie } from "./db";

// Session 11: approver designations (D-085), Super Admin deletes a request
// (D-086), and the admin dashboards (D-087), through the real screens.
test.describe.configure({ mode: "serial" });

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

test("only approver designations can be picked: the manager picker offers the manager, not the requester", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/organisation");
  await expect(page.locator('[data-tip*="Tick Approver for Manager and above"]')).toHaveCount(1);
  // The new designation starts unticked.
  const addRow = page.getByRole("button", { name: "Add" }).last().locator("xpath=ancestor::form");
  await addRow.getByLabel("Code").fill("E2E_TRAINEE");
  await addRow.getByLabel("Designation name").fill("Trainee");
  await expect(addRow.getByLabel("Approver")).not.toBeChecked();

  // The reporting-manager picker on a new user lists approvers only.
  await page.goto("/admin/users/new");
  // v1.52.1: a searchable list of "Name - code" with the department below.
  await page.getByLabel("Reports to").click();
  const search = page.getByRole("combobox", { name: "Search people" });
  const people = page.getByRole("listbox", { name: "People" });
  await search.fill("E2E_MGR");
  await expect(people.getByRole("option", { name: /Manoj Manager - E2E_MGR/ })).toHaveCount(1);
  await search.fill("E2E_REQ");
  await expect(people.getByRole("option", { name: /Ravi Requester - E2E_REQ/ })).toHaveCount(0);
});

let requestPath = "";
let requestNo = "";

test("the Super Admin deletes a request with a reason; it leaves the approver's queue", async ({ page, context }) => {
  // v1.54.0 (D-309): raised from the requester's approval template.
  await as(context, "E2E_REQ");
  requestPath = await raisePurchase(page, "Raised by mistake");
  requestNo = (await page.getByRole("status").filter({ hasText: /Submitted as/ }).textContent())?.match(/CUS-\d{4}-\d{6}/)?.[0] ?? "";
  expect(requestNo).not.toBe("");

  // Nobody but the Super Admin sees a Delete button.
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);

  await as(context, "E2E_SUPER");
  await page.goto(requestPath);
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByLabel(/Why\?/).fill("Raised by mistake in testing");
  await page.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page).toHaveURL(/\/superadmin\/data\/danger-zone\/requests\?tab=deleted/);
  await expect(page.getByText(requestNo)).toBeVisible();
  await expect(page.getByText("Raised by mistake in testing")).toBeVisible();

  expect((await page.goto(requestPath))?.status()).toBe(404);
  await as(context, "E2E_MGR");
  await page.goto("/users/queue");
  await expect(page.getByRole("link", { name: "Raised by mistake" })).toHaveCount(0);
});

test("the four dashboards open with filters and download as CSV", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/dashboards");
  await expect(page).toHaveURL(/\/admin\/insights\/dashboards\/utilisation/);
  await expect(page.getByRole("heading", { name: "Approval utilisation" })).toBeVisible();
  await expect(page.getByRole("cell").first()).toBeVisible(); // v1.54.0: one row per request title (custom approvals)

  // v1.107.0 (D-611, D-613, intended change): the four dashboards are tabs of the
  // Insights tab strip on the shared Analytics shell; the period is the shared
  // Period field (default this financial year, unchanged) and the download is the
  // Export menu (CSV or Excel). The old CSV address still answers (checked below).
  for (const [tab, heading] of [
    ["Department-wise", "Requests raised by department"],
    ["Approver-wise", "Approvers"],
    ["Raiser-wise", "Raisers by department"],
  ] as const) {
    await page.getByTestId("hub-tabs").getByRole("link", { name: tab, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
  await expect(page.getByTestId("adf-period")).toHaveValue("this_fy");
  await page.getByTestId("adf-period").selectOption("last_fy");
  await page.getByTestId("adf-apply").click();
  await expect(page).toHaveURL(/period=last_fy/);

  await page.getByTestId("admin-export-menu").locator("summary").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-table-csv").click()]);
  expect(download.suggestedFilename()).toMatch(/admin-raisers-table/);
  const old = await page.request.get("/api/admin/dashboards/raisers?from=2026-04-01&to=2026-04-30");
  expect(old.status()).toBe(200);
  expect(old.headers()["content-disposition"]).toMatch(/ars-raisers-2026-04-01-to-2026-04-30\.csv/);
});
