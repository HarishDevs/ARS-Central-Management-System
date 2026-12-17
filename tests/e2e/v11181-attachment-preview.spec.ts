import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { raisePurchase, sessionCookie } from "./db";

// v1.118.1 (D-693, live 17 Dec 2026: "all attachments are not working"): the
// live host's edge answers any address with a query parameter named "inline"
// with its own "404 page not found", so the preview switch is now ?view=1.
// Through the real request page: an image previews in the dialog, a PDF opens
// in the browser, downloads stay downloads, and no link or picture on the page
// carries "inline=". Made-up files only.
test.describe.configure({ mode: "serial" });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.4\n%v11181 sample\n%%EOF\n");
const stamp = Date.now().toString(36);
let requestPath = "";

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

// Every link and picture on the page: none may carry a query parameter named inline.
async function noInlineParam(page: Page) {
  const urls = await page.locator("a[href], img[src]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") ?? node.getAttribute("src") ?? ""));
  expect(urls.filter((url) => /[?&]inline=/.test(url))).toEqual([]);
}

test("v11181 an image previews and a PDF opens through ?view=1", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  requestPath = await raisePurchase(page, `Preview check ${stamp}`);
  await page.getByLabel("Choose files to attach").setInputFiles([
    { name: "sample-photo.png", mimeType: "image/png", buffer: PNG },
    { name: "sample-quote.pdf", mimeType: "application/pdf", buffer: PDF },
  ]);
  await page.getByRole("button", { name: "Attach", exact: true }).click();
  await expect(page.getByText("sample-quote.pdf").first()).toBeVisible();
  await noInlineParam(page);

  // The image: the Preview dialog loads the picture through ?view=1.
  await page.getByRole("button", { name: "Preview sample-photo.png" }).click();
  const dialog = page.getByRole("dialog", { name: "sample-photo.png" });
  const image = dialog.getByRole("img", { name: "sample-photo.png" });
  await expect(image).toBeVisible();
  expect(await image.getAttribute("src")).toMatch(/^\/api\/attachments\/\d+\?view=1$/);
  expect(await image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1);
  await expect(dialog.getByText("This file couldn't be shown")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The PDF: "Open" goes to ?view=1 and the browser gets it inline as a PDF.
  const open = page.getByRole("link", { name: "Open sample-quote.pdf in a new tab" });
  const openHref = (await open.getAttribute("href")) ?? "";
  expect(openHref).toMatch(/^\/api\/attachments\/\d+\?view=1$/);
  await expect(open).toHaveAttribute("target", "_blank");
  const pdf = await page.request.get(openHref);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["content-disposition"]).toMatch(/^inline;/);
  // PDFs: the browser's own viewer only (no sandbox, which would block the viewer; nothing else may load).
  expect(pdf.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(pdf.headers()["x-content-type-options"]).toBe("nosniff");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

  // Download (no parameter) stays a download.
  const downloadHref = (await page.getByRole("link", { name: "Download sample-quote.pdf" }).getAttribute("href")) ?? "";
  expect(downloadHref).toMatch(/^\/api\/attachments\/\d+$/);
  expect((await page.request.get(downloadHref)).headers()["content-disposition"]).toMatch(/^attachment;/);

  // An old ?inline=1 link is still read by the app (local runs; live's edge blocks it, D-693).
  expect((await page.request.get(`${downloadHref}?inline=1`)).headers()["content-disposition"]).toMatch(/^inline;/);
});

test("v11181 an outsider gets the same 404 for ?view=1 as for the download", async ({ page, context }) => {
  expect(requestPath).not.toBe("");
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  const openHref = (await page.getByRole("link", { name: "Open sample-quote.pdf in a new tab" }).getAttribute("href")) ?? "";
  await as(context, "E2E_STAFF");
  const outsider = await page.request.get(openHref);
  expect(outsider.status()).toBe(404);
  expect(outsider.headers()["content-type"]).toContain("application/json");
});
