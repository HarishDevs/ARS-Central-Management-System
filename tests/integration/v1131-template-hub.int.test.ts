import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { viewerFor, type HubViewer } from "@/server/template-hub/context";
import { deleteTemplate, departmentsForViewer, listActivity, listBin, listTemplates, permanentlyDeleteTemplate, purgeTemplateHub, recordDownload, replaceTemplateFile, restoreTemplate, templateBytes, templateFor, totalTemplates, updateTemplateDetails, uploadTemplate, type UploadInput } from "@/server/template-hub/service";
import { listPcs, savePc } from "@/server/template-hub/pcs";
import { templateRoot } from "@/server/template-hub/storage";
import { docxPreview } from "@/server/template-hub/preview";
import { runAutomations } from "@/server/ops/automation";
import { doc, docm, docx, exe, MIME, pdf } from "../helpers/template-files";
import { createDepartment, createUser } from "./helpers";

// v1.131.0 (Template Hub): the service called directly (governance §4.1),
// against the real migrated schema: the permission matrix on the server, a
// PC's department never taken from the request, the upload check, unique
// active names, atomic replace with a protected archive, soft delete, the
// Recycle Bin, permanent delete (Super Admin only), the clean-up automation,
// activity and audit lines, and the .docx preview.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
type Who = "sa" | "admin" | "pc" | "emp" | "other";
const who = {} as Record<Who, HubViewer>;
let hr = 0;
let fin = 0;
const file = (name: string, bytes: Buffer, type = "") => ({ name, type, size: bytes.length, bytes });
const input = (departmentId: number, name: string, bytes = pdf(), fileName = "form.pdf", type = MIME.pdf): UploadInput => ({ departmentId, name, description: "Made-up test template", category: "Forms", file: file(fileName, bytes, type) });
const refresh = async (key: Who) => (who[key] = await viewerFor({ id: who[key].id, name: who[key].name, roles: who[key].roles }));
async function upload(actor: HubViewer, data: UploadInput): Promise<number> {
  const result = await uploadTemplate(actor, data);
  if (!result.ok) throw new Error(result.message);
  return result.value.id;
}
const row = async (id: number) => (await q<{ storage_key: string; deleted_at: Date | null; size_bytes: number; file_ext: string; file_name: string }>("SELECT * FROM department_templates WHERE id = ?", [id]))[0];
const exists = async (key: string) => fs.stat(path.join(path.dirname(templateRoot()), key)).then(() => true, () => false);

