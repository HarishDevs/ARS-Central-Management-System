import { beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { actorFor, type AssetActor } from "@/server/assets/context";
import { createAsset } from "@/server/assets/register";
import { allocateAssets, inspectAsset } from "@/server/assets/movements";
import { deleteMaster, listCategoriesAdmin, saveCategory, saveLocation, setMasterActive } from "@/server/assets/masters";
import { listVendors, saveVendor, getVendor } from "@/server/assets/vendors";
import { closeMaintenance, getMaintenance, listMaintenance, openMaintenance, startRepair } from "@/server/assets/maintenance";
import { addContractAssets, listContracts, saveContract } from "@/server/assets/contracts";
import { assignSeat, getLicence, listLicences, releaseSeat, saveLicence } from "@/server/assets/licences";
import { saveAssetSettings, settingsAsText } from "@/server/assets/settings";
import { getAssetSettings } from "@/server/assets/core";
import { previewImport, readImportFile, reverseBatch, runImport, getBatchSummary, type ImportFile } from "@/server/assets/import";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import type { CategoryForm } from "@/features/assets/ops/rules";
import type { RoleCode } from "@/types/auth";
import { createUser } from "./helpers";

// v1.128.0 (worker B): IT Assets operations on real MySQL: masters, vendors,
// maintenance (with the CMS ticket link), contracts, licences, settings and
// the Excel import centre, including the permission leaks.

const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const people: Record<string, AssetActor> = {};
let categoryId = 0;
let prefix = "";
let catCode = "";
let n = 0;
const uniq = () => `${Date.now().toString(36).toUpperCase().slice(-4)}${(n += 1)}`;

async function person(name: string, roles: RoleCode[], managerId: number | null = null): Promise<AssetActor> {
  const id = await createUser({ name, roles, managerId });
  return actorFor({ id, name, roles });
}

const category = (over: Partial<CategoryForm> = {}): CategoryForm => ({
  code: `TC${uniq()}`,
  name: `Test category ${uniq()}`,
  idPrefix: `T${uniq()}`.slice(0, 8),
  isAccessory: false,
  isConsumable: false,
  specFields: "[]",
  depMethod: "NONE",
  usefulLifeMonths: "36",
  wdvRatePercent: "",
  residualPercent: "5",
  proRata: "MONTH",
  capitaliseMin: "0",
  lowStockLevel: "",
  ...over,
});

async function newAsset(name = "Test asset", serialNo?: string): Promise<number> {
  const made = await createAsset({ categoryId: String(categoryId), name, initialStatus: "AVAILABLE", ...(serialNo ? { serialNo } : {}) }, people.admin!, { submit: true });
  if (!made.ok) throw new Error(made.message + JSON.stringify(made.fieldErrors));
  return made.value.id;
}
const statusOf = async (id: number) => (await q<{ status: string }>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status;

beforeAll(async () => {
  people.admin = await person("B IT Admin", ["USER", "ASSET_IT_ADMIN"]);
  people.exec = await person("B IT Exec", ["USER", "ASSET_IT_EXEC"]);
  people.finance = await person("B Finance", ["USER", "ASSET_FINANCE"]);
  people.employee = await person("B Employee", ["USER"]);
  people.other = await person("B Other", ["USER"]);
  const made = await saveCategory(null, category(), people.admin);
  if (!made.ok) throw new Error(made.message);
  categoryId = made.value.id;
  const [row] = await q<{ id_prefix: string; code: string }>("SELECT id_prefix, code FROM asset_categories WHERE id = ?", [categoryId]);
  prefix = row!.id_prefix;
  catCode = row!.code;
});

describe("masters", () => {
  it("validates a category with text rules (prefix, WDV rate, money)", async () => {
    const bad = await saveCategory(null, category({ idPrefix: "x", depMethod: "WDV", wdvRatePercent: "", capitaliseMin: "12.345", residualPercent: "100" }), people.admin!);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors ?? {})).toEqual(expect.arrayContaining(["idPrefix", "wdvRatePercent", "capitaliseMin", "residualPercent"]));
    const specs = await saveCategory(null, category({ specFields: JSON.stringify([{ key: "cpu", label: "CPU", type: "TEXT", required: true }, { key: "cpu", label: "Again", type: "TEXT" }]) }), people.admin!);
    expect(specs.ok).toBe(false);
  });

  it("refuses a duplicate prefix and locks the prefix once an asset uses it", async () => {
    const duplicate = await saveCategory(null, category({ idPrefix: prefix }), people.admin!);
    expect(duplicate.ok).toBe(false);
    await newAsset("Prefix lock asset");
    const current = (await listCategoriesAdmin()).find((item) => item.id === categoryId)!;
    const form = category({ code: current.code, name: current.name, idPrefix: "ZZNEW1" });
    const changed = await saveCategory(categoryId, form, people.admin!);
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.fieldErrors?.idPrefix).toMatch(/can't change/);
    const same = await saveCategory(categoryId, { ...form, idPrefix: prefix, name: "Renamed category" }, people.admin!);
    expect(same.ok).toBe(true);
    const [audit] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ASSET_MASTER_CATEGORY_UPDATED' AND entity_id = ?", [String(categoryId)]);
    expect(Number(audit!.n)).toBeGreaterThan(0);
  });

  it("deactivates a used master instead of deleting it", async () => {
    const removed = await deleteMaster("category", categoryId, people.admin!);
    expect(removed.ok).toBe(false);
    const off = await setMasterActive("category", categoryId, false, people.admin!);
    expect(off.ok).toBe(true);
    expect((await setMasterActive("category", categoryId, true, people.admin!)).ok).toBe(true);
  });

  it("refuses a location loop", async () => {
    const a = await saveLocation(null, { code: `LA${uniq()}`, name: "Plant A", kind: "PLANT", parentId: null, address: "" }, people.admin!);
    if (!a.ok) throw new Error(a.message);
    const b = await saveLocation(null, { code: `LB${uniq()}`, name: "Building B", kind: "BUILDING", parentId: a.value.id, address: "" }, people.admin!);
    if (!b.ok) throw new Error(b.message);
    const loop = await saveLocation(a.value.id, { code: `LA${uniq()}`, name: "Plant A", kind: "PLANT", parentId: b.value.id, address: "" }, people.admin!);
    expect(loop.ok).toBe(false);
    if (!loop.ok) expect(loop.fieldErrors?.parentId).toBeTruthy();
  });

  it("an IT Executive can't change masters (the service refuses)", async () => {
    expect((await saveCategory(null, category(), people.exec!)).ok).toBe(false);
    expect((await saveLocation(null, { code: `LX${uniq()}`, name: "Nope", kind: "OFFICE", parentId: null, address: "" }, people.exec!)).ok).toBe(false);
  });
});

