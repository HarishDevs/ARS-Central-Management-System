import { expect, test } from "@playwright/test";
import { ensureApprovedRequest, sessionCookie } from "./db";

// D-191: Admin → Records, for the IT team only.
test("IT sees every approval request, task and information item, filters them and downloads a CSV", async ({ page, context }) => {
  // CI split: the Approved filter needs one approved request; make it when no earlier spec in this shard did.
  await ensureApprovedRequest(page);
  await context.clearCookies();
  await context.addCookies([await sessionCookie("E2E_ADMIN")]);
  await page.goto("/admin/records");
  await expect(page).toHaveURL(/\/admin\/records\/requests$/);
  await expect(page.getByRole("heading", { level: 1, name: "Approval requests" })).toBeVisible();
  await expect(page.getByTestId("records-table").getByRole("columnheader", { name: /Waiting on/ })).toBeVisible();
  // v1.85.0 (D-412): filters are power-search chips (field, operator, value).
  await page.getByTestId("power-add").click();
  await page.getByTestId("power-panel").getByLabel("Field").selectOption("status");
  await page.getByTestId("power-panel").getByLabel("Value").selectOption("APPROVED");
  await page.getByTestId("power-apply").click();
  await expect(page).toHaveURL(/status=APPROVED/);
  await expect(page.getByTestId("power-chip")).toContainText("Status is Approved");
  await page.getByRole("link", { name: /Submitted/ }).click();
  await expect(page).toHaveURL(/sort=submitted/);
  const download = await page.request.get("/api/admin/records/requests?status=APPROVED");
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).toContain("text/csv");
  expect((await download.text()).split("\r\n")[0]).toContain("Request no.,Title,Approval type,Amount,Priority,Raised by");
  for (const [tab, heading] of [["tasks", "Tasks"], ["information", "Information"]]) {
    await page.goto(`/admin/records/${tab}`);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    expect((await page.request.get(`/api/admin/records/${tab}`)).status()).toBe(200);
  }
});

test("a plain user gets a 404 for the records pages and the download", async ({ page, context }) => {
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  expect((await page.goto("/admin/records/requests"))?.status()).toBe(404);
  expect((await page.request.get("/api/admin/records/requests")).status()).toBe(404);
});
