import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { actorFor, type AssetActor } from "@/server/assets/context";
import { createAsset } from "@/server/assets/register";
import { allocateAssets } from "@/server/assets/movements";
import { completeDisposal, requestDisposal, requestRetirement } from "@/server/assets/requests";
import { setUpApprovalTypes } from "@/server/assets/approvals";
import { assetBookValueOn, computePeriod, listPeriods, periodEntries, submitPeriod } from "@/server/assets/finance";
import { approveReconciliation, auditCounts, createAudit, listAuditItems, lookupAuditAsset, recordAuditScan, resolveItem, startAudit, submitAudit } from "@/server/assets/audits";
import { runAssetReminders } from "@/server/assets/reminders";
import { parseReportFilter, reportsFor, runAssetReport } from "@/server/assets/reports";
import { quickAssets } from "@/server/assets/search";
import { exportReport } from "@/server/reports/export";
import { toDecimal } from "@/server/assets/money";
import { todayIndia } from "@/server/assets/core";
import { decideTask } from "@/server/approvals/service";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.128.0 (spec §10, §12, §15, §17): physical audits with idempotent
// scans and reconciliation, book depreciation through the approval engine
// (locking and adjustments), retire → dispose → complete, reminders sent
// once, report redaction and the quick search scope, called directly
// (governance §4.1).
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;

type Who = "admin" | "exec" | "auditor" | "finance" | "mgmt" | "hr" | "emp" | "emp2" | "other";
const who = {} as Record<Who, AssetActor>;
const category: Record<string, number> = {};
const place: Record<"l1" | "l2", number> = { l1: 0, l2: 0 };

async function newAsset(extra: Record<string, string> = {}, code = "ACCESSORY"): Promise<{ id: number; tag: string }> {
  const made = await createAsset({ categoryId: String(category[code]), name: `V1128 AF ${tag} ${++n}`, serialNo: `AF${tag}${n}`, initialStatus: "AVAILABLE", ...extra }, who.admin, { submit: true });
  if (!made.ok) throw new Error(`${made.message} ${JSON.stringify((made as { fieldErrors?: unknown }).fieldErrors ?? {})}`);
  return { id: made.value.id, tag: made.value.assetTag! };
}
const statusOf = async (id: number) => (await q<{ status: string }>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status;
const key = () => `k-${tag}-${++n}-${Math.random().toString(36).slice(2, 10)}`;
const approve = async (requestId: number, by: AssetActor) => {
  const decided = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, by.id), decision: "APPROVE" }, { id: by.id, roles: by.roles as never });
  expect(decided.ok, decided.ok ? "" : decided.message).toBe(true);
};

