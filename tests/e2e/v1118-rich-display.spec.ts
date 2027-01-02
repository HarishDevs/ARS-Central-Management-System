import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, dropCustomDraft, motionSettled, purchaseTemplateId, sessionCookie, toReviewStep } from "./db";

// v1.118.0 (owner's screenshot, 8 Dec 2026): a Long text value showed as raw
// "<p><span style=…>" on the Custom approval form's summary, and text copied
// out of the app carried its own font, ink and white background (a white box
// in dark mode). The request summary PDF printed "?" at line ends. On the real
// screens: pasted app styling is dropped, the summary and the request page
// show formatted text, the records drawer and exports carry words only, dark
// mode shows no white box, axe passes. Made-up sample text only.
// Screenshots go to V1118_SHOTS (names prefixed with V1118_PREFIX, "after-" by default).
const SHOTS = process.env.V1118_SHOTS ?? "";
const PREFIX = process.env.V1118_PREFIX ?? "after-";
// Serial; against the older build each test runs on its own (a soft failure must not skip the next screens).
test.describe.configure({ mode: PREFIX === "before-" ? "default" : "serial" });
// Against the older build (before screenshots) the display checks are soft, so every screen is reached.
const verify = PREFIX === "before-" ? expect.soft : expect;
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PASTED = `<p><span style="color: rgb(14, 27, 44); background-color: rgb(255, 255, 255); font-family: Inter, &quot;Inter Fallback&quot;, Inter, system-ui, -apple-system, &quot;Segoe UI&quot;, Roboto, sans-serif; font-size: 14px;">SAMPLE MESH 4MM X 25MM GAP QTY: 10 MTR RATE: 100/- TOTAL: 1,000/- (TEST ORDER)</span></p>`;
const stamp = Date.now().toString(36);
let requestId = 0;
let requestTitle = "";
// The request the first test raised (looked up again when a new worker starts).
async function theRequest() {
  if (requestId) return;
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, title FROM approval_requests WHERE title LIKE 'Sample mesh order %' ORDER BY id DESC LIMIT 1");
    requestId = Number(rows[0]?.id ?? 0);
    requestTitle = String(rows[0]?.title ?? "");
  } finally {
    await conn.end();
  }
}

async function as(context: BrowserContext, loginId: string, theme: "dark" | "light" = "light") {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
}
async function shot(page: Page, name: string, locator?: import("@playwright/test").Locator) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${PREFIX}${name}`);
  if (locator) await locator.screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: false });
}
// KF-90 root cause (v1.131.0, CI 52133984935 shard 2, both attempts; the CI trace's DOM snapshot at the
// axe call): the page's streamed content, the record pane included, was still inside React's hidden
// Suspense holder (<div hidden id="S:0">) when the earlier waits ran. toContainText reads hidden text,
// so it passed; `settled` and `motionSettled` found nothing running on hidden content. React then
// revealed the content during axe's run and the page's entrance fade started, so axe measured the
// labels at 60 % opacity (#b1bfd0 over #0c121b measured as #6f7a88, 4.3:1). axe now runs only once the
// scope is really on screen and no finite animation is running; same rules, same scope.
async function axe(page: Page, scope: string) {
  await expect(page.locator(scope).first()).toBeVisible();
  await motionSettled(page);
  const result = await new AxeBuilder({ page }).include(scope).withTags(AXE_TAGS).analyze();
  verify(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)).toEqual([]);
}
// KF-90 (CI-SHARD-1): the record pane slides and fades in (motion tokens, 250 ms); axe measured
// the labels' contrast mid-animation. Wait until every finite animation in it has finished.
async function settled(page: Page, testId: string) {
  await page.getByTestId(testId).evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => undefined))).then(() => undefined),
  );
}
async function setDetails(value: string) {
  const conn = await db();
  try {
    await conn.query("UPDATE approval_requests SET form_data_json = JSON_SET(form_data_json, '$.details', ?) WHERE id = ?", [value, requestId]);
  } finally {
    await conn.end();
  }
}
// The words a pdf-lib PDF draws: its content streams are deflated, each piece of text a <hex> Tj.
function pdfStrings(bytes: Buffer): string[] {
  const raw = bytes.toString("latin1");
  const out: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n/g)) {
    const start = match.index! + match[0].length;
    const end = raw.indexOf("endstream", start);
    let text = "";
    try {
      text = zlib.inflateSync(bytes.subarray(start, end)).toString("latin1");
    } catch {
      continue;
    }
    for (const piece of text.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) out.push(Buffer.from(piece[1]!, "hex").toString("latin1"));
  }
  return out;
}

test.afterAll(async () => {
  await dropCustomDraft("E2E_REQ");
});

test("pasted app styling is dropped and the summary shows formatted text, not tags", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/users/custom?template=${await purchaseTemplateId()}`);
  const editor = page.getByTestId("step-details").getByRole("textbox", { name: /^Details/ });
  await editor.click();
  // A paste of text copied out of the app itself (its own inline styles).
  await editor.evaluate((element, html) => {
    const data = new DataTransfer();
    data.setData("text/html", html);
    data.setData("text/plain", "SAMPLE MESH");
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PASTED);
  await expect(editor).toContainText("SAMPLE MESH");
  const styles = await editor.locator("[style]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("style") ?? ""));
  if (PREFIX === "after-") for (const style of styles) expect(style).not.toMatch(/background-color|font-family|color:/);
  await editor.press("End");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("Second line typed");
  // As the owner did: the other fields are filled after the long answer.
  await page.locator("#c-title").fill(`Sample mesh order ${stamp}`);
  await toReviewStep(page);
  const summary = page.getByTestId("request-summary");
  await shot(page, "custom-summary.png", summary);
  await expect(summary).toContainText("SAMPLE MESH");
  verify(await summary.innerText()).not.toMatch(/<\/?(?:p|span)\b/);
  await verify(summary.locator('[data-testid="rich-text"]')).toContainText("Second line typed");
  await page.getByTestId("action-bar").getByRole("button", { name: "Submit request" }).click();
  await page.waitForURL(/\/users\/requests\/\d+\?submitted=1/);
  requestId = Number(new URL(page.url()).pathname.split("/").pop());
  requestTitle = `Sample mesh order ${stamp}`;
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT JSON_UNQUOTE(JSON_EXTRACT(form_data_json, '$.details')) AS details FROM approval_requests WHERE id = ?", [requestId]);
    const stored = String(rows[0]!.details);
    expect(stored).toContain("SAMPLE MESH");
    expect(stored).not.toContain("\r"); // D-689: saved with LF line ends only
    if (PREFIX === "after-") expect(stored).not.toMatch(/background-color|font-family|rgb\(14, 27, 44\)/);
  } finally {
    await conn.end();
  }
});

