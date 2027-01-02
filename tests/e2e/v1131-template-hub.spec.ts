import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, motionSettled, sessionCookie } from "./db";
import { doc, docx, exe, MIME, pdf } from "../helpers/template-files";

// v1.131.0 (Template Hub) in the browser and through the API, on its own data
// (two departments and five people made by SQL; files made in memory):
// the four roles (Super Admin, Admin = IT, Department PC, Employee), upload
// with the department locked for a PC, PDF preview in the browser's viewer,
// the server-rendered .docx preview, the .doc fallback, download bytes, edit,
// replace, delete, Recycle Bin, restore, permanent delete, activity, the
// Department PCs page, the switch (Off = 404), phone width, light and dark,
// and axe. The server rules are in tests/integration/v1131-template-hub.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
let n = 0;

async function sql<T extends RowDataPacket[] | ResultSetHeader>(query: string, params: unknown[] = []): Promise<T> {
  const conn = await db();
  try {
    return (await conn.query<T>(query, params))[0];
  } finally {
    await conn.end();
  }
}
type Person = { id: number; login: string; name: string };
async function person(name: string, roles: string[], departmentId: number): Promise<Person> {
  const login = `e2e1131-${tag}-${++n}`.toLowerCase();
  const full = `${name} ${tag}`;
  const made = await sql<ResultSetHeader>(
    "INSERT INTO users (login_id, name, email, sign_in_method, active, last_login_at, department_id, module_access) VALUES (?, ?, ?, 'GOOGLE', TRUE, CURRENT_TIMESTAMP, ?, 'APPROVAL,TASK,PROJECT,INFORMATION,MEETING,TICKET')",
    [login, full, `${login}@example.test`, departmentId],
  );
  await sql("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code IN (?)", [made.insertId, roles]);
  return { id: made.insertId, login, name: full };
}
async function department(name: string): Promise<number> {
  const made = await sql<ResultSetHeader>("INSERT INTO departments (code, name) VALUES (?, ?)", [`TH${tag}${++n}`.slice(0, 20), `${name} ${tag}`]);
  return made.insertId;
}
const setSwitch = (value: "ON" | "OFF") => sql("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.template_hub', 'FEATURES', 'STRING', FALSE, ?) ON DUPLICATE KEY UPDATE value = ?", [value, value]);
async function as(context: BrowserContext, login: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(login, { tourDone: true })]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => window.scrollTo(0, 0));
  await motionSettled(page);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
// Light and dark, both clean.
async function axeBoth(page: Page, name: string) {
  expect(await axe(page), `${name} (light)`).toEqual([]);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await axe(page), `${name} (dark)`).toEqual([]);
  await page.emulateMedia({ colorScheme: "light" });
}
async function shot(page: Page, name: string, fullPage = false) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}
// An API upload as the signed-in person (the same multipart form the page sends).
const apiUpload = (page: Page, departmentId: number, name: string, fileName: string, bytes: Buffer, mimeType: string) =>
  page.request.post("/api/template-hub/templates", { multipart: { departmentId: String(departmentId), name, description: "Made-up sample", category: "Forms", file: { name: fileName, mimeType, buffer: bytes } } });
async function uploadedId(page: Page, departmentId: number, name: string, fileName: string, bytes: Buffer, mimeType: string): Promise<number> {
  const response = await apiUpload(page, departmentId, name, fileName, bytes, mimeType);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).data.value.id;
}

// Each test makes what it needs (after a failure Playwright starts a new worker:
// beforeAll runs again with a new tag, new departments and new people).
let hr = 0;
let fin = 0;
const who = {} as Record<"sa" | "admin" | "pc" | "emp" | "finEmp", Person>;

test.beforeAll(async () => {
  await setSwitch("ON");
  hr = await department("People Team");
  fin = await department("Finance Desk");
  who.sa = await person("Sam Hubsuper", ["USER", "SUPER_ADMIN"], fin);
  who.admin = await person("Ira Hubadmin", ["USER", "IT_ADMIN"], fin);
  who.pc = await person("Pia Hubpc", ["USER"], hr);
  who.emp = await person("Eli Hubemp", ["USER"], hr);
  who.finEmp = await person("Fay Hubfin", ["USER"], fin);
  await sql("INSERT INTO department_template_permissions (department_id, user_id, can_upload, can_replace, can_delete, can_restore, is_active, created_by, updated_by) VALUES (?, ?, TRUE, TRUE, TRUE, TRUE, TRUE, ?, ?)", [hr, who.pc.id, who.admin.id, who.admin.id]);
});