beforeAll(async () => {
  await getDbPool().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
  for (const row of await q<{ id: number; code: string }>("SELECT id, code FROM asset_categories")) category[row.code] = row.id;
  for (const code of ["l1", "l2"] as const) {
    const [result] = await getDbPool().query<import("mysql2").ResultSetHeader>("INSERT INTO asset_locations (code, name, kind) VALUES (?, ?, 'OFFICE')", [`${code}-${tag}`, `V1128 ${code} ${tag}`]);
    place[code] = result.insertId;
  }
  const department = await createDepartment(null);
  const make = async (k: Who, roles: string[], managerId: number | null = null) => {
    const name = `V1128AF ${k} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department, managerId });
    who[k] = await actorFor({ id, name, roles });
  };
  await make("admin", ["USER", "ASSET_IT_ADMIN"]);
  await make("exec", ["USER", "ASSET_IT_EXEC"]);
  await make("auditor", ["USER", "ASSET_IT_AUDITOR"]);
  await make("finance", ["USER", "ASSET_FINANCE"]);
  await make("mgmt", ["USER", "ASSET_MANAGEMENT"]);
  await make("hr", ["USER", "ASSET_HR"]);
  await make("emp", ["USER"]);
  await make("emp2", ["USER"]);
  await make("other", ["USER"]);
  const setUp = await setUpApprovalTypes(who.admin);
  expect(setUp.ok, setUp.message).toBe(true);
});

afterAll(async () => {
  await getDbPool().end();
});

describe("physical audit (spec §12)", () => {
  it("create → scan VERIFIED / MISMATCH / UNEXPECTED, replay is a no-op, submit marks unscanned MISSING, reconcile", async () => {
    const verified = await newAsset({ locationId: String(place.l1) });
    const moved = await newAsset({ locationId: String(place.l1) });
    const lost = await newAsset({ locationId: String(place.l1) });
    const otherHolder = await newAsset({ locationId: String(place.l1) });
    const stranger = await newAsset({ locationId: String(place.l2) });
    const allocated = await allocateAssets({ assetIds: [otherHolder.id], userId: who.emp.id }, who.exec);
    expect(allocated.ok).toBe(true);

    // Only audit managers create; an employee can't.
    expect((await createAudit({ title: "Nope", locationId: place.l1, startsOn: todayIndia(), dueOn: todayIndia(), auditorIds: [who.auditor.id] }, who.emp)).ok).toBe(false);
    const created = await createAudit({ title: `L1 audit ${tag}`, locationId: place.l1, startsOn: todayIndia(), dueOn: todayIndia(), auditorIds: [who.auditor.id] }, who.auditor);
    expect(created.ok, created.ok ? "" : created.message).toBe(true);
    if (!created.ok) return;
    const auditId = created.value.auditId;
    expect(created.value.auditNo).toMatch(/AUD/);
    // Scanning before the start is refused.
    expect((await recordAuditScan({ auditId, raw: verified.tag, scanKey: key() }, who.auditor)).ok).toBe(false);
    expect((await startAudit(auditId, who.auditor)).ok).toBe(true);
    const expected = await listAuditItems(auditId);
    expect(expected.map((item) => item.assetId).sort()).toEqual([verified.id, moved.id, lost.id, otherHolder.id].sort());
    expect(expected.find((item) => item.assetId === otherHolder.id)!.expectedUserId).toBe(who.emp.id);

    // Someone who is not an auditor can't scan (plain refusal, nothing logged).
    expect((await recordAuditScan({ auditId, raw: verified.tag, scanKey: key() }, who.other)).ok).toBe(false);
    expect((await lookupAuditAsset(auditId, verified.tag, who.other)).ok).toBe(false);

    // VERIFIED; the same key again is a replay: no change, no second log row.
    const k1 = key();
    const first = await recordAuditScan({ auditId, raw: verified.tag, scanKey: k1, condition: "GOOD" }, who.auditor);
    expect(first.ok && first.value.outcome).toBe("VERIFIED");
    const again = await recordAuditScan({ auditId, raw: verified.tag, scanKey: k1, foundLocationId: place.l2 }, who.auditor);
    expect(again.ok && again.value.replay).toBe(true);
    expect(again.ok && again.value.outcome).toBe("VERIFIED");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_scan_log WHERE user_id = ? AND scan_key = ?", [who.auditor.id, k1]))[0]!.n).toBe(1);
    const item = (await listAuditItems(auditId)).find((row) => row.assetId === verified.id)!;
    expect(item.result).toBe("VERIFIED");
    expect(item.foundLocationId).toBe(place.l1);

    // The QR URL works as well as the Asset ID. Found elsewhere → MISMATCH.
    const token = (await q<{ qr_token: string }>("SELECT qr_token FROM assets WHERE id = ?", [moved.id]))[0]!.qr_token;
    const mismatch = await recordAuditScan({ auditId, raw: `https://approval.arssteels.net/users/it-assets/q/${token}`, scanKey: key(), foundLocationId: place.l2 }, who.auditor);
    expect(mismatch.ok && mismatch.value.outcome).toBe("MISMATCH");
    // Found with someone else → MISMATCH.
    const holder = await recordAuditScan({ auditId, raw: otherHolder.tag, scanKey: key(), foundUser: who.emp2.id }, who.auditor);
    expect(holder.ok && holder.value.outcome).toBe("MISMATCH");
    // Not on the list → UNEXPECTED (added with expected = FALSE).
    const unexpected = await recordAuditScan({ auditId, raw: stranger.tag, scanKey: key() }, who.auditor);
    expect(unexpected.ok && unexpected.value.outcome).toBe("UNEXPECTED");
    expect((await listAuditItems(auditId)).find((row) => row.assetId === stranger.id)!.expected).toBe(false);
    // Unknown code → NOT_FOUND, logged, no item.
    const unknown = await recordAuditScan({ auditId, raw: "ARS-XXX-99999", scanKey: key() }, who.auditor);
    expect(unknown.ok && unknown.value.outcome).toBe("NOT_FOUND");
    // A later scan with a new key wins; an older queued scan (earlier device time) doesn't.
    const later = await recordAuditScan({ auditId, raw: verified.tag, scanKey: key(), foundLocationId: place.l1, note: "re-checked" }, who.auditor);
    expect(later.ok && later.value.outcome).toBe("VERIFIED");
    const stale = await recordAuditScan({ auditId, raw: verified.tag, scanKey: key(), scannedAt: new Date(Date.now() - 3_600_000).toISOString(), foundLocationId: place.l2 }, who.auditor);
    expect(stale.ok && stale.value.outcome).toBe("SUPERSEDED");
    expect((await listAuditItems(auditId)).find((row) => row.assetId === verified.id)!.result).toBe("VERIFIED");

    // Submit: the unscanned expected asset becomes MISSING.
    const submitted = await submitAudit(auditId, who.auditor);
    expect(submitted.ok && submitted.value.missing).toBe(1);
    expect((await listAuditItems(auditId)).find((row) => row.assetId === lost.id)!.result).toBe("MISSING");
    expect((await recordAuditScan({ auditId, raw: lost.tag, scanKey: key() }, who.auditor)).ok).toBe(false); // closed
    const counts = await auditCounts(auditId);
    expect(counts).toMatchObject({ expected: 4, verified: 1, mismatch: 2, missing: 1, unexpected: 1, pending: 0, unresolved: 4 });

    // Reconciliation: only audit_reconcile (the auditor can't).
    const items = await listAuditItems(auditId);
    const itemOf = (assetId: number) => items.find((row) => row.assetId === assetId)!.id;
    expect((await resolveItem({ auditId, itemId: itemOf(lost.id), resolution: "MARK_MISSING" }, who.auditor)).ok).toBe(false);
    expect((await approveReconciliation(auditId, null, who.admin)).ok).toBe(false); // unresolved left
    // MARK_MISSING transitions the asset through the lifecycle.
    const missing = await resolveItem({ auditId, itemId: itemOf(lost.id), resolution: "MARK_MISSING", note: "Not found anywhere" }, who.admin);
    expect(missing.ok, missing.ok ? "" : missing.message).toBe(true);
    expect(await statusOf(lost.id)).toBe("MISSING");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'MARK_MISSING'", [lost.id]))[0]!.n).toBe(1);
    // ACCEPT_FOUND updates the location with an AUDIT_CORRECTION event.
    expect((await resolveItem({ auditId, itemId: itemOf(moved.id), resolution: "ACCEPT_FOUND" }, who.admin)).ok).toBe(true);
    expect((await q<{ location_id: number }>("SELECT location_id FROM assets WHERE id = ?", [moved.id]))[0]!.location_id).toBe(place.l2);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'AUDIT_CORRECTION'", [moved.id]))[0]!.n).toBe(1);
    // A different holder is never reassigned silently: a transfer is needed.
    const refused = await resolveItem({ auditId, itemId: itemOf(otherHolder.id), resolution: "ACCEPT_FOUND" }, who.admin);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toMatch(/transfer/i);
    expect((await q<{ user_id: number }>("SELECT user_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [otherHolder.id]))[0]!.user_id).toBe(who.emp.id);
    expect((await resolveItem({ auditId, itemId: itemOf(otherHolder.id), resolution: "KEEP_RECORD" }, who.admin)).ok).toBe(true);
    expect((await resolveItem({ auditId, itemId: itemOf(stranger.id), resolution: "NO_ACTION" }, who.admin)).ok).toBe(true);
    // A resolution is final.
    expect((await resolveItem({ auditId, itemId: itemOf(stranger.id), resolution: "KEEP_RECORD" }, who.admin)).ok).toBe(false);

    const closed = await approveReconciliation(auditId, "All checked", who.admin);
    expect(closed.ok, closed.ok ? "" : closed.message).toBe(true);
    expect((await q<{ status: string }>("SELECT status FROM asset_audits WHERE id = ?", [auditId]))[0]!.status).toBe("RECONCILED");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'AUDITED'", [verified.id]))[0]!.n).toBe(1);
  });
});

describe("book depreciation (spec §10)", () => {
  it("computes a month to the hand calculation, locks it on approval, refuses a recompute, and posts a later cost change as an adjustment", async () => {
    // Hand calculation, SLM, MONTH pro-rata (the start month counts in full):
    //   cost 24,000.00, residual 0, life 24 months, start 1 Oct 2026.
    //   Depreciable D = 24,000.00 − 0 = 24,000.00 = 2,400,000 paise; N = 24.
    //   charge(i) = round(D·(i+1)/N) − round(D·i/N) = 100,000 paise = ₹1,000.00 every month.
    //   Oct 2026: opening 24,000.00, charge 1,000.00, closing 23,000.00, accumulated 1,000.00.
    const asset = await newAsset({ purchaseDate: "2026-10-01", purchaseCost: "24000", capitalizedCost: "24000", depMethod: "SLM", usefulLifeMonths: "24", residualValue: "0", depStartDate: "2026-10-01", proRata: "MONTH", spec_imei: "" }, "MOBILE");

    // Only Finance computes.
    expect((await computePeriod("2026-10", who.exec)).ok).toBe(false);
    const october = await computePeriod("2026-10", who.finance);
    expect(october.ok, october.ok ? "" : october.message).toBe(true);
    if (!october.ok) return;
    const entries = (await periodEntries(october.value.periodId)).filter((entry) => entry.assetId === asset.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: "REGULAR", opening: "24000.00", charge: "1000.00", closing: "23000.00", accumulated: "1000.00" });

    // Months go in order: November can't be computed before October is approved.
    const early = await computePeriod("2026-11", who.finance);
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.message).toMatch(/in order/);

    // Send for approval (stale row version refused), approve as Management → LOCKED.
    const period = (await listPeriods()).find((row) => row.month === "2026-10")!;
    expect((await submitPeriod(period.id, period.rowVersion - 1, who.finance)).ok).toBe(false);
    const sent = await submitPeriod(period.id, period.rowVersion, who.finance);
    expect(sent.ok, sent.ok ? "" : sent.message).toBe(true);
    const pending = (await listPeriods()).find((row) => row.month === "2026-10")!;
    expect(pending.status).toBe("PENDING_APPROVAL");
    expect(pending.requestId).toBeTruthy();
    await approve(pending.requestId!, who.mgmt);
    expect((await listPeriods()).find((row) => row.month === "2026-10")!.status).toBe("LOCKED");

    // A locked month is never recomputed.
    const again = await computePeriod("2026-10", who.finance);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.message).toMatch(/locked/);

    // Finance changes the cost after the lock: 36,000.00 → 1,500.00 a month.
    // November: the schedule says 1,500.00 should have been charged by the end
    // of October but 1,000.00 was posted → ADJUSTMENT 500.00, then REGULAR 1,500.00.
    await getDbPool().query("UPDATE assets SET capitalized_cost = '36000.00', purchase_cost = '36000.00' WHERE id = ?", [asset.id]);
    const november = await computePeriod("2026-11", who.finance);
    expect(november.ok, november.ok ? "" : november.message).toBe(true);
    if (!november.ok) return;
    const nov = (await periodEntries(november.value.periodId)).filter((entry) => entry.assetId === asset.id);
    const adjustment = nov.find((entry) => entry.kind === "ADJUSTMENT");
    const regular = nov.find((entry) => entry.kind === "REGULAR");
    expect(adjustment).toMatchObject({ charge: "500.00", accumulated: "1500.00" });
    expect(adjustment!.note).toMatch(/changed after an approved period/);
    expect(regular).toMatchObject({ charge: "1500.00", accumulated: "3000.00" });
    novemberEntries = nov;
    // The locked month is unchanged.
    const locked = (await periodEntries(period.id)).filter((entry) => entry.assetId === asset.id);
    expect(locked).toHaveLength(1);
    expect(locked[0]).toMatchObject({ charge: "1000.00", closing: "23000.00" });
  });
});

