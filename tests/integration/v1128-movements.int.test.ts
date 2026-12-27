import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { actorFor, type AssetActor } from "@/server/assets/context";
import { createAsset } from "@/server/assets/register";
import { acknowledgeHandover, allocateAssets, inspectAsset, returnAssets } from "@/server/assets/movements";
import { requestTransfer } from "@/server/assets/requests";
import { setUpApprovalTypes } from "@/server/assets/approvals";
import { lockAsset, transition } from "@/server/assets/core";
import { decideTask } from "@/server/approvals/service";
import { cancelExit, clearExit, receiveAllForExit, startExitClearance } from "@/server/assets/exit";
import { listMyScans, recordScan } from "@/server/assets/scan";
import { buildHandoverPdf, loadHandover } from "@/server/assets/handover-pdf";
import { labelAssets, markLabelsPrinted } from "@/server/assets/labels";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.128.0 (spec §7, §8, §9): allocation, acknowledgement, return,
// inspection, transfer through the approval engine, exit clearance, scans,
// labels and the handover PDF, called directly (governance §4.1): the
// lifecycle never skips inspection, the database lets only one of two
// simultaneous allocations win, multi-asset allocation is all-or-nothing,
// and nobody without the capability (or outside the scope) gets anything.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;

type Who = "admin" | "exec" | "hr" | "manager" | "emp" | "emp2" | "other";
const who = {} as Record<Who, AssetActor>;
let accessoryCategory = 0;