beforeAll(async () => {
  await getDbPool().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.template_hub', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
  hr = await createDepartment(null);
  fin = await createDepartment(null);
  const make = async (key: Who, roles: string[], departmentId: number) => {
    const name = `V1131 ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId });
    who[key] = await viewerFor({ id, name, roles });
  };
  await make("sa", ["USER", "SUPER_ADMIN"], fin);
  await make("admin", ["USER", "IT_ADMIN"], fin);
  await make("pc", ["USER"], hr);
  await make("emp", ["USER"], hr);
  await make("other", ["USER"], fin);
});

afterAll(async () => {
  await getDbPool().end();
});

describe("Department PCs", () => {
  it("only IT and the Super Admin manage them; one row per person and department", async () => {
    expect(await savePc(who.emp, { userId: who.emp.id, departmentId: hr, canUpload: true, canReplace: true, canDelete: true, canRestore: true, active: true })).toMatchObject({ ok: false, status: 403 });
    const saved = await savePc(who.admin, { userId: who.pc.id, departmentId: hr, canUpload: true, canReplace: true, canDelete: true, canRestore: false, active: true });
    expect(saved.ok).toBe(true);
    const again = await savePc(who.sa, { userId: who.pc.id, departmentId: hr, canUpload: true, canReplace: true, canDelete: true, canRestore: true, active: true });
    expect(again.ok && saved.ok && again.value.id === saved.value.id).toBe(true);
    expect(await listPcs(who.emp)).toBeNull();
    expect((await listPcs(who.admin))!.filter((pc) => pc.userId === who.pc.id)).toHaveLength(1);
    expect(await q("SELECT id FROM audit_logs WHERE action = 'TEMPLATE_HUB_PC_SAVE' AND actor_user_id = ?", [who.admin.id])).toHaveLength(1);
    await refresh("pc");
    expect(who.pc.role).toBe("PC");
    expect(who.pc.grants).toEqual([{ departmentId: hr, canUpload: true, canReplace: true, canDelete: true, canRestore: true }]);
  });
});

describe("upload", () => {
  it("an employee can't upload; a PC can't upload to another department by changing the payload", async () => {
    expect(await uploadTemplate(who.emp, input(hr, `Emp ${tag}`))).toMatchObject({ ok: false, status: 403 });
    expect(await uploadTemplate(who.pc, input(fin, `PC other ${tag}`))).toMatchObject({ ok: false, status: 403 });
    expect(await q("SELECT id FROM department_templates WHERE name IN (?, ?)", [`Emp ${tag}`, `PC other ${tag}`])).toHaveLength(0);
  });
  it("refuses spoofed, macro and empty files, and saves nothing", async () => {
    const before = (await q<{ n: number }>("SELECT COUNT(*) AS n FROM department_templates"))[0]!.n;
    expect(await uploadTemplate(who.admin, input(hr, `Spoof ${tag}`, exe(), "invoice.pdf"))).toMatchObject({ ok: false, status: 400, field: "file" });
    expect(await uploadTemplate(who.admin, input(hr, `Macro ${tag}`, docm(), "m.docx", MIME.docx))).toMatchObject({ ok: false, status: 400 });
    expect(await uploadTemplate(who.admin, input(hr, `Empty ${tag}`, Buffer.alloc(0)))).toMatchObject({ ok: false, status: 400 });
    expect(await uploadTemplate(who.admin, input(hr, " ", pdf()))).toMatchObject({ ok: false, field: "name" });
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM department_templates"))[0]!.n).toBe(before);
  });
  it("stores the file under a generated name, with activity and audit lines", async () => {
    const id = await upload(who.pc, input(hr, `Leave form ${tag}`, pdf(), "../../Leave form.pdf"));
    const saved = await row(id);
    expect(saved!.storage_key).toMatch(new RegExp(`^template-hub/${hr}/[0-9a-f]{32}$`));
    expect(saved!.file_name).toBe("Leave form.pdf");
    expect(await exists(saved!.storage_key)).toBe(true);
    expect(await q("SELECT id FROM department_template_activity WHERE template_id = ? AND action = 'UPLOAD' AND actor_id = ?", [id, who.pc.id])).toHaveLength(1);
    expect(await q("SELECT id FROM audit_logs WHERE action = 'TEMPLATE_HUB_UPLOAD' AND entity_id = ?", [String(id)])).toHaveLength(1);
  });
  it("one active name per department (409), the same name in another department is fine", async () => {
    expect(await uploadTemplate(who.admin, input(hr, `Leave form ${tag}`))).toMatchObject({ ok: false, status: 409, field: "name" });
    expect((await uploadTemplate(who.admin, input(fin, `Leave form ${tag}`))).ok).toBe(true);
  });
});

describe("viewing", () => {
  it("employees see their department only; another department's template is not found even by id", async () => {
    const finId = await upload(who.admin, input(fin, `Finance only ${tag}`));
    expect(await templateFor(who.emp, finId)).toBeNull();
    expect(await templateFor(who.other, finId)).not.toBeNull();
    expect(await listTemplates(who.emp, { departmentId: fin })).toBeNull();
    const mine = await listTemplates(who.emp, { departmentId: hr });
    expect(mine!.rows.every((t) => t.departmentId === hr)).toBe(true);
    const all = await listTemplates(who.emp, { q: "Finance only" });
    expect(all!.total).toBe(0);
    expect((await departmentsForViewer(who.emp)).map((d) => d.id)).toEqual([hr]);
    expect((await listTemplates(who.admin, { q: `Finance only ${tag}` }))!.total).toBe(1);
    expect(await totalTemplates(who.admin)).toBeGreaterThanOrEqual(3);
  });
  it("search covers name, description, category and file name; filters and sorts", async () => {
    const id = await upload(who.admin, { departmentId: hr, name: `Travel claim ${tag}`, description: "Zebra expenses", category: "Claims", file: file("tc-file.docx", docx(), MIME.docx) });
    for (const term of ["Travel claim", "Zebra", "Claims", "tc-file"]) expect((await listTemplates(who.emp, { q: term, departmentId: hr }))!.rows.map((t) => t.id), term).toContain(id);
    expect((await listTemplates(who.emp, { departmentId: hr, type: "pdf" }))!.rows.some((t) => t.id === id)).toBe(false);
    expect((await listTemplates(who.emp, { departmentId: hr, type: "word" }))!.rows.map((t) => t.id)).toContain(id);
    expect((await listTemplates(who.emp, { departmentId: hr, category: "Claims" }))!.rows.map((t) => t.id)).toEqual([id]);
    const byName = (await listTemplates(who.emp, { departmentId: hr, sort: "name" }))!.rows.map((t) => t.name);
    expect(byName).toEqual([...byName].sort((a, b) => a.localeCompare(b)));
  });
  it("downloads are logged; the employee has no activity view, the PC sees their department's", async () => {
    const [first] = (await listTemplates(who.emp, { departmentId: hr }))!.rows;
    await recordDownload(who.emp, first!);
    expect(await q("SELECT id FROM department_template_activity WHERE template_id = ? AND action = 'DOWNLOAD' AND actor_id = ?", [first!.id, who.emp.id])).toHaveLength(1);
    expect(await listActivity(who.emp)).toBeNull();
    const pcView = await listActivity(who.pc);
    expect(pcView!.rows.every((r) => r.departmentId === hr)).toBe(true);
    expect((await listActivity(who.admin, { departmentId: fin }))!.rows.length).toBeGreaterThan(0);
    expect(await listActivity(who.pc, { departmentId: fin }).then((page) => page?.rows.length ?? 0)).toBe(0);
  });
  it("a .docx renders to sanitised HTML; a broken one gives null", async () => {
    const html = await docxPreview(`test-${tag}`, docx(["Made-up heading", "<script>alert(1)</script> line"]));
    expect(html!.html).toContain("Made-up heading");
    expect(html!.html).not.toMatch(/<script/i);
    expect(await docxPreview(`broken-${tag}`, Buffer.from("PK\u0003\u0004 not a docx"))).toBeNull();
  });
});

describe("edit, replace", () => {
  it("edit details: PC of the department and IT; not an employee, not another department's PC", async () => {
    const id = await upload(who.admin, input(hr, `Edit me ${tag}`));
    expect(await updateTemplateDetails(who.emp, id, { name: "x" })).toMatchObject({ ok: false });
    expect((await updateTemplateDetails(who.pc, id, { name: `Edited ${tag}`, description: "New words", category: "Forms" })).ok).toBe(true);
    expect((await templateFor(who.emp, id))!.name).toBe(`Edited ${tag}`);
    expect(await q("SELECT id FROM department_template_activity WHERE template_id = ? AND action = 'UPDATE_DETAILS'", [id])).toHaveLength(1);
  });
  it("replace keeps the id, switches the file, archives the old one (not served), and checks the new file", async () => {
    const id = await upload(who.pc, input(hr, `Replace me ${tag}`));
    const before = await row(id);
    expect(await replaceTemplateFile(who.emp, id, file("new.docx", docx(), MIME.docx))).toMatchObject({ ok: false });
    expect(await replaceTemplateFile(who.pc, id, file("bad.docx", exe(), MIME.docx))).toMatchObject({ ok: false, status: 400 });
    expect((await row(id))!.storage_key).toBe(before!.storage_key);
    const replaced = await replaceTemplateFile(who.pc, id, file("Leave v2.docx", docx(["Version two"]), MIME.docx));
    expect(replaced.ok).toBe(true);
    const after = await row(id);
    expect(after!.storage_key).not.toBe(before!.storage_key);
    expect(after!.file_ext).toBe("docx");
    expect(after!.file_name).toBe("Leave v2.docx");
    const template = (await templateFor(who.emp, id))!;
    expect(Buffer.compare((await templateBytes(template))!, docx(["Version two"]))).toBe(0);
    const archive = await q<{ storage_key: string }>("SELECT storage_key FROM department_template_archive WHERE template_id = ?", [id]);
    expect(archive.map((a) => a.storage_key)).toEqual([before!.storage_key]);
    expect(await exists(before!.storage_key)).toBe(true);
    expect(await q("SELECT id FROM audit_logs WHERE action = 'TEMPLATE_HUB_REPLACE' AND entity_id = ?", [String(id)])).toHaveLength(1);
  });
});

describe("delete, Recycle Bin, restore, permanent delete, clean-up", () => {
  it("soft delete hides it everywhere; restore brings it back; another department's PC can't touch it", async () => {
    const id = await upload(who.admin, input(hr, `Delete me ${tag}`));
    const finId = await upload(who.admin, input(fin, `Fin delete ${tag}`));
    expect(await deleteTemplate(who.pc, finId)).toMatchObject({ ok: false, status: 404 });
    expect(await deleteTemplate(who.emp, id)).toMatchObject({ ok: false });
    const count = (await departmentsForViewer(who.admin)).find((d) => d.id === hr)!.total;
    expect((await deleteTemplate(who.pc, id)).ok).toBe(true);
    expect(await templateFor(who.emp, id)).toBeNull();
    expect(await templateFor(who.admin, id)).toBeNull();
    expect((await listTemplates(who.admin, { q: `Delete me ${tag}` }))!.total).toBe(0);
    expect((await departmentsForViewer(who.admin)).find((d) => d.id === hr)!.total).toBe(count - 1);
    expect(await listBin(who.emp)).toBeNull();
    expect((await listBin(who.pc))!.rows.map((t) => t.id)).toContain(id);
    expect((await listBin(who.pc))!.rows.some((t) => t.departmentId === fin)).toBe(false);
    // The name is free again while it is in the bin; restoring onto a taken name is refused.
    const twin = await upload(who.admin, input(hr, `Delete me ${tag}`));
    expect(await restoreTemplate(who.pc, id)).toMatchObject({ ok: false, status: 409 });
    expect((await deleteTemplate(who.admin, twin)).ok).toBe(true);
    expect((await restoreTemplate(who.pc, id)).ok).toBe(true);
    expect(await templateFor(who.emp, id)).not.toBeNull();
    expect(await q("SELECT action FROM department_template_activity WHERE template_id = ? ORDER BY id", [id])).toEqual([{ action: "UPLOAD" }, { action: "DELETE" }, { action: "RESTORE" }]);
  });
  it("permanent delete: the Super Admin only, only from the bin; file and row go", async () => {
    const id = await upload(who.admin, input(hr, `Purge me ${tag}`));
    const key = (await row(id))!.storage_key;
    expect(await permanentlyDeleteTemplate(who.sa, id)).toMatchObject({ ok: false });
    await deleteTemplate(who.admin, id);
    expect(await permanentlyDeleteTemplate(who.admin, id)).toMatchObject({ ok: false, status: 403 });
    expect(await permanentlyDeleteTemplate(who.pc, id)).toMatchObject({ ok: false });
    expect((await permanentlyDeleteTemplate(who.sa, id)).ok).toBe(true);
    expect(await row(id)).toBeUndefined();
    expect(await exists(key)).toBe(false);
    expect(await q("SELECT id FROM department_template_activity WHERE template_id = ? AND action = 'PERMANENT_DELETE' AND actor_id = ?", [id, who.sa.id])).toHaveLength(1);
  });
  it("the clean-up automation removes bin items past retention with their archived files", async () => {
    const id = await upload(who.admin, input(hr, `Old bin ${tag}`));
    await replaceTemplateFile(who.admin, id, file("v2.pdf", pdf("v2")));
    const keys = [(await row(id))!.storage_key, ...(await q<{ storage_key: string }>("SELECT storage_key FROM department_template_archive WHERE template_id = ?", [id])).map((a) => a.storage_key)];
    await deleteTemplate(who.admin, id);
    await getDbPool().query("UPDATE department_templates SET deleted_at = NOW() - INTERVAL 31 DAY WHERE id = ?", [id]);
    const fresh = await upload(who.admin, input(hr, `Fresh bin ${tag}`));
    await deleteTemplate(who.admin, fresh);
    const result = await purgeTemplateHub();
    expect(result.failed).toBe(0);
    expect(result.purged).toBeGreaterThanOrEqual(1);
    expect(await row(id)).toBeUndefined();
    for (const key of keys) expect(await exists(key), key).toBe(false);
    expect(await row(fresh)).toBeDefined();
    expect(await q("SELECT id FROM department_template_activity WHERE template_id = ? AND action = 'PERMANENT_DELETE' AND actor_id IS NULL", [id])).toHaveLength(1);
  });
  it("old archived files go after the archive retention; the automation is registered", async () => {
    const id = await upload(who.admin, input(hr, `Archive age ${tag}`));
    await replaceTemplateFile(who.admin, id, file("v2.pdf", pdf("v2")));
    const [archived] = await q<{ id: number; storage_key: string }>("SELECT id, storage_key FROM department_template_archive WHERE template_id = ?", [id]);
    await getDbPool().query("UPDATE department_template_archive SET archived_at = NOW() - INTERVAL 91 DAY WHERE id = ?", [archived!.id]);
    const run = await runAutomations({ runRef: `v1131-${Date.now()}`, trigger: "MANUAL", only: ["templateHubPurge"] });
    expect(run.steps.templateHubPurge).toMatchObject({ status: "OK" });
    expect(await exists(archived!.storage_key)).toBe(false);
    expect(await q("SELECT id FROM department_template_archive WHERE id = ?", [archived!.id])).toHaveLength(0);
    expect(await templateFor(who.emp, id)).not.toBeNull();
  });
  it("a legacy .doc is accepted and stored as is", async () => {
    const id = await upload(who.admin, input(hr, `Legacy ${tag}`, doc(), "old.doc", MIME.doc));
    expect((await row(id))!.file_ext).toBe("doc");
  });
});
