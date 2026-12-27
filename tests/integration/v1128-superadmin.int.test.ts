import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { actorFor, type AssetActor } from "@/server/assets/context";
import { createAsset } from "@/server/assets/register";
import { allocateAssets } from "@/server/assets/movements";
import { requestTransfer } from "@/server/assets/requests";
import { setUpApprovalTypes } from "@/server/assets/approvals";
import { archiveAssetForControl, forceAssetStatus, loadAssetForControl, searchAssetsForControl } from "@/server/assets/override";
import { assetCalendarEntries } from "@/server/assets/calendar";
import { loadEntries } from "@/server/calendar/entries";
import { parseView } from "@/server/calendar/views";
import { overrideRequestItem } from "@/server/superadmin/control/service";
import { createDepartment, createUser } from "./helpers";

// v1.128.0: Super Admin → Control → IT Assets (force status, archive) and the
// IT Assets source of the CMS calendar, called directly (governance §4.1):
// only a Super Admin can override, every override is in the asset's history
// and the audit log, a Super Admin force-approve of an asset transfer request
// applies the transfer (the engine's mutate() → syncAssetApproval), and the
// calendar shows each person only what they may see, nothing with the switch off.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;
type Who = "sa" | "admin" | "exec" | "emp" | "emp2";
const who = {} as Record<Who, AssetActor>;
let category = 0;
const setSwitch = (value: "ON" | "OFF") =>
  getDbPool().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('features.it_assets', 'FEATURES', 'STRING', FALSE, ?) ON DUPLICATE KEY UPDATE value = ?", [value, value]);

async function newAsset(extra: Record<string, string> = {}): Promise<number> {
  const made = await createAsset({ categoryId: String(category), name: `V1128 SA ${tag} ${++n}`, serialNo: `SA${tag}${n}`, initialStatus: "AVAILABLE", ...extra }, who.exec, { submit: true });
  if (!made.ok) throw new Error(made.message);
  return made.value.id;
}
const statusOf = async (id: number) => (await q<{ status: string }>("SELECT status FROM assets WHERE id = ?", [id]))[0]!.status;
async function allocate(assetId: number, to: AssetActor, expectedReturnOn?: string) {
  const result = await allocateAssets({ assetIds: [assetId], userId: to.id, ...(expectedReturnOn ? { expectedReturnOn } : {}) }, who.exec);
  if (!result.ok) throw new Error(result.message);
}