describe("vendors", () => {
  it("checks the GSTIN and keeps vendors from people without the register view", async () => {
    const bad = await saveVendor(null, { code: `V${uniq()}`, name: "Bad GST", services: ["REPAIR"], contactName: "", email: "", phone: "", gstin: "12345", address: "", notes: "", active: true }, people.admin!);
    expect(bad.ok).toBe(false);
    const good = await saveVendor(null, { code: `V${uniq()}`, name: "Good Vendor", services: ["REPAIR", "AMC"], contactName: "R", email: "a@b.com", phone: "+91 98765 43210", gstin: "27AAPFU0939F1ZV", address: "", notes: "", active: true }, people.admin!);
    expect(good.ok).toBe(true);
    expect((await listVendors(people.admin!)).length).toBeGreaterThan(0);
    expect(await listVendors(people.employee!)).toEqual([]);
    if (good.ok) expect(await getVendor(good.value.id, people.employee!)).toBeNull();
    expect((await saveVendor(null, { code: `V${uniq()}`, name: "Exec", services: ["SUPPLY"], contactName: "", email: "", phone: "", gstin: "", address: "", notes: "", active: true }, people.exec!)).ok).toBe(false);
  });
});

describe("maintenance", () => {
  it("open -> start -> close moves the asset through repair and inspection; the allocation stays open", async () => {
    const assetId = await newAsset("Repair laptop");
    const allocated = await allocateAssets({ assetIds: [assetId], userId: people.employee!.id }, people.admin!);
    if (!allocated.ok) throw new Error(allocated.message);
    const opened = await openMaintenance({ assetId, kind: "REPAIR", complaint: "Screen flickers badly" }, people.exec!);
    if (!opened.ok) throw new Error(opened.message);
    expect(await statusOf(assetId)).toBe("ALLOCATED");
    expect((await startRepair(opened.value.id, people.exec!)).ok).toBe(true);
    expect(await statusOf(assetId)).toBe("UNDER_REPAIR");
    const [alloc] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [assetId]);
    expect(Number(alloc!.n)).toBe(1);
    const [record] = await q<{ status: string; status_before: string }>("SELECT status, status_before FROM asset_maintenance WHERE id = ?", [opened.value.id]);
    expect(record).toMatchObject({ status: "IN_PROGRESS", status_before: "ALLOCATED" });
    const closed = await closeMaintenance(opened.value.id, { resolution: "Replaced the display cable", cost: "2500.50", downtimeHours: "6" }, people.exec!);
    expect(closed.ok).toBe(true);
    expect(await statusOf(assetId)).toBe("UNDER_INSPECTION");
    // IT Exec has no view_financial: the cost was not written.
    const [cost] = await q<{ cost: string }>("SELECT cost FROM asset_maintenance WHERE id = ?", [opened.value.id]);
    expect(cost!.cost).toBe("0.00");
    const passed = await inspectAsset({ assetId, result: "PASS", condition: "GOOD" }, people.exec!);
    expect(passed.ok).toBe(true);
    expect(await statusOf(assetId)).toBe("ALLOCATED");
    const events = await q<{ event_type: string }>("SELECT event_type FROM asset_events WHERE asset_id = ? ORDER BY id", [assetId]);
    expect(events.map((event) => event.event_type)).toEqual(expect.arrayContaining(["MAINTENANCE_OPENED", "REPAIR_START", "MAINTENANCE_CLOSED", "REPAIR_CLOSE", "INSPECT_PASS"]));
  });

  it("sendForRepair at opening, cost kept for IT Admin, hidden from IT Exec", async () => {
    const assetId = await newAsset("Direct repair");
    const opened = await openMaintenance({ assetId, complaint: "Will not power on", sendForRepair: true }, people.admin!);
    if (!opened.ok) throw new Error(opened.message);
    expect(await statusOf(assetId)).toBe("UNDER_REPAIR");
    expect((await closeMaintenance(opened.value.id, { resolution: "New PSU", cost: "1,200.00" }, people.admin!)).ok).toBe(true);
    expect((await getMaintenance(opened.value.id, people.admin!))?.cost).toBe("1200.00");
    expect((await getMaintenance(opened.value.id, people.exec!))?.cost).toBeNull();
    expect((await listMaintenance({ state: "all" }, people.exec!)).every((row) => row.cost === null)).toBe(true);
  });

  it("overdue: an open record past its due date is listed as overdue", async () => {
    const assetId = await newAsset("Overdue asset");
    const backwards = await openMaintenance({ assetId, complaint: "Dates the wrong way", scheduledOn: "2026-02-10", dueOn: "2026-02-01" }, people.exec!);
    expect(backwards.ok).toBe(false);
    const late = await openMaintenance({ assetId, kind: "PREVENTIVE", complaint: "Quarterly service", dueOn: "2026-01-05" }, people.exec!);
    if (!late.ok) throw new Error(late.message);
    const overdue = await listMaintenance({ state: "overdue" }, people.exec!);
    expect(overdue.find((row) => row.id === late.value.id)?.overdue).toBe(true);
    expect((await listMaintenance({ state: "open", kind: "PREVENTIVE" }, people.exec!)).some((row) => row.id === late.value.id)).toBe(true);
  });

  it("an employee reports a problem only on their own asset; the status doesn't change; IT is told", async () => {
    const assetId = await newAsset("Employee laptop");
    const allocated = await allocateAssets({ assetIds: [assetId], userId: people.employee!.id }, people.admin!);
    if (!allocated.ok) throw new Error(allocated.message);
    const reported = await openMaintenance({ assetId, complaint: "Keyboard keys stuck", sendForRepair: true, kind: "UPGRADE" }, people.employee!);
    if (!reported.ok) throw new Error(reported.message);
    expect(await statusOf(assetId)).toBe("ALLOCATED");
    const [row] = await q<{ kind: string; status: string }>("SELECT kind, status FROM asset_maintenance WHERE id = ?", [reported.value.id]);
    expect(row).toMatchObject({ kind: "REPAIR", status: "OPEN" });
    const [told] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'ASSET_REPAIR'", [people.admin!.id]);
    expect(Number(told!.n)).toBeGreaterThan(0);
    // Someone else's asset: plain not found.
    const stranger = await openMaintenance({ assetId, complaint: "Not mine at all" }, people.other!);
    expect(stranger.ok).toBe(false);
    if (!stranger.ok) expect(stranger.code).toBe("NOT_FOUND");
    // Reporter sees their own report; another employee doesn't.
    expect(await getMaintenance(reported.value.id, people.employee!)).not.toBeNull();
    expect(await getMaintenance(reported.value.id, people.other!)).toBeNull();
    expect((await listMaintenance({ state: "all" }, people.other!)).length).toBe(0);
    // An employee can't start or close.
    expect((await startRepair(reported.value.id, people.employee!)).ok).toBe(false);
  });

  it("links a CMS ticket when a ticket form is set, and records a failure without losing the record", async () => {
    const itAdmin = { id: people.admin!.id, name: "B IT Admin", roles: ["USER", "IT_ADMIN"] };
    await getDbPool().query("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE code = 'IT_ADMIN'", [people.admin!.id]);
    const makeType = async (withCoordinator: boolean) => {
      const created = await createModuleType("TICKET", { code: `TKT_${uniq()}`, name: `Asset repair ${uniq()}` }, itAdmin);
      if (!created.ok) throw new Error(created.message);
      const typeId = created.value.id;
      const saved = await saveTypeDraft("TICKET", typeId, { name: "Asset repair", form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: false } }, itAdmin);
      if (!saved.ok) throw new Error(saved.message);
      const published = await publishTypeDraft("TICKET", typeId, itAdmin);
      if (!published.ok) throw new Error(published.message);
      const [category] = await q<{ id: number }>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
      const connection = await getDbPool().getConnection();
      try {
        await saveTicketFormSetup(typeId, category!.id, withCoordinator ? [people.exec!.id] : [], itAdmin.id, connection);
      } finally {
        connection.release();
      }
      return typeId;
    };
    const goodType = await makeType(true);
    const current = settingsAsText(await getAssetSettings());
    expect((await saveAssetSettings({ ...current, maintenanceTicketTypeId: String(goodType) }, people.admin!)).ok).toBe(true);
    const assetId = await newAsset("Ticketed asset");
    const opened = await openMaintenance({ assetId, complaint: "Fan noise needs a look" }, people.exec!);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.value.ticket?.ticketNo).toBeTruthy();
    const [linked] = await q<{ ticket_id: number | null }>("SELECT ticket_id FROM asset_maintenance WHERE id = ?", [opened.value.id]);
    expect(linked!.ticket_id).toBe(opened.value.ticket!.id);
    const [ticket] = await q<{ description: string }>("SELECT description FROM tickets WHERE id = ?", [linked!.ticket_id]);
    expect(ticket!.description).toContain((await q<{ asset_tag: string }>("SELECT asset_tag FROM assets WHERE id = ?", [assetId]))[0]!.asset_tag);
    expect((await getMaintenance(opened.value.id, people.exec!))?.ticketStatus).toBe("NEW");

    // No coordinator: the ticket can't be raised; the record still exists and the failure is in the history.
    const badType = await makeType(false);
    expect((await saveAssetSettings({ ...current, maintenanceTicketTypeId: String(badType) }, people.admin!)).ok).toBe(true);
    const second = await openMaintenance({ assetId, complaint: "Battery swelling noticed" }, people.exec!);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.ticket).toBeNull();
      expect(second.value.ticketProblem).toBeTruthy();
      expect(second.message).toMatch(/couldn't be raised/);
      const [failed] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'MAINTENANCE_TICKET_FAILED'", [assetId]);
      expect(Number(failed!.n)).toBe(1);
    }
    expect((await saveAssetSettings({ ...current, maintenanceTicketTypeId: "" }, people.admin!)).ok).toBe(true);
  });
});