test.afterAll(async () => {
  await setSwitch("OFF");
});

test("switched Off: no menu, and the pages and APIs are not found", async ({ page, context }) => {
  await setSwitch("OFF");
  try {
    await as(context, who.admin.login);
    expect((await page.goto("/users/template-hub"))!.status()).toBe(404);
    expect((await page.request.get("/api/template-hub/templates")).status()).toBe(404);
    expect((await apiUpload(page, hr, "Off", "a.pdf", pdf(), MIME.pdf)).status()).toBe(404);
    await page.goto("/users");
    await expect(page.locator('a[href="/users/template-hub"]')).toHaveCount(0);
  } finally {
    await setSwitch("ON");
  }
  await page.goto("/users");
  await expect(page.locator('a[href="/users/template-hub"]').first()).toBeAttached();
});

test("Department PC uploads a PDF to their own department (locked), previews and downloads it", async ({ page, context }) => {
  await as(context, who.pc.login);
  await page.goto("/users/template-hub/upload");
  await expect(page.getByTestId("upload-department-locked")).toContainText("People Team");
  await page.getByTestId("upload-name").fill(`Leave application ${tag}`);
  await page.getByTestId("upload-description").fill("Fill in and hand to your manager.");
  await page.getByTestId("upload-category").fill("Leave");
  await page.getByTestId("upload-file").setInputFiles({ name: "leave.pdf", mimeType: MIME.pdf, buffer: pdf("Leave application") });
  await shot(page, "03-upload");
  await page.getByTestId("upload-submit").click();
  await expect(page).toHaveURL(/\/users\/template-hub\/templates\/\d+$/);
  await expect(page.getByTestId("toast-region")).toContainText(/uploaded/i);
  const id = Number(page.url().split("/").pop());
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Leave application ${tag}`);

  // PDF preview: the browser's own viewer in a new tab, served inline, never sniffed.
  const link = page.getByTestId("pdf-preview-open");
  await expect(link).toHaveAttribute("target", "_blank");
  const preview = await page.request.get(`/api/template-hub/templates/${id}/preview`);
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toContain("application/pdf");
  expect(preview.headers()["content-disposition"]).toMatch(/^inline/);
  expect(preview.headers()["x-content-type-options"]).toBe("nosniff");
  await shot(page, "05-pdf-template");

  // Download: the original bytes, named after the template.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("page-download").click()]);
  expect(download.suggestedFilename()).toBe(`Leave application ${tag}.pdf`);
  const saved = await download.path();
  const bytes = await (await import("node:fs/promises")).readFile(saved!);
  expect(Buffer.compare(bytes, pdf("Leave application"))).toBe(0);
  const [logged] = await sql<RowDataPacket[]>("SELECT COUNT(*) AS n FROM department_template_activity WHERE template_id = ? AND action = 'DOWNLOAD' AND actor_id = ?", [id, who.pc.id]);
  expect(Number(logged!.n)).toBe(1);

  // Changing the payload to another department is refused on the server.
  expect((await apiUpload(page, fin, `Sneaky ${tag}`, "s.pdf", pdf(), MIME.pdf)).status()).toBe(403);
  // A spoofed file is refused: an executable named .pdf.
  const spoof = await apiUpload(page, hr, `Spoof ${tag}`, "invoice.pdf", exe(), MIME.pdf);
  expect(spoof.status()).toBe(400);
  expect((await spoof.json()).error.message).toBe("This isn't a real PDF file.");
});

test("Admin uploads a .docx for any department; it previews as HTML; a .doc shows the fallback", async ({ page, context }) => {
  await as(context, who.admin.login);
  await page.goto("/users/template-hub/upload");
  await page.getByTestId("upload-department").selectOption(String(fin));
  await page.getByTestId("upload-name").fill(`Expense claim ${tag}`);
  await page.getByTestId("upload-file").setInputFiles({ name: "claim.docx", mimeType: MIME.docx, buffer: docx(["Expense claim form", "Employee name: ________", "Amount: ________"]) });
  await page.getByTestId("upload-submit").click();
  await expect(page).toHaveURL(/\/users\/template-hub\/templates\/\d+$/);
  const preview = page.getByTestId("docx-preview");
  await expect(preview).toContainText("Expense claim form");
  await expect(preview).toContainText("Amount:");
  await expect(preview.locator("script, img[src^='http'], iframe")).toHaveCount(0);
  await shot(page, "06-docx-preview");
  await axeBoth(page, "docx template page");

  const legacy = await uploadedId(page, fin, `Old policy ${tag}`, "policy.doc", doc(), MIME.doc);
  await page.goto(`/users/template-hub/templates/${legacy}`);
  await expect(page.getByTestId("preview-unavailable")).toHaveText("Preview is unavailable for this document. Please download the file to view it.");
  await shot(page, "07-preview-fallback");
  // The PDF-only preview address is not there for Word.
  expect((await page.request.get(`/api/template-hub/templates/${legacy}/preview`)).status()).toBe(404);
});

test("Employee: lands in their department, views and downloads, and nothing else", async ({ page, context }) => {
  await as(context, who.admin.login);
  const finOnly = await uploadedId(page, fin, `Finance only ${tag}`, "f.pdf", pdf("Finance"), MIME.pdf);
  // The PC's upload earlier in this file made it; alone, this test makes it (409 = already there).
  expect([200, 409]).toContain((await apiUpload(page, hr, `Leave application ${tag}`, "leave.pdf", pdf("Leave application"), MIME.pdf)).status());
  await as(context, who.emp.login);
  await page.goto("/users/template-hub");
  await expect(page).toHaveURL(new RegExp(`/users/template-hub/departments/${hr}$`));
  await expect(page.getByTestId("template-list")).toContainText(`Leave application ${tag}`);
  await expect(page.getByTestId("upload-new")).toHaveCount(0);
  await expect(page.getByTestId("action-more")).toHaveCount(0);
  // Search in the department.
  await page.getByTestId("hub-search").fill("Leave application");
  await page.getByTestId("hub-search-submit").click();
  await expect(page.getByTestId("template-row")).toHaveCount(1);
  await axeBoth(page, "department page (employee)");

  // Nothing of another department, even by id; no upload, activity, bin or PC pages.
  expect((await page.goto(`/users/template-hub/templates/${finOnly}`))!.status()).toBe(404);
  expect((await page.goto(`/users/template-hub/departments/${fin}`))!.status()).toBe(404);
  expect((await page.request.get(`/api/template-hub/templates/${finOnly}/download`)).status()).toBe(404);
  expect((await page.request.get(`/api/template-hub/templates/${finOnly}`)).status()).toBe(404);
  expect((await apiUpload(page, hr, `Employee ${tag}`, "e.pdf", pdf(), MIME.pdf)).status()).toBe(403);
  for (const path of ["/users/template-hub/upload", "/users/template-hub/activity", "/users/template-hub/recycle-bin", "/users/template-hub/department-pcs", "/users/template-hub/mine"]) expect((await page.goto(path))!.status(), path).toBe(404);
  expect((await page.request.get("/api/template-hub/activity")).status()).toBe(404);
  expect((await page.request.post("/api/template-hub/department-pcs", { data: { userId: who.emp.id, departmentId: hr, canUpload: true, canReplace: true, canDelete: true, canRestore: true, active: true } })).status()).toBe(403);

  // Phone width: the list becomes cards, nothing runs off the side.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/users/template-hub/departments/${hr}`);
  await expect(page.getByTestId("template-list")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await shot(page, "10-phone-department", true);
  expect(await axe(page)).toEqual([]);
});