beforeAll(async () => {
  await setSwitch("ON");
  category = (await q<{ id: number }>("SELECT id FROM asset_categories WHERE code = 'ACCESSORY'"))[0]!.id;
  const department = await createDepartment(null);
  const make = async (key: Who, roles: string[]) => {
    const name = `V1128S ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department });
    who[key] = await actorFor({ id, name, roles });
  };
  await make("sa", ["USER", "SUPER_ADMIN"]);
  await make("admin", ["USER", "ASSET_IT_ADMIN"]);
  await make("exec", ["USER", "ASSET_IT_EXEC"]);
  await make("emp", ["USER"]);
  await make("emp2", ["USER"]);
  const setUp = await setUpApprovalTypes(who.admin);
  expect(setUp.ok, setUp.message).toBe(true);
});

afterAll(async () => {
  await setSwitch("ON");
  await getDbPool().end();
});

describe("Super Admin → Control → IT Assets: force status", () => {
  it("sets any status with a reason, closes the holder's allocation, records an SA_OVERRIDE event and an audit entry", async () => {
    const asset = await newAsset();
    await allocate(asset, who.emp);
    // ALLOCATED → AVAILABLE is not in the transition table; the override does it.
    const result = await forceAssetStatus(asset, { status: "AVAILABLE", reason: "Laptop found in the store room after the audit" }, who.sa);
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    expect(await statusOf(asset)).toBe("AVAILABLE");
    const allocations = await q<{ end_at: Date | null; end_reason: string | null; closed_by: number }>("SELECT end_at, end_reason, closed_by FROM asset_allocations WHERE asset_id = ?", [asset]);
    expect(allocations).toHaveLength(1); // history kept, closed
    expect(allocations[0]!.end_at).not.toBeNull();
    expect(allocations[0]!.end_reason).toBe("CORRECTION");
    expect(allocations[0]!.closed_by).toBe(who.sa.id);
    expect((await q<{ custodian_user_id: number | null }>("SELECT custodian_user_id FROM assets WHERE id = ?", [asset]))[0]!.custodian_user_id).toBeNull();
    const events = await q<{ from_status: string; to_status: string; actor_id: number; summary: string; payload_json: unknown }>("SELECT from_status, to_status, actor_id, summary, payload_json FROM asset_events WHERE asset_id = ? AND event_type = 'SA_OVERRIDE'", [asset]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ from_status: "ALLOCATED", to_status: "AVAILABLE", actor_id: who.sa.id });
    expect(events[0]!.summary).toContain("store room");
    const audit = await q<{ actor_user_id: number; metadata_json: unknown }>("SELECT actor_user_id, metadata_json FROM audit_logs WHERE action = 'SUPERADMIN_ASSET_OVERRIDE' AND entity_type = 'ASSET' AND entity_id = ?", [asset]);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor_user_id).toBe(who.sa.id);
    expect(JSON.stringify(audit[0]!.metadata_json)).toContain("store room");
  });

  it("UNDER_REPAIR keeps the holder; RETIRED / DISPOSED set their dates; back in service clears them", async () => {
    const asset = await newAsset();
    await allocate(asset, who.emp);
    expect((await forceAssetStatus(asset, { status: "UNDER_REPAIR", reason: "Repair started outside the system" }, who.sa)).ok).toBe(true);
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [asset]))[0]!.n).toBe(1);
    expect((await forceAssetStatus(asset, { status: "DISPOSED", reason: "Scrapped by the vendor last year" }, who.sa)).ok).toBe(true);
    const out = (await q<{ retired_at: Date | null; disposed_at: Date | null }>("SELECT retired_at, disposed_at FROM assets WHERE id = ?", [asset]))[0]!;
    expect(out.retired_at).not.toBeNull();
    expect(out.disposed_at).not.toBeNull();
    expect((await forceAssetStatus(asset, { status: "AVAILABLE", reason: "Disposal was recorded by mistake" }, who.sa)).ok).toBe(true);
    const back = (await q<{ retired_at: Date | null; disposed_at: Date | null }>("SELECT retired_at, disposed_at FROM assets WHERE id = ?", [asset]))[0]!;
    expect(back).toMatchObject({ retired_at: null, disposed_at: null });
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'SA_OVERRIDE'", [asset]))[0]!.n).toBe(3);
  });

  it("refuses a short reason, an unknown status, the same status, ALLOCATED with no holder, a draft and a stale page", async () => {
    const asset = await newAsset();
    expect(await forceAssetStatus(asset, { status: "MISSING", reason: "short" }, who.sa)).toMatchObject({ ok: false, code: "INVALID" });
    expect(await forceAssetStatus(asset, { status: "LOST", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "INVALID" });
    expect(await forceAssetStatus(asset, { status: "AVAILABLE", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "STATE" });
    expect(await forceAssetStatus(asset, { status: "ALLOCATED", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "STATE" });
    expect(await forceAssetStatus(asset, { status: "MISSING", reason: "Long enough reason here", expectedVersion: 999 }, who.sa)).toMatchObject({ ok: false, code: "CONFLICT" });
    const draft = await createAsset({ categoryId: String(category), name: `V1128 SA draft ${tag}` }, who.exec, { submit: false });
    expect(draft.ok).toBe(true);
    if (draft.ok) expect(await forceAssetStatus(draft.value.id, { status: "AVAILABLE", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "STATE" });
    expect(await statusOf(asset)).toBe("AVAILABLE");
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM asset_events WHERE asset_id = ? AND event_type = 'SA_OVERRIDE'", [asset]))[0]!.n).toBe(0);
  });

  it("anyone but a Super Admin gets Not found, and nothing changes (IT Admin included)", async () => {
    const asset = await newAsset();
    for (const actor of [who.admin, who.exec, who.emp]) {
      expect(await forceAssetStatus(asset, { status: "MISSING", reason: "I want to change it anyway" }, actor)).toMatchObject({ ok: false, code: "NOT_FOUND", message: "Not found." });
      expect(await archiveAssetForControl(asset, "I want to archive it anyway", actor)).toMatchObject({ ok: false, code: "NOT_FOUND" });
      expect(await loadAssetForControl(asset, actor)).toBeNull();
      expect(await searchAssetsForControl({ q: `V1128 SA ${tag}` }, actor)).toEqual([]);
    }
    expect(await statusOf(asset)).toBe("AVAILABLE");
    // An unknown id is the same plain answer.
    expect(await forceAssetStatus(999_999_999, { status: "MISSING", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "NOT_FOUND", message: "Not found." });
  });

  it("finds assets including drafts; archive only retired / disposed; archived is read-only until un-archived", async () => {
    const found = await searchAssetsForControl({ q: `V1128 SA`, state: "DRAFT" }, who.sa);
    expect(found.some((item) => item.isDraft)).toBe(true);
    const asset = await newAsset();
    expect(await archiveAssetForControl(asset, "Old asset, clearing the list", who.sa)).toMatchObject({ ok: false, code: "STATE" });
    expect((await forceAssetStatus(asset, { status: "RETIRED", reason: "Retired on paper in 2025" }, who.sa)).ok).toBe(true);
    expect((await archiveAssetForControl(asset, "Old asset, clearing the list", who.sa)).ok).toBe(true);
    expect(await forceAssetStatus(asset, { status: "AVAILABLE", reason: "Long enough reason here" }, who.sa)).toMatchObject({ ok: false, code: "STATE" });
    expect((await searchAssetsForControl({ q: `V1128 SA ${tag}`, state: "ARCHIVED" }, who.sa)).map((item) => item.id)).toContain(asset);
    expect((await archiveAssetForControl(asset, "Needed again for the audit", who.sa, false)).ok).toBe(true);
    const detail = await loadAssetForControl(asset, who.sa);
    expect(detail?.archivedAt).toBeNull();
    expect(detail?.recentOverrides.length).toBe(3);
    const types = (await q<{ event_type: string }>("SELECT event_type FROM asset_events WHERE asset_id = ? AND event_type LIKE 'SA%' ORDER BY id", [asset])).map((row) => row.event_type);
    expect(types).toEqual(["SA_OVERRIDE", "SA_ARCHIVED", "SA_UNARCHIVED"]);
  });
});

describe("Super Admin force-approve of an asset transfer request", () => {
  it("goes through the approval engine and applies the transfer (old allocation TRANSFERRED, new holder)", async () => {
    const asset = await newAsset();
    await allocate(asset, who.emp);
    const asked = await requestTransfer({ assetId: asset, toUserId: who.emp2.id, reason: "Moved to the other team" }, who.exec);
    expect(asked.ok, asked.ok ? "" : asked.message).toBe(true);
    if (!asked.ok) return;
    const requestId = (await q<{ request_id: number }>("SELECT request_id FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.request_id;
    // An IT Admin can't use Control.
    expect((await overrideRequestItem(requestId, { action: "FORCE_STATUS", status: "APPROVED", reason: "Approved by phone" }, { id: who.admin.id, name: who.admin.name, roles: who.admin.roles })).ok).toBe(false);
    expect((await q<{ user_id: number }>("SELECT user_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [asset]))[0]!.user_id).toBe(who.emp.id);

    const forced = await overrideRequestItem(requestId, { action: "FORCE_STATUS", status: "APPROVED", reason: "Approved by the CIO on the phone" }, { id: who.sa.id, name: who.sa.name, roles: who.sa.roles });
    expect(forced.ok, forced.ok ? "" : forced.message).toBe(true);
    expect((await q<{ status: string }>("SELECT status FROM approval_requests WHERE id = ?", [requestId]))[0]!.status).toBe("APPROVED");
    const rows = await q<{ user_id: number; end_reason: string | null }>("SELECT user_id, end_reason FROM asset_allocations WHERE asset_id = ? ORDER BY id", [asset]);
    expect(rows.map((row) => [row.user_id, row.end_reason])).toEqual([
      [who.emp.id, "TRANSFERRED"],
      [who.emp2.id, null],
    ]);
    expect((await q<{ custodian_user_id: number; status: string }>("SELECT custodian_user_id, status FROM assets WHERE id = ?", [asset]))[0]).toMatchObject({ custodian_user_id: who.emp2.id, status: "ALLOCATED" });
    expect((await q<{ status: string }>("SELECT status FROM asset_transfers WHERE id = ?", [asked.value.transferId]))[0]!.status).toBe("COMPLETED");
    expect((await q<{ outcome: string; applied_at: Date | null }>("SELECT outcome, applied_at FROM asset_approval_links WHERE request_id = ?", [requestId]))[0]).toMatchObject({ outcome: "APPROVED" });
  });
});

describe("calendar: the IT Assets source", () => {
  const range = { from: "2031-05-01", to: "2031-05-31" };

  it("an employee sees only the return dates of assets they hold; staff also see warranty ends; nothing with the switch off", async () => {
    const held = await newAsset({ warrantyEnd: "2031-05-15" });
    await allocate(held, who.emp, "2031-05-20");
    const other = await newAsset();
    await allocate(other, who.emp2, "2031-05-21");

    const mine = await assetCalendarEntries(who.emp, range);
    expect(mine.map((entry) => entry.type)).toEqual(["RETURN"]);
    expect(mine[0]).toMatchObject({ day: "2031-05-20", href: `/users/it-assets/${held}` });
    expect(mine[0]!.title).toContain("Return due");
    const theirs = await assetCalendarEntries(who.emp2, range);
    expect(theirs.every((entry) => entry.href !== `/users/it-assets/${held}`)).toBe(true);
    expect(theirs.some((entry) => entry.href === `/users/it-assets/${other}`)).toBe(true);

    const staff = await assetCalendarEntries(who.exec, range);
    expect(staff.some((entry) => entry.type === "WARRANTY" && entry.href === `/users/it-assets/${held}` && entry.day === "2031-05-15")).toBe(true);
    expect(staff.some((entry) => entry.type === "RETURN")).toBe(false); // the exec holds nothing
    // Outside the range: nothing.
    expect((await assetCalendarEntries(who.exec, { from: "2031-06-01", to: "2031-06-30" })).some((entry) => entry.href === `/users/it-assets/${held}`)).toBe(false);

    // Through the calendar page's loader.
    const state = parseView({ date: "2031-05-10", k: "asset" });
    const entries = await loadEntries({ id: who.emp.id, roles: who.emp.roles }, state, false);
    expect(entries.filter((entry) => entry.kind === "asset").map((entry) => entry.href)).toEqual([`/users/it-assets/${held}`]);

    await setSwitch("OFF");
    try {
      expect(await assetCalendarEntries(who.emp, range)).toEqual([]);
      expect(await assetCalendarEntries(who.exec, range)).toEqual([]);
      expect((await loadEntries({ id: who.emp.id, roles: who.emp.roles }, state, false)).filter((entry) => entry.kind === "asset")).toEqual([]);
    } finally {
      await setSwitch("ON");
    }
  });
});