describe("contracts and licences", () => {
  it("contract costs are financial; covered assets get history", async () => {
    const vendor = await saveVendor(null, { code: `AMC${uniq()}`, name: "AMC Co", services: ["AMC"], contactName: "", email: "", phone: "", gstin: "", address: "", notes: "", active: true }, people.admin!);
    if (!vendor.ok) throw new Error(vendor.message);
    const contract = await saveContract(null, { contractNo: `C-${uniq()}`, kind: "AMC", vendorId: vendor.value.id, startDate: "2026-01-01", endDate: "2027-12-31", cost: "50000", coverage: "Parts and labour", visitsPerYear: "4", active: true }, people.admin!);
    if (!contract.ok) throw new Error(contract.message);
    const assetId = await newAsset("AMC asset");
    const [tag] = await q<{ asset_tag: string }>("SELECT asset_tag FROM assets WHERE id = ?", [assetId]);
    expect((await addContractAssets(contract.value.id, `${tag!.asset_tag}`, people.exec!)).ok).toBe(true);
    expect((await addContractAssets(contract.value.id, "NOPE-1", people.exec!)).ok).toBe(false);
    const asAdmin = (await listContracts(people.admin!)).find((row) => row.id === contract.value.id);
    const asExec = (await listContracts(people.exec!)).find((row) => row.id === contract.value.id);
    expect(asAdmin?.cost).toBe("50000.00");
    expect(asExec?.cost).toBeNull();
    expect(asExec?.assetCount).toBe(1);
    const [covered] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'CONTRACT_COVERED'", [assetId]);
    expect(Number(covered!.n)).toBe(1);
  });

  it("two people taking the last seat at once: exactly one wins", async () => {
    const licence = await saveLicence(null, { kind: "LICENSE", name: "Race Office", publisher: "MS", vendorId: null, licenseType: "PER_USER", seats: "1", cost: "9999", billingCycle: "ANNUAL", startDate: "", renewalDate: "", autoRenew: false, ownerUserId: null, departmentId: null, notes: "", status: "ACTIVE" }, people.exec!);
    if (!licence.ok) throw new Error(licence.message);
    expect(licence.value.licenseNo).toMatch(/^LIC-\d{4}-\d{5}$/);
    const results = await Promise.all([assignSeat(licence.value.id, { userId: people.employee!.id }, people.exec!), assignSeat(licence.value.id, { userId: people.other!.id }, people.admin!)]);
    expect(results.filter((result) => result.ok).length).toBe(1);
    expect(results.filter((result) => !result.ok).length).toBe(1);
    const detail = await getLicence(licence.value.id, people.exec!);
    expect(detail?.used).toBe(1);
    // IT Exec saved it: no cost was written; and IT Exec never sees a cost.
    expect(detail?.cost).toBeNull();
    expect((await getLicence(licence.value.id, people.admin!))?.cost).toBe("0.00");
    const seat = detail!.seatsList[0]!;
    expect((await releaseSeat(seat.id, people.exec!)).ok).toBe(true);
    expect((await assignSeat(licence.value.id, { userId: people.other!.id }, people.exec!)).ok).toBe(true);
    // Not for employees; no licence keys in notes.
    expect((await listLicences(people.employee!)).rows).toEqual([]);
    const key = await saveLicence(null, { kind: "LICENSE", name: "Keyed", publisher: "", vendorId: null, licenseType: "PER_USER", seats: "1", cost: "", billingCycle: "ANNUAL", startDate: "", renewalDate: "", autoRenew: false, ownerUserId: null, departmentId: null, notes: "key ABCDE-12345-FGHIJ-67890-KLMNO", status: "ACTIVE" }, people.admin!);
    expect(key.ok).toBe(false);
  });
});

