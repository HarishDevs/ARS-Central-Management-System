import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createUser } from "./helpers";
import { actorFor, type AssetActor } from "@/server/assets/context";
import { createAsset, updateAsset, type AssetInput } from "@/server/assets/register";
import { acknowledgeHandover, allocateAssets } from "@/server/assets/movements";
import { getAsset, listAssetEvents } from "@/lib/db/repositories/assets.repository";
import { handoversOf, viewableAsset } from "@/server/assets/profile";
import { addAssetDocuments, assetFileAllowed, assetFileVisible, listAssetDocuments } from "@/server/assets/documents";
import { assetDashboard } from "@/server/assets/dashboard";
import { prepareFiles } from "@/server/attachments/service";
import { findRecordFile, stageFiles } from "@/server/modules/files";
import type { RoleCode } from "@/types/auth";

// v1.128.0 (WORKER A1): registration, the secure profile rule and asset
// documents, through the services (the actions add only the session check).
const stamp = Date.now().toString(36).toUpperCase();
let laptopId: number;
let exec: AssetActor;
let admin: AssetActor;
let finance: AssetActor;
let employee: AssetActor;
let manager: AssetActor;
let hod: AssetActor;
let outsider: AssetActor;
let assetId: number;

async function person(name: string, roles: RoleCode[], managerId: number | null = null): Promise<AssetActor> {
  const id = await createUser({ name, roles: ["USER", ...roles], managerId });
  return actorFor({ id, name, roles: ["USER", ...roles] });
}
const laptop = (extra: Partial<AssetInput> = {}): AssetInput => ({ categoryId: String(laptopId), name: `Latitude ${stamp}`, specs: { cpu: "i5-1345U", ram_gb: "16", storage: "512 GB SSD" }, ...extra });
async function staged(name: string, type: "pdf" | "png") {
  const bytes = type === "pdf" ? `%PDF-1.4\n${name}\n%%EOF` : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const prepared = await prepareFiles([new File([bytes], name, { type: type === "pdf" ? "application/pdf" : "image/png" })]);
  if (!prepared.ok) throw new Error(prepared.message);
  return stageFiles(prepared.files);
}

beforeAll(async () => {
  const [rows] = await getDbPool().query<(RowDataPacket & { id: number })[]>("SELECT id FROM asset_categories WHERE code = 'LAPTOP'");
  laptopId = rows[0]!.id;
  exec = await person("A1 IT Exec", ["ASSET_IT_EXEC"]);
  admin = await person("A1 IT Admin", ["ASSET_IT_ADMIN"]);
  finance = await person("A1 Finance", ["ASSET_FINANCE"]);
  hod = await person("A1 HOD", []);
  manager = await person("A1 Manager", [], hod.id);
  employee = await person("A1 Employee", [], manager.id);
  outsider = await person("A1 Outsider", []);
  // The reporting tree is read when the actor is made: make the managers again now their team exists.
  hod = await actorFor({ id: hod.id, name: hod.name, roles: hod.roles });
  manager = await actorFor({ id: manager.id, name: manager.name, roles: manager.roles });
});

afterAll(async () => {
  await getDbPool().end();
});