test("Department PC: edit, replace, delete, Recycle Bin and restore in their department only", async ({ page, context }) => {
  await as(context, who.admin.login);
  const finOne = await uploadedId(page, fin, `Finance rule ${tag}`, "r.pdf", pdf("Rule"), MIME.pdf);
  await as(context, who.pc.login);
  const id = await uploadedId(page, hr, `Joining checklist ${tag}`, "join.pdf", pdf("Joining"), MIME.pdf);
  // Another department's template: not found for the PC, by page or API.
  expect((await page.request.delete(`/api/template-hub/templates/${finOne}`)).status()).toBe(404);
  expect((await page.request.post(`/api/template-hub/templates/${finOne}/replace`, { multipart: { file: { name: "x.pdf", mimeType: MIME.pdf, buffer: pdf() } } })).status()).toBe(404);

  await page.goto(`/users/template-hub/departments/${hr}`);
  const before = Number((await page.getByTestId("template-row").count()).toString());
  const row = page.getByTestId("template-row").filter({ hasText: `Joining checklist ${tag}` });
  await row.getByTestId("action-more").click();
  await page.getByRole("menuitem", { name: "Edit details" }).click();
  await page.getByTestId("edit-description").fill("For new joiners, first week.");
  await page.getByTestId("edit-save").click();
  await expect(page.getByTestId("toast-region")).toContainText(/saved/i);
  await expect(row).toContainText("For new joiners");

  // Replace with a .docx: same record, new file and type.
  await page.goto(`/users/template-hub/templates/${id}`);
  await page.getByTestId("page-replace").click();
  await page.getByTestId("replace-file").setInputFiles({ name: "joining-v2.docx", mimeType: MIME.docx, buffer: docx(["Joining checklist, version two"]) });
  await page.getByTestId("replace-next").click();
  await page.getByRole("button", { name: "Yes, replace the file" }).click();
  await expect(page.getByTestId("toast-region")).toContainText(/replaced/i);
  await expect(page.getByTestId("docx-preview")).toContainText("version two");
  await expect(page).toHaveURL(new RegExp(`/templates/${id}$`));
  const replaced = await page.request.get(`/api/template-hub/templates/${id}/download`);
  expect(Buffer.compare(await replaced.body(), docx(["Joining checklist, version two"]))).toBe(0);
  expect(replaced.headers()["content-disposition"]).toContain(".docx");

  // Delete → gone from the list and the count; the old addresses are not found.
  await page.getByTestId("page-delete").click();
  await page.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(page).toHaveURL(new RegExp(`/departments/${hr}$`));
  await expect(page.getByTestId("template-row")).toHaveCount(before - 1);
  expect((await page.request.get(`/api/template-hub/templates/${id}/download`)).status()).toBe(404);
  expect((await page.goto(`/users/template-hub/templates/${id}`))!.status()).toBe(404);

  // Recycle Bin: the PC sees their department's only, and restores it.
  await page.goto("/users/template-hub/recycle-bin");
  const binRow = page.getByTestId("bin-row").filter({ hasText: `Joining checklist ${tag}` });
  await expect(binRow).toContainText(who.pc.name);
  await expect(page.getByTestId("bin-purge")).toHaveCount(0);
  await axeBoth(page, "recycle bin (PC)");
  await binRow.getByTestId("bin-restore").click();
  await page.getByRole("button", { name: "Yes, restore it" }).click();
  await expect(page.getByTestId("toast-region")).toContainText(/restored/i);
  await expect(binRow).toHaveCount(0);
  await page.goto(`/users/template-hub/departments/${hr}`);
  await expect(page.getByTestId("template-row")).toHaveCount(before);

  // Activity: the PC sees their department's lines only.
  await page.goto("/users/template-hub/activity");
  await expect(page.getByTestId("activity-row").first()).toBeVisible();
  await expect(page.getByTestId("activity-list")).not.toContainText("Finance Desk");
  for (const action of ["UPLOAD", "UPDATE_DETAILS", "REPLACE", "DELETE", "RESTORE", "DOWNLOAD"]) await expect(page.locator(`[data-testid="activity-row"][data-action="${action}"]`).first()).toBeAttached();
});