describe("settings", () => {
  it("validates every value and audits the change", async () => {
    const current = settingsAsText(await getAssetSettings());
    const bad = await saveAssetSettings({ ...current, idFormat: "NOPE", warrantyAlertDays: "0", maintenanceTicketTypeId: "999999" }, people.admin!);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors ?? {})).toEqual(expect.arrayContaining(["idFormat", "warrantyAlertDays"]));
    const notLive = await saveAssetSettings({ ...current, maintenanceTicketTypeId: "999999" }, people.admin!);
    expect(notLive.ok).toBe(false);
    const good = await saveAssetSettings({ ...current, warrantyAlertDays: "45" }, people.admin!);
    expect(good.ok).toBe(true);
    expect((await getAssetSettings()).warrantyAlertDays).toBe(45);
    const [audit] = await q<{ metadata_json: string }>("SELECT metadata_json FROM audit_logs WHERE action = 'ASSET_SETTINGS_UPDATED' ORDER BY id DESC LIMIT 1");
    expect(JSON.stringify(audit!.metadata_json)).toContain("45");
    expect((await saveAssetSettings(current, people.exec!)).ok).toBe(false);
    expect((await saveAssetSettings(current, people.finance!)).ok).toBe(false);
  });
});

describe("Excel import centre", () => {
  const csvFile = async (text: string, name = `assets-${uniq()}.csv`): Promise<ImportFile> => {
    const read = await readImportFile(new File([text], name, { type: "text/csv" }));
    if (!read.ok) throw new Error(read.message);
    return read.file;
  };
  let locationCode = "";
  let employeeLogin = "";
  beforeAll(async () => {
    locationCode = `LOC${uniq()}`;
    const made = await saveLocation(null, { code: locationCode, name: "Import plant", kind: "PLANT", parentId: null, address: "" }, people.admin!);
    if (!made.ok) throw new Error(made.message);
    employeeLogin = (await q<{ login_id: string }>("SELECT login_id FROM users WHERE id = ?", [people.employee!.id]))[0]!.login_id;
  });

  it("imports valid rows, reports invalid ones, flags unverified people and keeps Asset IDs", async () => {
    const existingId = await newAsset("Before import", `EXIST-${uniq()}`);
    const existingTag = (await q<{ asset_tag: string }>("SELECT asset_tag FROM assets WHERE id = ?", [existingId]))[0]!.asset_tag;
    const s = uniq();
    const ownTag = `ARS-${prefix}-${String(90000 + n).padStart(5, "0")}`;
    const rows = [
      "Asset ID,Category,Asset name,Serial number,Employee,Location code,Purchase date",
      `,${catCode},Imported one,SER-A-${s},${employeeLogin},${locationCode},2026-04-01`,
      `,${catCode},Imported two,SER-A-${s},,,2026-04-01`, // duplicate serial within the file
      `,${catCode},Unverified,SER-B-${s},nobody-here,${locationCode},2026-04-01`,
      `${ownTag},${catCode},Own tag,SER-C-${s},,BADLOC,2026-04-01`,
      `BAD-TAG-1,${catCode},Bad tag,SER-D-${s},,,2026-04-01`,
      `,NOCAT,No category,,,,`,
      `${existingTag},${catCode},Renamed by import,,,,`,
    ].join("\n");
    const file = await csvFile(rows);
    const preview = await previewImport({ file, sheet: 0, mapping: null }, people.admin!);
    if (!preview.ok) throw new Error(preview.message);
    const plan = preview.value.plan;
    expect(plan.counts).toMatchObject({ total: 7, create: 3, update: 1, error: 3 });
    expect(plan.rows.find((row) => row.line === 3)?.problems[0]?.message).toMatch(/also on row 2/);
    // An IT Executive can't preview or import.
    expect((await previewImport({ file, sheet: 0, mapping: null }, people.exec!)).ok).toBe(false);
    expect((await runImport({ file, sheet: 0, mapping: null }, people.exec!)).ok).toBe(false);

    const done = await runImport({ file, sheet: 0, mapping: preview.value.mapping }, people.admin!);
    if (!done.ok) throw new Error(done.message);
    expect(done.value).toMatchObject({ created: 3, updated: 1, notImported: 3, flagged: 2 });
    const imported = await q<{ name: string; asset_tag: string; custodian_user_id: number | null; location_verified: number; status: string }>("SELECT name, asset_tag, custodian_user_id, location_verified, status FROM assets WHERE import_batch_id = ? ORDER BY id", [done.value.batchId]);
    expect(imported.map((row) => row.name)).toEqual(["Imported one", "Unverified", "Own tag"]);
    expect(imported[0]).toMatchObject({ custodian_user_id: people.employee!.id, location_verified: 1, status: "ALLOCATED" });
    expect(imported[1]).toMatchObject({ custodian_user_id: null, location_verified: 0, status: "AVAILABLE" });
    expect(imported[2]!.asset_tag).toBe(ownTag);
    expect(imported[2]!.location_verified).toBe(0);
    const [renamed] = await q<{ name: string; asset_tag: string }>("SELECT name, asset_tag FROM assets WHERE id = ?", [existingId]);
    expect(renamed).toMatchObject({ name: "Renamed by import", asset_tag: existingTag });
    const summary = await getBatchSummary(done.value.batchId, people.admin!);
    expect(summary?.report.rows.filter((row) => row[1] === "Not imported").length).toBe(3);

    // The same file again is refused while the batch stands.
    expect((await runImport({ file, sheet: 0, mapping: preview.value.mapping }, people.admin!)).ok).toBe(false);

    // Reversal: the allocated-by-import row and the untouched ones go; one used since stays.
    const own = (await q<{ id: number }>("SELECT id FROM assets WHERE asset_tag = ?", [ownTag]))[0]!.id;
    const used = await openMaintenance({ assetId: own, complaint: "Used after import" }, people.exec!);
    expect(used.ok).toBe(true);
    const reversed = await reverseBatch(done.value.batchId, "Wrong file uploaded", people.admin!);
    if (!reversed.ok) throw new Error(reversed.message);
    expect(reversed.value.status).toBe("PARTLY_REVERSED");
    expect(reversed.value.reversed.length).toBe(2);
    expect(reversed.value.kept.map((item) => item.tag)).toEqual([ownTag]);
    const [left] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM assets WHERE import_batch_id = ? AND deleted_at IS NULL", [done.value.batchId]);
    expect(Number(left!.n)).toBe(1);
    const [openAlloc] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_allocations al JOIN assets a ON a.id = al.asset_id WHERE a.import_batch_id = ? AND al.end_at IS NULL", [done.value.batchId]);
    expect(Number(openAlloc!.n)).toBe(0);
    const [history] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events e JOIN assets a ON a.id = e.asset_id WHERE a.import_batch_id = ? AND e.event_type = 'IMPORT_REVERSED'", [done.value.batchId]);
    expect(Number(history!.n)).toBe(2);
    const [batch] = await q<{ status: string }>("SELECT status FROM asset_import_batches WHERE id = ?", [done.value.batchId]);
    expect(batch!.status).toBe("PARTLY_REVERSED");
  });

  it("a fully untouched batch reverses completely and its serials can be imported again", async () => {
    const s = uniq();
    const text = [`Category,Asset name,Serial number`, `${catCode},Again one,RE-${s}`].join("\n");
    const first = await runImport({ file: await csvFile(text), sheet: 0, mapping: null }, people.admin!);
    if (!first.ok) throw new Error(first.message);
    const reversed = await reverseBatch(first.value.batchId, "Testing reversal", people.admin!);
    expect(reversed.ok && reversed.value.status).toBe("REVERSED");
    const again = await runImport({ file: await csvFile(`${text}\n`), sheet: 0, mapping: null }, people.admin!);
    expect(again.ok).toBe(true);
  });

  it("financial columns are ignored for an importer without the financial view", async () => {
    // A Super Admin has every right; a hypothetical importer without view_financial gets no money targets.
    const { targetsFor } = await import("@/server/assets/import");
    expect(targetsFor({ id: 1, roles: ["ASSET_IT_EXEC"] }).some((target) => target.key === "purchaseCost")).toBe(false);
    expect(targetsFor({ id: 1, roles: ["ASSET_IT_ADMIN"] }).some((target) => target.key === "purchaseCost")).toBe(true);
  });
});