describe("registration", () => {
  it("saves a draft (no Asset ID), then submits it: ARS-LAP-nnnnn and a 22-character QR token", async () => {
    const draft = await createAsset(laptop({ serialNo: `SN-${stamp}-1` }), exec, { submit: false });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.value.assetTag).toBeNull();
    assetId = draft.value.id;
    const before = await getAsset(assetId);
    expect(before?.isDraft).toBe(true);
    expect(before?.qrToken).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const submitted = await updateAsset(assetId, laptop({ serialNo: `SN-${stamp}-1`, initialStatus: "AVAILABLE" }), before!.rowVersion, exec, { submit: true });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    expect(submitted.value.assetTag).toMatch(/^ARS-LAP-\d{5}$/);
    const after = await getAsset(assetId);
    expect(after?.isDraft).toBe(false);
    expect(after?.status).toBe("AVAILABLE");
    expect(after?.qrToken).toBe(before?.qrToken); // never changes
    const events = await listAssetEvents(assetId);
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining(["DRAFT_SAVED", "REGISTERED"]));
  });

  it("refuses a duplicate serial number in the same category (spaces, dashes and case ignored)", async () => {
    const duplicate = await createAsset(laptop({ serialNo: `sn ${stamp.toLowerCase()} 1` }), exec, { submit: true });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) return;
    expect(duplicate.fieldErrors?.serialNo).toMatch(/already registered/);
  });

  it("refuses submitting without the category's required specifications", async () => {
    const missing = await createAsset({ categoryId: String(laptopId), name: `No specs ${stamp}` }, exec, { submit: true });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(Object.keys(missing.fieldErrors ?? {})).toEqual(expect.arrayContaining(["spec_cpu", "spec_ram_gb", "spec_storage"]));
  });

  it("ignores financial fields an IT Executive sends; an IT Admin's are stored", async () => {
    const byExec = await createAsset(laptop({ serialNo: `SN-${stamp}-2`, purchaseCost: "99999", capitalizedCost: "99999", residualValue: "5", openingAccumulatedDep: "100", openingAsOf: "2026-01-01" }), exec, { submit: true });
    expect(byExec.ok).toBe(true);
    if (!byExec.ok) return;
    const stored = await getAsset(byExec.value.id);
    expect(stored?.purchaseCost).toBeNull();
    expect(stored?.capitalizedCost).toBeNull();
    expect(stored?.openingAccumulatedDep).toBe("0.00");

    const byAdmin = await createAsset(laptop({ serialNo: `SN-${stamp}-3`, purchaseCost: "85000", purchaseDate: "2026-11-01" }), admin, { submit: true });
    expect(byAdmin.ok).toBe(true);
    if (!byAdmin.ok) return;
    expect((await getAsset(byAdmin.value.id))?.purchaseCost).toBe("85000.00");

    // An IT Executive editing an asset can't change its money either.
    const current = (await getAsset(byAdmin.value.id))!;
    const edited = await updateAsset(byAdmin.value.id, laptop({ serialNo: `SN-${stamp}-3`, purchaseCost: "1", purchaseDate: "2026-11-01" }), current.rowVersion, exec);
    expect(edited.ok).toBe(true);
    expect((await getAsset(byAdmin.value.id))?.purchaseCost).toBe("85000.00");
  });

  it("refuses a stale edit (someone saved first)", async () => {
    const current = (await getAsset(assetId))!;
    const stale = await updateAsset(assetId, laptop({ serialNo: `SN-${stamp}-1`, description: "stale" }), current.rowVersion - 1, exec);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe("CONFLICT");
  });

  it("refuses registration to someone without an asset role", async () => {
    const refused = await createAsset(laptop({ serialNo: `SN-${stamp}-9` }), employee, { submit: false });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe("FORBIDDEN");
  });
});

describe("profile visibility", () => {
  beforeAll(async () => {
    const allocated = await allocateAssets({ assetIds: [assetId], userId: employee.id }, admin);
    if (!allocated.ok) throw new Error(allocated.message);
    // Give the asset a cost so the financial redaction can be seen.
    await getDbPool().query("UPDATE assets SET purchase_cost = 70000, capitalized_cost = 70000, hostname = 'LAP-A1' WHERE id = ?", [assetId]);
  });

  it("the holder sees their own asset, without money, network or purchase paperwork", async () => {
    const seen = await viewableAsset(assetId, employee);
    expect(seen?.id).toBe(assetId);
    expect(seen?.purchaseCost).toBeNull();
    expect(seen?.bookValue).toBeNull();
    expect(seen?.hostname).toBeNull();
    expect(seen?.invoiceNo).toBeNull();
  });

  it("another employee can't see it at all", async () => {
    expect(await viewableAsset(assetId, outsider)).toBeNull();
  });

  it("the manager and the HOD above them (grand-reportee) see it", async () => {
    expect((await viewableAsset(assetId, manager))?.id).toBe(assetId);
    expect((await viewableAsset(assetId, hod))?.id).toBe(assetId);
  });

  it("IT Executive sees network details but no money; IT Admin and Finance see money", async () => {
    const forExec = await viewableAsset(assetId, exec);
    expect(forExec?.purchaseCost).toBeNull();
    expect(forExec?.accumulatedDep).toBeNull();
    expect(forExec?.hostname).toBe("LAP-A1");
    expect((await viewableAsset(assetId, admin))?.purchaseCost).toBe("70000.00");
    const forFinance = await viewableAsset(assetId, finance);
    expect(forFinance?.purchaseCost).toBe("70000.00");
    expect(forFinance?.hostname).toBeNull();
  });

  it("a missing or deleted asset is simply not found", async () => {
    expect(await viewableAsset(999_999_999, admin)).toBeNull();
  });

  it("the employee sees the handover waiting and acknowledges it; nobody else can", async () => {
    const pending = await handoversOf(employee.id, { pendingOnly: true });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.assets.map((asset) => asset.id)).toEqual([assetId]);
    const byOther = await acknowledgeHandover(pending[0]!.id, null, outsider);
    expect(byOther.ok).toBe(false);
    if (!byOther.ok) expect(byOther.code).toBe("NOT_FOUND");
    const acknowledged = await acknowledgeHandover(pending[0]!.id, "All good", employee);
    expect(acknowledged.ok).toBe(true);
    expect(await handoversOf(employee.id, { pendingOnly: true })).toHaveLength(0);
    expect((await listAssetEvents(assetId)).some((event) => event.type === "ACKNOWLEDGED")).toBe(true);
  });
});