// After a cost change the next month's opening is the new cost − accumulated
// (36,000.00 − 1,000.00 = 35,000.00), so book value stays cost − accumulated
// (November closes at 36,000.00 − 3,000.00 = 33,000.00). Fixed in v1.128.0 (D-781).
let novemberEntries: Awaited<ReturnType<typeof periodEntries>> = [];
describe("book depreciation: book value after a cost change", () => {
  it("opening / closing follow the new cost − accumulated", () => {
    const adjustment = novemberEntries.find((entry) => entry.kind === "ADJUSTMENT");
    const regular = novemberEntries.find((entry) => entry.kind === "REGULAR");
    expect(adjustment).toMatchObject({ opening: "35000.00", closing: "34500.00" });
    expect(regular).toMatchObject({ opening: "34500.00", closing: "33000.00" });
  });
});

describe("retire → dispose → complete", () => {
  it("each step goes through its approval; completion records gain/loss = final value − book value", async () => {
    const asset = await newAsset({ purchaseDate: "2026-10-01", purchaseCost: "12000", capitalizedCost: "12000", depMethod: "SLM", usefulLifeMonths: "12", residualValue: "0", depStartDate: "2026-10-01", proRata: "MONTH" }, "MOBILE");
    // Disposal needs a retired asset first.
    expect((await requestDisposal({ assetId: asset.id, method: "SALE", proposedValue: "5000", reason: "Old phone" }, who.admin)).ok).toBe(false);
    // An IT Executive can't retire.
    expect((await requestRetirement({ assetId: asset.id, kind: "RETIRE", reason: "End of life" }, who.exec)).ok).toBe(false);
    const retired = await requestRetirement({ assetId: asset.id, kind: "RETIRE", reason: "End of life" }, who.admin);
    expect(retired.ok, retired.ok ? "" : retired.message).toBe(true);
    expect(await statusOf(asset.id)).toBe("AVAILABLE"); // nothing changes before approval
    const retireRequest = (await q<{ request_id: number }>("SELECT request_id FROM asset_retirements WHERE asset_id = ?", [asset.id]))[0]!.request_id;
    await approve(retireRequest, who.mgmt);
    expect(await statusOf(asset.id)).toBe("RETIRED");

    const asked = await requestDisposal({ assetId: asset.id, method: "SALE", proposedValue: "5000", reason: "Sell to staff", buyer: "Staff sale" }, who.admin);
    expect(asked.ok, asked.ok ? "" : asked.message).toBe(true);
    const disposal = (await q<{ id: number; request_id: number }>("SELECT id, request_id FROM asset_disposals WHERE asset_id = ?", [asset.id]))[0]!;
    // Not completable before approval.
    expect((await completeDisposal({ disposalId: disposal.id, finalValue: "5200", disposedOn: todayIndia(), dataWiped: true }, who.admin)).ok).toBe(false);
    await approve(disposal.request_id, who.finance);
    await approve(disposal.request_id, who.mgmt);
    expect((await q<{ status: string }>("SELECT status FROM asset_disposals WHERE id = ?", [disposal.id]))[0]!.status).toBe("APPROVED");
    // The data-wipe confirmation is required.
    expect((await completeDisposal({ disposalId: disposal.id, finalValue: "5200", disposedOn: todayIndia(), dataWiped: false }, who.admin)).ok).toBe(false);
    const done = await completeDisposal({ disposalId: disposal.id, finalValue: "5200", disposedOn: todayIndia(), dataWiped: true }, who.admin);
    expect(done.ok, done.ok ? "" : done.message).toBe(true);
    const nbv = await assetBookValueOn(asset.id, todayIndia());
    const row = (await q<{ status: string; gain_loss: string; final_value: string; nbv_at_disposal: string }>("SELECT status, gain_loss, final_value, nbv_at_disposal FROM asset_disposals WHERE id = ?", [disposal.id]))[0]!;
    expect(row.status).toBe("COMPLETED");
    expect(row.nbv_at_disposal).toBe(toDecimal(nbv!));
    expect(row.gain_loss).toBe(toDecimal(520000n - nbv!));
    expect(await statusOf(asset.id)).toBe("DISPOSED");
  });
});