test("a value saved earlier with the app's pasted styles: request page light and dark, no tags, no white box, axe", async ({ page, context }) => {
  await theRequest();
  expect(requestId).toBeGreaterThan(0);
  await setDetails(PASTED);
  for (const theme of ["light", "dark"] as const) {
    await as(context, "E2E_REQ", theme);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(`/users/requests/${requestId}`);
    const fields = page.getByTestId("request-fields");
    await expect(fields).toContainText("SAMPLE MESH");
    await shot(page, `request-details-${theme}.png`, fields);
    verify(await fields.innerText()).not.toMatch(/<\/?(?:p|span)\b/);
    const span = fields.locator('[data-testid="rich-text"][data-rich="html"] span').filter({ hasText: "SAMPLE MESH" }).first();
    const look = await span.evaluate((element) => ({ bg: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color, style: element.getAttribute("style") ?? "" }));
    verify(look.style).not.toMatch(/background-color|font-family|color:/);
    verify(look.bg).toBe("rgba(0, 0, 0, 0)");
    if (theme === "dark") verify(look.color).not.toBe("rgb(14, 27, 44)");
    await axe(page, "[data-testid='request-fields']");
  }
});

test("the Admin records drawer and the records download carry words only", async ({ page, context }) => {
  await theRequest();
  await as(context, "E2E_ADMIN", "dark");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/admin/records/requests?open=${requestId}`);
  const details = page.getByTestId("record-details");
  await expect(details).toContainText(requestTitle);
  // KF-90 (v1.131.0): the text can be there while the streamed page is still hidden; wait until it is on screen.
  await expect(details).toBeVisible();
  await shot(page, "records-drawer-dark.png");
  verify(await details.innerText()).not.toMatch(/<\/?(?:p|span)\b/);
  await settled(page, "record-pane");
  // KF-90 again (v1.126.1, CI 51581024578 shard 2, both attempts): the pane's entry can start after the
  // check above; wait until no finite animation runs anywhere on the page, then measure (same rules, same scope).
  await motionSettled(page);
  await axe(page, "[data-testid='record-details']");
  const csv = await (await page.request.get("/api/admin/records/requests")).text();
  expect(csv).toContain(requestTitle);
  verify(csv).not.toMatch(/<\/?(?:p|span)\b/);
});

test("the request summary PDF prints words: no tags, no stray question marks", async ({ page, context }) => {
  await theRequest();
  await as(context, "E2E_REQ");
  // A plain multi-line value as forms saved it before v1.118 (CR LF, a no-break space, a zero-width space).
  await setDetails(`Dear Sir,\r\n\r\nPlease approve the sample${String.fromCharCode(0xa0)}order.\r\n\r\n\r\n\r\nThanks${String.fromCharCode(0x200b)}\r\n`);
  const plain = await page.request.get(`/api/requests/${requestId}/summary.pdf`);
  expect(plain.status()).toBe(200);
  const plainBytes = Buffer.from(await plain.body());
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${PREFIX}summary-plain.pdf`), plainBytes);
  const words = pdfStrings(plainBytes);
  verify(words).toContain("Dear Sir,");
  verify(words).toContain("Please approve the sample order.");
  verify(words).toContain("Thanks");
  verify(words.filter((word) => word.trim() === "?" || /\?$/.test(word))).toEqual([]);
  verify(words.join(" ")).not.toContain(`${requestTitle} ·`); // the title isn't repeated on the line under it

  await setDetails(PASTED);
  const rich = await page.request.get(`/api/requests/${requestId}/summary.pdf`);
  const richBytes = Buffer.from(await rich.body());
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${PREFIX}summary-rich.pdf`), richBytes);
  const richWords = pdfStrings(richBytes).join("\n");
  expect(richWords).toContain("SAMPLE MESH");
  verify(richWords).not.toMatch(/<\/?(?:p|span)\b|font-family/);
});