describe("documents", () => {
  let invoiceId: number;
  let photoId: number;

  it("an IT Executive adds an invoice and a photo; each is written to the history", async () => {
    const invoice = await addAssetDocuments(assetId, "INVOICE", await staged("invoice-a1.pdf", "pdf"), exec);
    expect(invoice.ok).toBe(true);
    const photo = await addAssetDocuments(assetId, "IMAGE", await staged("photo-a1.png", "png"), exec);
    expect(photo.ok).toBe(true);
    const events = (await listAssetEvents(assetId)).filter((event) => event.type === "DOCUMENT_ADDED");
    expect(events).toHaveLength(2);
    const all = await listAssetDocuments(assetId, admin);
    invoiceId = all.files.find((file) => file.purpose === "INVOICE")!.id;
    photoId = all.files.find((file) => file.purpose === "IMAGE")!.id;
  });

  it("refuses a PDF as a photo, an unknown kind, and anyone without the register right", async () => {
    const notImage = await addAssetDocuments(assetId, "IMAGE", await staged("not-a-photo.pdf", "pdf"), exec);
    expect(notImage.ok).toBe(false);
    const badKind = await addAssetDocuments(assetId, "PAYSLIP", await staged("x.pdf", "pdf"), exec);
    expect(badKind.ok).toBe(false);
    const byEmployee = await addAssetDocuments(assetId, "OTHER", await staged("y.pdf", "pdf"), employee);
    expect(byEmployee.ok).toBe(false);
    if (!byEmployee.ok) expect(byEmployee.code).toBe("FORBIDDEN");
  });

  it("invoices are listed and opened only for financial viewers", async () => {
    const forExec = await listAssetDocuments(assetId, exec);
    expect(forExec.files.map((file) => file.purpose)).toEqual(["IMAGE"]);
    expect(forExec.withheld).toBe(1);
    expect((await listAssetDocuments(assetId, finance)).files).toHaveLength(2);

    const invoice = (await findRecordFile(invoiceId))!;
    const photo = (await findRecordFile(photoId))!;
    expect(await assetFileVisible(invoice, admin)).toBe(true);
    expect(await assetFileVisible(invoice, exec)).toBe(false);
    expect(await assetFileVisible(invoice, employee)).toBe(false);
    expect(await assetFileVisible(photo, employee)).toBe(true); // the holder sees the photo of their asset
    expect(await assetFileVisible(photo, hod)).toBe(true);
    expect(await assetFileVisible(photo, outsider)).toBe(false);
    expect(assetFileAllowed(outsider, { custodianUserId: employee.id }, { purpose: "IMAGE" })).toBe(false);
  });
});

describe("dashboard", () => {
  it("counts from the database; money only for financial viewers", async () => {
    const forAdmin = await assetDashboard(admin);
    expect(forAdmin.total).toBeGreaterThanOrEqual(3);
    expect(forAdmin.byStatus.ALLOCATED).toBeGreaterThanOrEqual(1);
    expect(forAdmin.finance).not.toBeNull();
    expect(Number(forAdmin.finance!.purchaseValue)).toBeGreaterThanOrEqual(155000);
    expect(forAdmin.months).toHaveLength(12);
    const forExec = await assetDashboard(exec);
    expect(forExec.finance).toBeNull();
    expect(forExec.total).toBe(forAdmin.total);
  });
});