async function newAsset(status: "AVAILABLE" | "RECEIVED" = "AVAILABLE"): Promise<number> {
  const made = await createAsset({ categoryId: String(accessoryCategory), name: `V1128 move ${tag} ${++n}`, serialNo: `MV${tag}${n}`, initialStatus: status }, who.exec, { submit: true });
  if (!made.ok) throw new Error(made.message);
  return made.value.id;
}
const statusOf = async (id: number) => (await q<{ status: string }>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status;
const openAllocations = async (id: number) => (await q<{ id: number; user_id: number }>("SELECT id, user_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [id]));
async function allocated(assetIds: number[], to: AssetActor): Promise<number> {
  const result = await allocateAssets({ assetIds, userId: to.id }, who.exec);
  if (!result.ok) throw new Error(result.message);
  return result.value.handoverId;
}

beforeAll(async () => {
  await getDbPool().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, 'ON') ON DUPLICATE KEY UPDATE value = 'ON'");
  accessoryCategory = (await q<{ id: number }>("SELECT id FROM asset_categories WHERE code = 'ACCESSORY'"))[0]!.id;
  const department = await createDepartment(null);
  const make = async (key: Who, roles: string[], managerId: number | null = null) => {
    const name = `V1128M ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department, managerId });
    who[key] = await actorFor({ id, name, roles });
  };
  await make("admin", ["USER", "ASSET_IT_ADMIN"]);
  await make("exec", ["USER", "ASSET_IT_EXEC"]);
  await make("hr", ["USER", "ASSET_HR"]);
  await make("manager", ["USER"]);
  await make("emp", ["USER"], who.manager.id);
  await make("emp2", ["USER"]);
  await make("other", ["USER"]);
  // The manager's scope includes emp (the actor's team is read at creation).
  who.manager = await actorFor({ id: who.manager.id, name: who.manager.name, roles: who.manager.roles });
  const setUp = await setUpApprovalTypes(who.admin);
  expect(setUp.ok, setUp.message).toBe(true);
});

afterAll(async () => {
  await getDbPool().end();
});

describe("allocate → acknowledge → return → inspect", () => {
  it("never goes straight from allocated to available: return waits for inspection, PASS makes it available", async () => {
    const asset = await newAsset();
    const handoverId = await allocated([asset], who.emp);
    expect(await statusOf(asset)).toBe("ALLOCATED");
    expect((await openAllocations(asset))[0]!.user_id).toBe(who.emp.id);

    // Only the person acknowledges; twice is fine.
    expect((await acknowledgeHandover(handoverId, null, who.emp2)).ok).toBe(false);
    expect((await acknowledgeHandover(handoverId, "Got it", who.emp)).ok).toBe(true);
    expect((await acknowledgeHandover(handoverId, null, who.emp)).ok).toBe(true);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'ACKNOWLEDGED'", [asset]))[0]!.n).toBe(1);

    // ALLOCATED → AVAILABLE directly is refused by the transition table and by inspection.
    await expect(withTransaction(async (conn) => transition(await lockAsset(asset, conn), "INSPECT_PASS", who.exec, conn))).rejects.toThrow(/isn't possible/);
    expect((await inspectAsset({ assetId: asset, result: "PASS", condition: "GOOD" }, who.exec)).ok).toBe(false);
    expect(await statusOf(asset)).toBe("ALLOCATED");

    const back = await returnAssets({ assetIds: [asset], condition: "GOOD", reason: "NOT_NEEDED" }, who.exec);
    expect(back.ok).toBe(true);
    expect(await statusOf(asset)).toBe("UNDER_INSPECTION");
    expect(await openAllocations(asset)).toHaveLength(0);
    const passed = await inspectAsset({ assetId: asset, result: "PASS", condition: "GOOD" }, who.exec);
    expect(passed.ok && passed.value.status).toBe("AVAILABLE");
    const history = (await q<{ event_type: string }>("SELECT event_type FROM asset_events WHERE asset_id = ? ORDER BY id", [asset])).map((row) => row.event_type);
    expect(history).toEqual(expect.arrayContaining(["REGISTERED", "ALLOCATE", "ACKNOWLEDGED", "RETURN", "INSPECT_PASS"]));
    const allocations = await q<{ end_reason: string | null }>("SELECT end_reason FROM asset_allocations WHERE asset_id = ?", [asset]);
    expect(allocations.map((row) => row.end_reason)).toEqual(["RETURNED"]); // history kept
  });
});

describe("concurrency and all-or-nothing", () => {
  it("two simultaneous allocations of one asset to different people: exactly one wins, one open allocation", async () => {
    const asset = await newAsset();
    const [a, b] = await Promise.all([allocateAssets({ assetIds: [asset], userId: who.emp.id }, who.exec), allocateAssets({ assetIds: [asset], userId: who.emp2.id }, who.admin)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const loser = a.ok ? b : a;
    expect(loser.ok).toBe(false);
    if (!loser.ok) expect(loser.message).toMatch(/allocated|already|someone else/i);
    expect(await openAllocations(asset)).toHaveLength(1);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_allocations WHERE asset_id = ?", [asset]))[0]!.n).toBe(1);
  });

  it("a multi-asset allocation with one unavailable asset allocates none of them", async () => {
    const free1 = await newAsset();
    const free2 = await newAsset();
    const taken = await newAsset();
    await allocated([taken], who.emp2);
    const handovers = (await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_handovers"))[0]!.n;
    const result = await allocateAssets({ assetIds: [free1, taken, free2], userId: who.emp.id }, who.exec);
    expect(result.ok).toBe(false);
    expect(await statusOf(free1)).toBe("AVAILABLE");
    expect(await statusOf(free2)).toBe("AVAILABLE");
    expect(await openAllocations(free1)).toHaveLength(0);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_handovers"))[0]!.n).toBe(handovers);
  });

  it("a RECEIVED asset can't be allocated before its first inspection", async () => {
    const asset = await newAsset("RECEIVED");
    expect((await allocateAssets({ assetIds: [asset], userId: who.emp.id }, who.exec)).ok).toBe(false);
    expect((await inspectAsset({ assetId: asset, result: "PASS", condition: "NEW" }, who.exec)).ok).toBe(true);
    expect(await statusOf(asset)).toBe("AVAILABLE");
  });
});

describe("transfer through the approval engine", () => {
  it("approved: the old allocation closes TRANSFERRED, a new one opens for the new holder, history has from/to", async () => {
    const asset = await newAsset();
    await allocated([asset], who.emp);
    const asked = await requestTransfer({ assetId: asset, toUserId: who.emp2.id, reason: "Moved to the other team" }, who.exec);
    expect(asked.ok, asked.ok ? "" : asked.message).toBe(true);
    if (!asked.ok) return;
    // Nothing changes before the approval.
    expect((await openAllocations(asset))[0]!.user_id).toBe(who.emp.id);
    const requestId = (await q<{ request_id: number }>("SELECT request_id FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.request_id;
    // A second transfer of the same asset while one waits is refused.
    expect((await requestTransfer({ assetId: asset, toUserId: who.other.id, reason: "Another try" }, who.exec)).ok).toBe(false);
    const decided = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, who.admin.id), decision: "APPROVE" }, { id: who.admin.id, roles: who.admin.roles as never });
    expect(decided.ok, decided.ok ? "" : decided.message).toBe(true);
    const rows = await q<{ user_id: number; end_reason: string | null; end_at: Date | null }>("SELECT user_id, end_reason, end_at FROM asset_allocations WHERE asset_id = ? ORDER BY id", [asset]);
    expect(rows.map((row) => [row.user_id, row.end_reason])).toEqual([
      [who.emp.id, "TRANSFERRED"],
      [who.emp2.id, null],
    ]);
    expect((await q<{ custodian_user_id: number; status: string }>("SELECT custodian_user_id, status FROM assets WHERE id = ?", [asset]))[0]).toMatchObject({ custodian_user_id: who.emp2.id, status: "ALLOCATED" });
    expect((await q<{ status: string }>("SELECT status FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.status).toBe("COMPLETED");
    const event = (await q<{ payload_json: string | Record<string, { userId: number }> }>("SELECT payload_json FROM asset_events WHERE asset_id = ? AND event_type = 'TRANSFERRED'", [asset]))[0]!;
    const payload = (typeof event.payload_json === "string" ? JSON.parse(event.payload_json) : event.payload_json) as { from: { userId: number }; to: { userId: number } };
    expect(payload.from.userId).toBe(who.emp.id);
    expect(payload.to.userId).toBe(who.emp2.id);
  });

  it("rejected: nothing changes on the asset", async () => {
    const asset = await newAsset();
    await allocated([asset], who.emp);
    const asked = await requestTransfer({ assetId: asset, toUserId: who.emp2.id, reason: "Should be rejected" }, who.exec);
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    const requestId = (await q<{ request_id: number }>("SELECT request_id FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.request_id;
    const decided = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, who.admin.id), decision: "REJECT", comment: "No" }, { id: who.admin.id, roles: who.admin.roles as never });
    expect(decided.ok).toBe(true);
    // "Any one" step: the engine ends it on a rejection only when nobody left could still approve,
    // so every other IT Assets admin (other test files make some) rejects too.
    const others = await q<{ approver_id: number }>("SELECT DISTINCT approver_id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING'", [requestId]);
    for (const other of others) {
      const roles = (await q<{ code: string }>("SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?", [other.approver_id])).map((row) => row.code);
      const more = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, other.approver_id), decision: "REJECT", comment: "No" }, { id: other.approver_id, roles: roles as never });
      expect(more.ok).toBe(true);
    }
    expect((await openAllocations(asset)).map((row) => row.user_id)).toEqual([who.emp.id]);
    expect((await q<{ status: string }>("SELECT status FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.status).toBe("REJECTED");
    expect((await q<{ custodian_user_id: number }>("SELECT custodian_user_id FROM assets WHERE id = ?", [asset]))[0]!.custodian_user_id).toBe(who.emp.id);
  });
});

describe("exit clearance", () => {
  it("blocks clearing while assets are held, blocks new allocations, receive all then clear", async () => {
    const person = await createUser({ name: `V1128M leaver ${tag}`, managerId: who.manager.id });
    const leaver = await actorFor({ id: person, name: `V1128M leaver ${tag}`, roles: ["USER"] });
    const [a1, a2, spare] = [await newAsset(), await newAsset(), await newAsset()];
    await allocated([a1, a2], leaver);
    const outboxBefore = (await q<{ n: number | null }>("SELECT MAX(id) AS n FROM notification_outbox"))[0]!.n ?? 0;
    // HR starts it (not the employee themself; only one open clearance).
    expect((await startExitClearance({ userId: person }, who.emp)).ok).toBe(false);
    const started = await startExitClearance({ userId: person, lastWorkingDay: "2026-12-31", note: "Resigned" }, who.hr);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const again = await startExitClearance({ userId: person }, who.hr);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.message).toMatch(/already has an open exit clearance/);
    // The employee and their manager are told.
    const told = (await q<{ payload_json: string | { userId: number; eventType: string } }>("SELECT payload_json FROM notification_outbox WHERE id > ?", [outboxBefore])).map((row) => (typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json) as { userId: number; eventType: string }).filter((p) => p.eventType === "ASSET_EXIT_CLEARANCE");
    expect(told.map((p) => p.userId).sort()).toEqual([person, who.manager.id].sort());
    // Nothing new can be given to them.
    expect((await allocateAssets({ assetIds: [spare], userId: person }, who.exec)).ok).toBe(false);
    // Clearing is refused while they hold assets.
    const early = await clearExit({ clearanceId: started.value.clearanceId }, who.hr);
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.message).toMatch(/still hold 2 assets/);
    // HR can't receive (IT receives); IT receives all, linked to the clearance.
    expect((await receiveAllForExit({ clearanceId: started.value.clearanceId, condition: "GOOD" }, who.hr)).ok).toBe(false);
    const received = await receiveAllForExit({ clearanceId: started.value.clearanceId, condition: "GOOD" }, who.exec);
    expect(received.ok && received.value.received).toBe(2);
    expect(await statusOf(a1)).toBe("UNDER_INSPECTION");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_returns WHERE exit_clearance_id = ? AND reason = 'EXIT'", [started.value.clearanceId]))[0]!.n).toBe(2);
    const cleared = await clearExit({ clearanceId: started.value.clearanceId, note: "All back" }, who.hr);
    expect(cleared.ok).toBe(true);
    expect((await q<{ status: string }>("SELECT status FROM asset_exit_clearances WHERE id = ?", [started.value.clearanceId]))[0]!.status).toBe("CLEARED");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type = 'ASSET_EXIT_CLEARANCE' AND entity_id = ?", [String(started.value.clearanceId)]))[0]!.n).toBeGreaterThanOrEqual(3);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type IN ('EXIT_CLEARANCE_STARTED', 'EXIT_CLEARED')", [a1]))[0]!.n).toBe(2);
    // Closed: no second clear or cancel; a new clearance can be opened later.
    expect((await cancelExit({ clearanceId: started.value.clearanceId, reason: "Too late now" }, who.hr)).ok).toBe(false);
  });
});

describe("scans", () => {
  it("the same scan key twice is stored once and answers the first result", async () => {
    const asset = await newAsset();
    const tagRow = (await q<{ asset_tag: string; qr_token: string }>("SELECT asset_tag, qr_token FROM assets WHERE id = ?", [asset]))[0]!;
    const key = `k-${tag}-idem`;
    const first = await recordScan({ rawValue: `https://approval.arssteels.net/users/it-assets/q/${tagRow.qr_token}`, scanKey: key }, who.exec);
    const second = await recordScan({ rawValue: `https://approval.arssteels.net/users/it-assets/q/${tagRow.qr_token}`, scanKey: key }, who.exec);
    expect(first.ok && first.outcome).toBe("FOUND");
    expect(second.ok && second.replay).toBe(true);
    expect(second.ok && second.assetId).toBe(asset);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_scan_log WHERE user_id = ? AND scan_key = ?", [who.exec.id, key]))[0]!.n).toBe(1);
    // Two copies at once are stored once too.
    const key2 = `k-${tag}-race`;
    await Promise.all([recordScan({ rawValue: tagRow.asset_tag, scanKey: key2 }, who.exec), recordScan({ rawValue: tagRow.asset_tag, scanKey: key2 }, who.exec)]);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_scan_log WHERE user_id = ? AND scan_key = ?", [who.exec.id, key2]))[0]!.n).toBe(1);
    // A bad key or empty value is refused (not stored).
    expect((await recordScan({ rawValue: tagRow.asset_tag, scanKey: "x" }, who.exec)).ok).toBe(false);
  });

  it("an employee scanning someone else's asset learns nothing; the holder and their manager see it", async () => {
    const asset = await newAsset();
    await allocated([asset], who.emp);
    const assetTag = (await q<{ asset_tag: string }>("SELECT asset_tag FROM assets WHERE id = ?", [asset]))[0]!.asset_tag;
    const stranger = await recordScan({ rawValue: assetTag, scanKey: `k-${tag}-s1` }, who.other);
    expect(stranger).toMatchObject({ ok: true, outcome: "NOT_ALLOWED", assetId: null, asset: null });
    const holder = await recordScan({ rawValue: assetTag.toLowerCase(), scanKey: `k-${tag}-s2` }, who.emp);
    expect(holder.ok && holder.outcome).toBe("FOUND");
    const manager = await recordScan({ rawValue: assetTag, scanKey: `k-${tag}-s3` }, who.manager);
    expect(manager.ok && manager.asset?.holderName).toBe(who.emp.name);
    // The found asset carries no financial or infrastructure field at all.
    expect(Object.keys((holder.ok && holder.asset) || {})).not.toEqual(expect.arrayContaining(["purchaseCost"]));
    expect(Object.keys((holder.ok && holder.asset) || {}).some((key) => /cost|value|hostname|mac|ip/i.test(key))).toBe(false);
    const unknown = await recordScan({ rawValue: "ARS-NOPE-99999", scanKey: `k-${tag}-s4` }, who.other);
    expect(unknown.ok && unknown.outcome).toBe("NOT_FOUND");
    // The stranger's history never names the asset.
    const history = await listMyScans(who.other);
    expect(history.find((row) => row.rawValue === assetTag)).toMatchObject({ outcome: "NOT_ALLOWED", assetId: null, assetTag: null, assetName: null });
  });
});

describe("permission leaks", () => {
  it("an employee can't allocate, return, inspect, transfer, clear exits or print labels", async () => {
    const asset = await newAsset();
    await allocated([asset], who.emp2);
    expect(await allocateAssets({ assetIds: [asset], userId: who.emp.id }, who.emp)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await returnAssets({ assetIds: [asset], condition: "GOOD", reason: "NOT_NEEDED" }, who.emp)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await returnAssets({ assetIds: [asset], condition: "GOOD", reason: "NOT_NEEDED" }, who.emp2)).toMatchObject({ ok: false, code: "FORBIDDEN" }); // even the holder
    expect(await inspectAsset({ assetId: asset, result: "PASS", condition: "GOOD" }, who.emp)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await requestTransfer({ assetId: asset, toUserId: who.emp.id, reason: "I want it" }, who.emp)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await startExitClearance({ userId: who.emp2.id }, who.exec)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await markLabelsPrinted([asset], who.emp)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect((await labelAssets({ ids: [asset] }, who.emp)).items).toHaveLength(0);
    expect((await openAllocations(asset)).map((row) => row.user_id)).toEqual([who.emp2.id]);
  });

  it("labels: one LABEL_PRINTED per asset when marked, never on view; each QR is the asset's own address", async () => {
    const [a, b] = [await newAsset(), await newAsset()];
    const sheet = await labelAssets({ ids: [a, b] }, who.exec);
    expect(sheet.items).toHaveLength(2);
    expect(new Set(sheet.items.map((item) => item.qr)).size).toBe(2);
    for (const item of sheet.items) expect(item.qr).toMatch(/\/users\/it-assets\/q\/[A-Za-z0-9_-]{22}$/);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id IN (?) AND event_type = 'LABEL_PRINTED'", [[a, b]]))[0]!.n).toBe(0);
    expect((await markLabelsPrinted([a, b], who.exec)).ok).toBe(true);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id IN (?) AND event_type = 'LABEL_PRINTED'", [[a, b]]))[0]!.n).toBe(2);
  });

  it("handover PDF: the person, IT staff and their manager may open it; another employee may not", async () => {
    const asset = await newAsset();
    const handoverId = await allocated([asset], who.emp);
    expect(await loadHandover(handoverId, who.emp)).not.toBeNull();
    expect(await loadHandover(handoverId, who.hr)).not.toBeNull(); // ASSET_HR is IT Assets staff (view_all)
    expect(await loadHandover(handoverId, who.manager)).not.toBeNull();
    expect(await loadHandover(handoverId, who.other)).toBeNull();
    expect(await loadHandover(handoverId, who.emp2)).toBeNull();
    expect(await loadHandover(999_999_999, who.admin)).toBeNull();
    const doc = await loadHandover(handoverId, who.emp);
    expect(doc?.assets).toHaveLength(1);
    const bytes = await buildHandoverPdf(doc!, { generatedBy: who.emp.name, logo: null });
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
  });
});
