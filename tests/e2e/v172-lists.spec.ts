import { expect, test, type BrowserContext } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { approvalStepCount, db, ensureRequestsBy, raisePurchase, sessionCookie, userIdByLogin } from "./db";
import { pickPerson } from "./people";

// v1.7.2 through the real screens: Collaborating (its own screen, with the
// full filter set), and the same filters on My requests and Waiting for me.
test.describe.configure({ mode: "serial" });

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

let sharedTitle = "";

test.beforeAll(async ({ browser }) => {
  // Sita (staff) follows two of Ravi's requests; earlier specs raised them.
  // CI split: in a shard without those specs, raise two first.
  const context = await browser.newContext();
  await ensureRequestsBy(await context.newPage(), 2);
  await context.close();
  const staff = await userIdByLogin("E2E_STAFF");
  const requester = await userIdByLogin("E2E_REQ");
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, title FROM approval_requests WHERE requester_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 2", [requester]);
    for (const row of rows) {
      await conn.query<ResultSetHeader>(
        "INSERT INTO request_collaborators (request_id, user_id, added_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE removed_at = NULL, removed_by = NULL",
        [row.id, staff, requester],
      );
    }
    sharedTitle = String(rows[0]!.title);
  } finally {
    await conn.end();
  }
});

test("Collaborating is its own screen in the sidebar, with quick tabs and the full filter set", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.goto("/users");
  // v1.91.0 (D-433, owner): Collaborating is a top-level sidebar item (beside Calendar), no longer in My Approvals.
  await page.locator("aside nav").getByRole("link", { name: "Collaborating", exact: true }).click();
  await expect(page).toHaveURL(/\/users\/collaborating$/);
  await expect(page.getByRole("heading", { level: 1, name: "Collaborating" })).toBeVisible();
  // v1.91.0 (D-433): the module tabs replace Raised by me / Shared with me here; Approvals is the open tab.
  await expect(page.getByTestId("collab-tab-approvals")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: sharedTitle }).first()).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Quick filters" }).getByRole("link", { name: /^All \(\d+\)$/ })).toHaveAttribute("aria-current", "page");

  // D-226: the filters sit in the toolbar's Filter panel.
  await page.getByTestId("list-toolbar").getByTestId("filter-menu").locator("summary").click();
  for (const label of ["Approval type", "Raised by", "Their department", "Added me", "Waiting at step", "Waiting with", "Due within", "Files", "Approval validity"]) {
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  }
  // v1.89.0 (D-425): each date filter is one From – To picker (its button names the filter and the dates).
  for (const label of ["Raised", "Added me", "Closed", "Last activity"]) {
    await expect(page.getByRole("button", { name: new RegExp(`^${label} between: `) })).toBeVisible();
  }
  await pickPerson(page, page.getByLabel("Raised by", { exact: true }), "Ravi Requester");
  await page.getByLabel("Withdrawn").check();
  await page.getByTestId("filter-menu").getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/raisedBy=\d+/);
  await expect(page).toHaveURL(/status=CANCELLED/);
  // Each filter shows as a chip that removes it.
  await page.getByRole("link", { name: "Remove filter: Status: Withdrawn" }).click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(page.getByRole("link", { name: /Remove filter: Raised by: Ravi Requester/ })).toBeVisible();
  await expect(page.getByRole("link", { name: sharedTitle }).first()).toBeVisible();

  // Save it, and it comes back as a chip.
  await page.getByTestId("options-menu").getByLabel("Options", { exact: true }).click();
  await page.getByText("Save this view").click();
  await page.getByLabel("View name").fill("Ravi's requests");
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByTestId("saved-views").getByRole("link", { name: "Ravi's requests" })).toBeVisible();

  // The old tab address lands here.
  await page.goto("/users/requests?tab=shared");
  await expect(page).toHaveURL(/\/users\/collaborating/);
});

test("My requests has the same filters", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/requests");
  await page.getByRole("navigation", { name: "Quick filters" }).getByRole("link", { name: /^Waiting for approvers \(/ }).click();
  await expect(page).toHaveURL(/tab=waiting/);
  await page.getByTestId("list-toolbar").getByTestId("filter-menu").locator("summary").click();
  await expect(page.getByLabel("Waiting at step")).toBeVisible();
  await expect(page.getByLabel("Raised by", { exact: true })).toHaveCount(0); // they're all yours
  // Sort, Per page (Options) and Group are links that keep the tab.
  await page.getByTestId("sort-menu").locator("summary").click();
  await page.getByTestId("sort-menu").getByRole("link", { name: "Request number" }).click();
  await expect(page).toHaveURL(/sort=number/);
  await expect(page).toHaveURL(/tab=waiting/);
  await page.getByTestId("options-menu").getByLabel("Options", { exact: true }).click();
  await page.getByTestId("options-menu").getByRole("link", { name: "50 per page" }).click();
  await expect(page).toHaveURL(/size=50/);
  await page.getByTestId("group-menu").locator("summary").click();
  await page.getByTestId("group-menu").getByRole("link", { name: "Status" }).click();
  await expect(page).toHaveURL(/group=status/);
  await expect(page.getByTestId("group-menu").locator("summary")).toContainText("Groups: 1 (Status)");
  // The search box keeps the other choices.
  await page.getByTestId("list-toolbar").getByRole("button", { name: "Search" }).click();
  await page.getByLabel("Search", { exact: true }).fill("zz-no-such-request");
  await page.getByLabel("Search", { exact: true }).press("Enter");
  await expect(page).toHaveURL(/q=zz-no-such-request/);
  await expect(page).toHaveURL(/sort=number/);
  await expect(page.getByRole("status").filter({ hasText: /request|No requests match/ }).first()).toBeVisible();
});

test("Waiting for me has more filters, and every one becomes a removable chip", async ({ page, context }) => {
  // v1.92.1 (TD-016, KF-14): the toolbar shows only when something is waiting; when no
  // earlier spec left a step for E2E_MGR, raise one (E2E Purchase: Manager first).
  if ((await approvalStepCount("E2E_MGR", "PENDING")) === 0) {
    await as(context, "E2E_REQ");
    await raisePurchase(page, `Waiting for me filters ${Date.now().toString(36)}`);
  }
  await as(context, "E2E_MGR");
  await page.goto("/users/queue");
  await page.getByTestId("list-toolbar").getByTestId("filter-menu").locator("summary").click();
  for (const label of ["Raised by", "Their department", "Step", "Due within", "Files"]) {
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  }
  for (const label of ["Raised", "Waiting since"]) {
    await expect(page.getByRole("button", { name: new RegExp(`^${label} between: `) })).toBeVisible();
  }
  await page.getByLabel("Files", { exact: true }).selectOption("no");
  await page.getByTestId("filter-menu").getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/files=no/);
  await page.getByRole("link", { name: "Remove filter: Without files" }).click();
  await expect(page).not.toHaveURL(/files=/);
});
