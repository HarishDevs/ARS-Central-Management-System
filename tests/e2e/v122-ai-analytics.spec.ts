import { expect, test } from "@playwright/test";
import { sessionCookie } from "./db";

// D-193: Admin → AI Analytics, for the IT team only.
test("IT opens AI Analytics, sees the headline figures and changes the period", async ({ page, context }) => {
  await context.addCookies([await sessionCookie("E2E_ADMIN")]);
  await page.goto("/admin");
  // v1.85.0 (D-412): Admin → Insights → the AI analytics tab.
  await page.getByTestId("sidebar").getByRole("button", { name: "Insights" }).click();
  await page.getByTestId("sidebar").getByRole("link", { name: "Insights" }).click();
  await page.getByTestId("hub-tabs").getByRole("link", { name: "AI analytics" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "AI analytics" })).toBeVisible();
  for (const tile of ["Questions asked", "Active users", "Answered", "Average answer time", "Tokens used", "Estimated cost"]) await expect(page.getByTestId("ai-kpis")).toContainText(tile);
  // v1.107.0 (D-610, intended change): the period is the shared Analytics filter bar's Period (Apply).
  await page.getByTestId("adf-period").selectOption("7d");
  await page.getByTestId("adf-apply").click();
  await expect(page).toHaveURL(/period=7d/);
  await expect(page.getByText(/^Whole organisation · Last 7 days:/)).toBeVisible();
});

test("a plain user gets a 404 for AI Analytics", async ({ page, context }) => {
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  expect((await page.goto("/admin/insights/ai"))?.status()).toBe(404);
});