test("Super Admin: every department, Recycle Bin with permanent delete, activity; no file address outside the API", async ({ page, context }) => {
  await as(context, who.sa.login);
  const id = await uploadedId(page, hr, `Obsolete form ${tag}`, "old.pdf", pdf("Obsolete"), MIME.pdf);
  await uploadedId(page, fin, `Finance policy ${tag}`, "policy.pdf", pdf("Policy"), MIME.pdf);
  const [stored] = await sql<RowDataPacket[]>("SELECT storage_key FROM department_templates WHERE id = ?", [id]);
  const key = String(stored!.storage_key);
  // The storage key is never in an answer, and no public address serves the file.
  expect(await (await page.request.get(`/api/template-hub/templates/${id}`)).text()).not.toContain(key);
  for (const guess of [`/${key}`, `/uploads/${key}`, `/storage/uploads/${key}`, `/api/files/${key}`]) expect([404, 400, 307, 308]).toContain((await page.request.get(guess, { maxRedirects: 0 })).status());

  await page.goto("/users/template-hub");
  await expect(page.getByTestId("department-cards")).toContainText(`People Team ${tag}`);
  await expect(page.getByTestId("department-cards")).toContainText(`Finance Desk ${tag}`);
  await shot(page, "01-landing-admin");
  await axeBoth(page, "landing (Super Admin)");
  // Search across departments.
  await page.getByTestId("hub-search").fill(tag);
  await page.getByTestId("hub-search-submit").click();
  await expect(page.getByTestId("template-list")).toContainText(`Obsolete form ${tag}`);
  await expect(page.getByTestId("template-list")).toContainText(`Finance policy ${tag}`);
  await page.goto(`/users/template-hub/departments/${hr}`);
  await shot(page, "02-department-repository");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "11-department-dark");
  await page.emulateMedia({ colorScheme: "light" });

  await page.request.delete(`/api/template-hub/templates/${id}`);
  await page.goto("/users/template-hub/recycle-bin");
  const binRow = page.getByTestId("bin-row").filter({ hasText: `Obsolete form ${tag}` });
  await shot(page, "08-recycle-bin");
  await binRow.getByTestId("bin-purge").click();
  await page.getByRole("button", { name: "Yes, delete permanently" }).click();
  await expect(page.getByTestId("toast-region")).toContainText(/permanently/i);
  await expect(binRow).toHaveCount(0);
  expect(await sql<RowDataPacket[]>("SELECT id FROM department_templates WHERE id = ?", [id])).toHaveLength(0);
  expect((await page.request.get(`/api/template-hub/templates/${id}/download`)).status()).toBe(404);

  await page.goto("/users/template-hub/activity");
  await expect(page.locator('[data-testid="activity-row"][data-action="PERMANENT_DELETE"]').first()).toBeVisible();
  await expect(page.getByTestId("activity-list")).toContainText("Finance Desk");
  await shot(page, "09-activity");
  await axeBoth(page, "activity (Super Admin)");
});