describe("reminders (spec §17)", () => {
  it("running twice sends a reminder once (asset_alert_sends)", async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const asset = await newAsset({ warrantyEnd: soon, warrantyStart: "2025-01-01" });
    const alertKey = `warranty:${asset.id}:${soon}`;
    const first = await runAssetReminders({ force: true });
    expect(Number(first.WARRANTY)).toBeGreaterThanOrEqual(1);
    const second = await runAssetReminders({ force: true });
    expect(Number(second.WARRANTY ?? 0)).toBe(0);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_alert_sends WHERE alert_key = ?", [alertKey]))[0]!.n).toBe(1);
    // The daily run itself happens once per day.
    const day1 = await runAssetReminders();
    const day2 = await runAssetReminders();
    expect([day1.skipped, day2.skipped]).toContain("already ran today");
  });
});

describe("reports (spec §15) and quick search", () => {
  it("an IT Executive's export has no cost columns; Management's has them", async () => {
    await newAsset({ purchaseCost: "1000", capitalizedCost: "1000" });
    const exec = await runAssetReport("register", parseReportFilter({}), who.exec);
    const mgmt = await runAssetReport("register", parseReportFilter({}), who.mgmt);
    expect(exec && mgmt).toBeTruthy();
    const labels = (columns: { label: string }[]) => columns.map((column) => column.label.toLowerCase()).join("|");
    expect(labels(exec!.result.columns)).not.toMatch(/cost|book value|depreciation/);
    expect(labels(mgmt!.result.columns)).toMatch(/cost/);
    const csv = String(await exportReport("csv", exec!.result, { title: "Asset register", scopeLabel: "All", periodLabel: "All", generatedAt: new Date(), generatedBy: who.exec.name }));
    expect(csv.toLowerCase()).not.toMatch(/purchase cost|capitali[sz]ed/);
    // The depreciation schedule is for financial viewers only.
    expect(await runAssetReport("depreciation", parseReportFilter({}), who.exec)).toBeNull();
  });

  it("an employee can't run any report; HR sees only the Employee Asset Register, without costs", async () => {
    expect(reportsFor(who.emp)).toHaveLength(0);
    expect(await runAssetReport("register", parseReportFilter({}), who.emp)).toBeNull();
    expect(reportsFor(who.hr).map((report) => report.key)).toEqual(["employee"]);
    expect(await runAssetReport("register", parseReportFilter({}), who.hr)).toBeNull();
    const employee = await runAssetReport("employee", parseReportFilter({}), who.hr);
    expect(employee).toBeTruthy();
    expect(employee!.result.columns.map((column) => column.label.toLowerCase()).join("|")).not.toMatch(/cost|value/);
  });

  it("quickAssets: staff find any asset; others only their own (and their team's)", async () => {
    const mine = await newAsset();
    const notMine = await newAsset();
    expect((await allocateAssets({ assetIds: [mine.id], userId: who.emp.id }, who.exec)).ok).toBe(true);
    const emp = await actorFor({ id: who.emp.id, name: who.emp.name, roles: who.emp.roles });
    expect((await quickAssets(who.exec, mine.tag)).map((row) => row.id)).toContain(mine.id);
    expect((await quickAssets(who.exec, notMine.tag)).map((row) => row.id)).toContain(notMine.id);
    expect((await quickAssets(emp, mine.tag)).map((row) => row.id)).toContain(mine.id);
    expect(await quickAssets(emp, notMine.tag)).toHaveLength(0);
    expect(await quickAssets(who.other, mine.tag)).toHaveLength(0);
  });
});