test("Admin can't delete permanently; manages Department PCs", async ({ page, context }) => {
  await as(context, who.admin.login);
  const id = await uploadedId(page, fin, `Admin bin ${tag}`, "b.pdf", pdf("Bin"), MIME.pdf);
  expect((await page.request.delete(`/api/template-hub/templates/${id}`)).status()).toBe(200);
  expect((await page.request.delete(`/api/template-hub/templates/${id}/permanent`)).status()).toBe(403);
  await page.goto("/users/template-hub/recycle-bin");
  await expect(page.getByTestId("bin-row").filter({ hasText: `Admin bin ${tag}` }).getByTestId("bin-restore")).toBeVisible();
  await expect(page.getByTestId("bin-purge")).toHaveCount(0);

  // Department PCs: make the finance employee PC of Finance Desk (upload only).
  await page.goto("/users/template-hub/department-pcs");
  await page.getByTestId("pc-person").getByRole("button").first().click();
  await page.getByTestId("pc-person-panel").getByRole("combobox", { name: "Search people" }).fill(who.finEmp.name);
  await page.getByRole("option", { name: new RegExp(who.finEmp.name) }).click();
  await page.getByTestId("pc-department").selectOption(String(fin));
  for (const flag of ["canReplace", "canDelete", "canRestore"]) await page.getByTestId(`pc-add-${flag}`).uncheck();
  await page.getByTestId("pc-add-submit").click();
  await expect(page.getByTestId("toast-region")).toContainText("is a Department PC of");
  const pcRow = page.locator(`[data-testid="pc-row"][data-user-id="${who.finEmp.id}"]`);
  await expect(pcRow).toContainText(`Finance Desk ${tag}`);
  await shot(page, "12-department-pcs");
  await axeBoth(page, "Department PCs");

  // The new PC can upload to Finance Desk, but not delete there.
  await as(context, who.finEmp.login);
  const theirs = await uploadedId(page, fin, `By the new PC ${tag}`, "n.pdf", pdf("New"), MIME.pdf);
  expect((await page.request.delete(`/api/template-hub/templates/${theirs}`)).status()).toBe(403);
  await page.goto("/users/template-hub/mine");
  await expect(page.getByTestId("department-cards")).toContainText(`Finance Desk ${tag}`);
});
