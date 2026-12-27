import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { addWorkingDays } from "@/server/workflows/calendar";
import { AssetError, appendEvent, asResult, documentNumber, getAssetSettings, label, lockAsset, todayIndia, transition, type AssetResult, type LockedAsset } from "@/server/assets/core";
import { can, inScope } from "@/server/assets/permissions";
import { parseMoney, toDecimal } from "@/server/assets/money";
import { queueAssetMessages, sendQueued, type AssetMessage } from "@/server/assets/notify";
import { isIsoDate, MAINTENANCE_KINDS, parseHours, type MaintenanceKind } from "@/features/assets/ops/rules";
import { logError } from "@/lib/logging/logger";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §11): maintenance and repair, every record linked to an
// Asset ID. IT (capability "maintenance") opens, starts, updates, closes and
// cancels records; anyone may report a problem on an asset they (or their
// reporting tree) hold: that opens an OPEN repair record without touching the
// asset's status, and tells the IT team.
//
// Status changes go through transition(): REPAIR_START sends the asset to
// UNDER_REPAIR (the holder keeps the allocation), REPAIR_CLOSE sends it to
// UNDER_INSPECTION; IT's inspection then puts it back with the holder (open
// allocation) or in stock.
//
// CMS Ticketing (owner: "tickets for maintenance / repair linked to Asset
// IDs"): when IT Assets settings name a ticket form, each new record also
// raises a CMS ticket, linked by asset_maintenance.ticket_id. Raising runs
// after the record is committed: if it fails (no coordinator, Ticketing off,
// a required form field) the record stands, the failure is written to the
// asset's history and the message says so (never a false success); IT can
// try again from the record.

type Row = RowDataPacket & Record<string, unknown>;
const OPEN_STATES = ["OPEN", "IN_PROGRESS"] as const;
const day = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const clean = (value: string | null | undefined, max: number): string | null => {
  const text = (value ?? "").trim();
  return text ? text.slice(0, max) : null;
};

export interface OpenMaintenanceInput {
  assetId: number;
  kind?: string;
  complaint: string;
  technician?: string | null;
  vendorId?: number | null;
  scheduledOn?: string | null;
  dueOn?: string | null;
  sendForRepair?: boolean;
}

export interface MaintenanceOpened {
  id: number;
  maintNo: string;
  ticket: { id: number; ticketNo: string } | null;
  ticketProblem: string | null;
}

async function coveredOn(assetId: number, today: string, db: Queryable): Promise<boolean> {
  const [rows] = await db.query<Row[]>(
    `SELECT (SELECT COUNT(*) FROM assets WHERE id = ? AND warranty_end >= ?) +
            (SELECT COUNT(*) FROM asset_contract_items i JOIN asset_contracts c ON c.id = i.contract_id WHERE i.asset_id = ? AND c.active = TRUE AND c.start_date <= ? AND c.end_date >= ?) AS n`,
    [assetId, today, assetId, today, today],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function itStaff(db: Queryable): Promise<number[]> {
  const [rows] = await db.query<(RowDataPacket & { id: number })[]>(
    "SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code IN ('ASSET_IT_ADMIN', 'ASSET_IT_EXEC') AND u.active = TRUE",
  );
  return rows.map((row) => Number(row.id));
}

async function vendorOk(vendorId: number | null, db: Queryable): Promise<boolean> {
  if (vendorId === null) return true;
  const [rows] = await db.query<Row[]>("SELECT 1 FROM asset_vendors WHERE id = ? AND active = TRUE", [vendorId]);
  return rows.length > 0;
}

// Opens a record. Staff (maintenance) may also send the asset for repair at once.
export async function openMaintenance(input: OpenMaintenanceInput, actor: AssetActor): Promise<AssetResult<MaintenanceOpened>> {
  const staff = can(actor, "maintenance");
  const complaint = clean(input.complaint, 2000);
  const errors: Record<string, string> = {};
  if (!complaint || complaint.length < 5) errors.complaint = "Describe the problem or the work (at least 5 characters).";
  const kind = (staff ? (input.kind ?? "REPAIR") : "REPAIR").toUpperCase() as MaintenanceKind;
  if (!(MAINTENANCE_KINDS as readonly string[]).includes(kind)) errors.kind = "Choose the kind of work.";
  const scheduledOn = staff ? clean(input.scheduledOn, 10) : null;
  const dueOn = staff ? clean(input.dueOn, 10) : null;
  if (scheduledOn && !isIsoDate(scheduledOn)) errors.scheduledOn = "Use a real date.";
  if (dueOn && !isIsoDate(dueOn)) errors.dueOn = "Use a real date.";
  if (scheduledOn && dueOn && isIsoDate(scheduledOn) && isIsoDate(dueOn) && dueOn < scheduledOn) errors.dueOn = "The due date can't be before the scheduled date.";
  const vendorId = staff ? (input.vendorId ?? null) : null;
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  let outbox: number[] = [];
  const created = await asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      // Someone without the maintenance right may only report on an asset in their own scope.
      if (!staff && !inScope(actor.scope, asset.custodianUserId)) throw new AssetError("NOT_FOUND", "Not found.");
      if (asset.isDraft) throw new AssetError("STATE", `${label(asset)} is still a draft.`);
      if (asset.status === "DISPOSED" || asset.status === "RETIRED") throw new AssetError("STATE", `${label(asset)} is ${asset.status.toLowerCase()}: it can't be maintained.`);
      if (!(await vendorOk(vendorId, conn))) throw new AssetError("INVALID", "Check the highlighted fields.", { vendorId: "Choose an active vendor." });
      const today = todayIndia();
      const underWarranty = await coveredOn(asset.id, today, conn);
      const maintNo = await documentNumber("MNT", conn);
      const [result] = await conn.query<ResultSetHeader>(
        `INSERT INTO asset_maintenance (maint_no, asset_id, kind, complaint, reported_by, technician, vendor_id, status, under_warranty, scheduled_on, due_on, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)`,
        [maintNo, asset.id, kind, complaint, actor.id, staff ? clean(input.technician, 150) : null, vendorId, underWarranty, scheduledOn, dueOn, actor.id],
      );
      const id = result.insertId;
      await appendEvent(asset.id, { type: "MAINTENANCE_OPENED", summary: `${staff ? "Maintenance" : "Problem reported:"} ${maintNo} (${kind.toLowerCase()}) — ${complaint}`.slice(0, 500), actorId: actor.id, payload: { maintenanceId: id, maintNo, kind, underWarranty } }, conn);
      await recordAudit({ actorUserId: actor.id, action: staff ? "ASSET_MAINTENANCE_OPENED" : "ASSET_PROBLEM_REPORTED", entityType: "ASSET_MAINTENANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { maintNo, assetId: asset.id, kind } }, conn);
      if (staff && input.sendForRepair) await startOn(asset, id, maintNo, actor, conn);
      if (!staff) {
        const messages: AssetMessage[] = (await itStaff(conn))
          .filter((userId) => userId !== actor.id)
          .map((userId) => ({ eventType: "ASSET_REPAIR", userId, title: `Problem reported on ${label(asset)}`, message: `${actor.name} reported a problem on ${label(asset)} (${maintNo}): ${complaint}`, path: `/users/it-assets/maintenance/${id}` }));
        outbox = await queueAssetMessages(messages, conn);
      }
      return { id, maintNo, assetLabel: label(asset), dueOn };
    }),
  );
  if (!created.ok) return created;
  await sendQueued(outbox);
  const linked = await raiseLinkedTicket(created.value.id, actor);
  const value: MaintenanceOpened = { id: created.value.id, maintNo: created.value.maintNo, ticket: linked.ticket, ticketProblem: linked.problem };
  const base = staff ? `${created.value.maintNo} opened.` : `Problem reported (${created.value.maintNo}). The IT team has been told.`;
  const message = linked.ticket ? `${base} Ticket ${linked.ticket.ticketNo} raised and linked.` : linked.problem ? `${base} The CMS ticket couldn't be raised: ${linked.problem} The maintenance record is saved; IT can try the ticket again from it.` : base;
  return { ok: true, value, message };
}

// Raises (or retries) the linked CMS ticket. Never throws: the outcome is
// written to the asset's history either way.
export async function raiseLinkedTicket(maintenanceId: number, actor: AssetActor): Promise<{ ticket: { id: number; ticketNo: string } | null; problem: string | null }> {
  const settings = await getAssetSettings();
  if (!settings.maintenanceTicketTypeId) return { ticket: null, problem: null };
  const db = getDbPool();
  const [rows] = await db.query<Row[]>("SELECT m.id, m.maint_no, m.asset_id, m.kind, m.complaint, m.due_on, m.ticket_id, a.asset_tag, a.name FROM asset_maintenance m JOIN assets a ON a.id = m.asset_id WHERE m.id = ?", [maintenanceId]);
  const row = rows[0];
  if (!row) return { ticket: null, problem: "The maintenance record wasn't found." };
  if (row.ticket_id) {
    const [tickets] = await db.query<Row[]>("SELECT id, ticket_no FROM tickets WHERE id = ?", [row.ticket_id]);
    return { ticket: tickets[0] ? { id: Number(tickets[0].id), ticketNo: String(tickets[0].ticket_no) } : null, problem: null };
  }
  const assetLabel = `${row.asset_tag ?? ""} ${String(row.name)}`.trim();
  let problem: string | null = null;
  let ticket: { id: number; ticketNo: string } | null = null;
  try {
    const { raiseTicket } = await import("@/server/tickets/service");
    const today = todayIndia();
    const due = day(row.due_on);
    const requiredOn = due && due >= today ? due : addWorkingDays(today, 3, await loadWorkingCalendar());
    const result = await raiseTicket(
      {
        typeId: settings.maintenanceTicketTypeId,
        title: `${String(row.kind) === "REPAIR" ? "Repair" : "Maintenance"} ${String(row.maint_no)}: ${assetLabel}`.slice(0, 200),
        description: `Asset ID: ${row.asset_tag ?? "(no Asset ID)"}\nAsset: ${String(row.name)}\nMaintenance record: ${String(row.maint_no)} (${String(row.kind).toLowerCase()})\nProblem: ${String(row.complaint)}\nOpen in IT Assets: /users/it-assets/maintenance/${maintenanceId}`,
        priority: "NORMAL",
        requiredOn,
        fields: {},
        files: [],
        submissionKey: `asset-mnt-${maintenanceId}`,
      },
      { id: actor.id, name: actor.name, roles: actor.roles, sessionId: actor.sessionId ?? undefined, ipAddress: actor.ipAddress },
    );
    if (result.ok) ticket = { id: result.value.id, ticketNo: result.value.ticketNo };
    else {
      problem = result.fieldErrors && Object.keys(result.fieldErrors).length ? `${result.message} (${Object.values(result.fieldErrors).join(" ")})` : result.message;
      // The same submission key twice (a retry after a lost answer): find the ticket it made.
      if (/already raised/i.test(result.message)) {
        const [found] = await db.query<Row[]>("SELECT id, ticket_no FROM tickets WHERE requester_id = ? AND submission_key = ? LIMIT 1", [actor.id, `asset-mnt-${maintenanceId}`]);
        if (found[0]) {
          ticket = { id: Number(found[0].id), ticketNo: String(found[0].ticket_no) };
          problem = null;
        }
      }
    }
  } catch (error) {
    logError("it-assets: maintenance ticket failed", error);
    problem = "Ticketing didn't answer.";
  }
  try {
    await withTransaction(async (conn) => {
      if (ticket) await conn.query("UPDATE asset_maintenance SET ticket_id = ? WHERE id = ? AND ticket_id IS NULL", [ticket.id, maintenanceId]);
      await appendEvent(
        Number(row.asset_id),
        ticket
          ? { type: "MAINTENANCE_TICKET_LINKED", summary: `Ticket ${ticket.ticketNo} raised for ${String(row.maint_no)}`, actorId: actor.id, payload: { maintenanceId, ticketId: ticket.id, ticketNo: ticket.ticketNo } }
          : { type: "MAINTENANCE_TICKET_FAILED", summary: `The CMS ticket for ${String(row.maint_no)} couldn't be raised: ${problem ?? ""}`.slice(0, 500), actorId: actor.id, payload: { maintenanceId, problem } },
        conn,
      );
      await recordAudit({ actorUserId: actor.id, action: ticket ? "ASSET_MAINTENANCE_TICKET_LINKED" : "ASSET_MAINTENANCE_TICKET_FAILED", entityType: "ASSET_MAINTENANCE", entityId: maintenanceId, result: ticket ? "SUCCESS" : "FAILURE", sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: ticket ? { ticketNo: ticket.ticketNo } : { problem } }, conn);
    });
  } catch (error) {
    logError("it-assets: recording the ticket outcome failed", error);
  }
  return { ticket, problem };
}

export async function retryMaintenanceTicket(id: number, actor: AssetActor): Promise<AssetResult<{ ticketNo: string }>> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  const settings = await getAssetSettings();
  if (!settings.maintenanceTicketTypeId) return { ok: false, code: "STATE", message: "No ticket form is chosen in IT Assets settings." };
  const [rows] = await getDbPool().query<Row[]>("SELECT id, status FROM asset_maintenance WHERE id = ?", [id]);
  if (!rows[0]) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  const outcome = await raiseLinkedTicket(id, actor);
  if (outcome.ticket) return { ok: true, value: { ticketNo: outcome.ticket.ticketNo }, message: `Ticket ${outcome.ticket.ticketNo} is linked.` };
  return { ok: false, code: "STATE", message: `The ticket couldn't be raised: ${outcome.problem ?? "unknown reason"}` };
}

// UNDER_REPAIR via REPAIR_START (from AVAILABLE, ALLOCATED or DAMAGED); an
// asset already under repair (e.g. sent there by an inspection) stays there.
async function startOn(asset: LockedAsset, maintenanceId: number, maintNo: string, actor: AssetActor, conn: PoolConnection): Promise<void> {
  const before = asset.status;
  if (asset.status !== "UNDER_REPAIR") {
    await transition(asset, "REPAIR_START", actor, conn, { summary: `Sent for repair (${maintNo})`, payload: { maintenanceId, maintNo } });
  }
  await conn.query("UPDATE asset_maintenance SET status = 'IN_PROGRESS', started_at = UTC_TIMESTAMP(), status_before = COALESCE(status_before, ?) WHERE id = ?", [before, maintenanceId]);
}

async function lockMaintenance(id: number, conn: PoolConnection): Promise<Row> {
  const [rows] = await conn.query<Row[]>("SELECT * FROM asset_maintenance WHERE id = ? FOR UPDATE", [id]);
  if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
  return rows[0];
}

export async function startRepair(id: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        // Asset first, then the record (the same order as openMaintenance: no deadlock).
        const [peek] = await conn.query<Row[]>("SELECT asset_id FROM asset_maintenance WHERE id = ?", [id]);
        if (!peek[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const asset = await lockAsset(Number(peek[0].asset_id), conn);
        const record = await lockMaintenance(id, conn);
        if (record.status === "IN_PROGRESS") return undefined; // already started: the same click twice is fine
        if (record.status !== "OPEN") throw new AssetError("STATE", `This record is ${String(record.status).toLowerCase()}.`);
        await startOn(asset, id, String(record.maint_no), actor, conn);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_MAINTENANCE_STARTED", entityType: "ASSET_MAINTENANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { maintNo: record.maint_no, assetStatusBefore: asset.status } }, conn);
        return undefined;
      }),
    "Repair started: the asset is under repair (its holder keeps the allocation).",
  );
}

export interface MaintenanceUpdate {
  technician?: string | null;
  vendorId?: number | null;
  parts?: string | null;
  cost?: string | null;
  downtimeHours?: string | null;
  dueOn?: string | null;
  scheduledOn?: string | null;
}

function checkUpdate(input: MaintenanceUpdate, mayMoney: boolean): { set: Record<string, unknown>; errors: Record<string, string> } {
  const set: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  if (input.technician !== undefined) set.technician = clean(input.technician, 150);
  if (input.vendorId !== undefined) set.vendor_id = input.vendorId;
  if (input.parts !== undefined) set.parts = clean(input.parts, 1000);
  if (input.cost !== undefined && mayMoney) {
    const text = clean(input.cost, 20);
    const value = text === null ? 0n : parseMoney(text);
    if (value === null || value < 0n) errors.cost = "Use an amount like 2500 or 2500.50.";
    else set.cost = toDecimal(value);
  }
  if (input.downtimeHours !== undefined) {
    const text = clean(input.downtimeHours, 10);
    if (text === null) set.downtime_hours = null;
    else {
      const hours = parseHours(text);
      if (hours === null) errors.downtimeHours = "Use hours like 4 or 12.5.";
      else set.downtime_hours = hours;
    }
  }
  for (const [field, column] of [
    ["dueOn", "due_on"],
    ["scheduledOn", "scheduled_on"],
  ] as const) {
    if (input[field] === undefined) continue;
    const text = clean(input[field], 10);
    if (text && !isIsoDate(text)) errors[field] = "Use a real date.";
    else set[column] = text;
  }
  return { set, errors };
}

export async function updateMaintenance(id: number, input: MaintenanceUpdate, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  const { set, errors } = checkUpdate(input, can(actor, "view_financial"));
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const record = await lockMaintenance(id, conn);
        if (!OPEN_STATES.includes(record.status as (typeof OPEN_STATES)[number])) throw new AssetError("STATE", `This record is ${String(record.status).toLowerCase()}: it can't be changed.`);
        if ("vendor_id" in set && !(await vendorOk(set.vendor_id as number | null, conn))) throw new AssetError("INVALID", "Check the highlighted fields.", { vendorId: "Choose an active vendor." });
        const keys = Object.keys(set);
        if (!keys.length) return undefined;
        await conn.query(`UPDATE asset_maintenance SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => set[k]), id]);
        await appendEvent(Number(record.asset_id), { type: "MAINTENANCE_UPDATED", summary: `${String(record.maint_no)} updated (${keys.map((k) => k.replace(/_/g, " ")).filter((k) => k !== "cost").join(", ") || "details"})`, actorId: actor.id, payload: { maintenanceId: id, fields: keys } }, conn);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_MAINTENANCE_UPDATED", entityType: "ASSET_MAINTENANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { fields: keys } }, conn);
        return undefined;
      }),
    "Saved.",
  );
}

// After a record ends, the asset leaves UNDER_REPAIR (REPAIR_CLOSE ->
// UNDER_INSPECTION) unless another record on it is still in progress.
async function releaseIfLast(asset: LockedAsset, id: number, maintNo: string, actor: AssetActor, conn: PoolConnection, outcome: "closed" | "cancelled"): Promise<boolean> {
  if (asset.status !== "UNDER_REPAIR") return false;
  const [others] = await conn.query<Row[]>("SELECT 1 FROM asset_maintenance WHERE asset_id = ? AND id <> ? AND status = 'IN_PROGRESS' LIMIT 1", [asset.id, id]);
  if (others.length) return false;
  await transition(asset, "REPAIR_CLOSE", actor, conn, { summary: `Repair ${maintNo} ${outcome}; waiting for IT's inspection`, payload: { maintenanceId: id, maintNo } });
  return true;
}

export async function closeMaintenance(id: number, input: { resolution: string; parts?: string | null; cost?: string | null; downtimeHours?: string | null }, actor: AssetActor): Promise<AssetResult<{ toInspection: boolean }>> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  const resolution = clean(input.resolution, 2000);
  const { set, errors } = checkUpdate({ parts: input.parts, cost: input.cost, downtimeHours: input.downtimeHours }, can(actor, "view_financial"));
  if (!resolution || resolution.length < 3) errors.resolution = "Say what was done (at least 3 characters).";
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const [peek] = await conn.query<Row[]>("SELECT asset_id FROM asset_maintenance WHERE id = ?", [id]);
      if (!peek[0]) throw new AssetError("NOT_FOUND", "Not found.");
      const asset = await lockAsset(Number(peek[0].asset_id), conn);
      const record = await lockMaintenance(id, conn);
      if (!OPEN_STATES.includes(record.status as (typeof OPEN_STATES)[number])) throw new AssetError("STATE", `This record is already ${String(record.status).toLowerCase()}.`);
      Object.assign(set, { resolution, status: "CLOSED", closed_at: new Date(), closed_by: actor.id });
      const keys = Object.keys(set);
      await conn.query(`UPDATE asset_maintenance SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => set[k]), id]);
      await appendEvent(asset.id, { type: "MAINTENANCE_CLOSED", summary: `${String(record.maint_no)} closed: ${resolution}`.slice(0, 500), actorId: actor.id, payload: { maintenanceId: id, maintNo: record.maint_no } }, conn);
      const toInspection = await releaseIfLast(asset, id, String(record.maint_no), actor, conn, "closed");
      await recordAudit({ actorUserId: actor.id, action: "ASSET_MAINTENANCE_CLOSED", entityType: "ASSET_MAINTENANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { maintNo: record.maint_no, toInspection } }, conn);
      return { toInspection };
    }),
  );
  if (result.ok) result.message = result.value.toInspection ? "Repair closed. The asset now waits for IT's inspection before it goes back to its holder or to stock." : "Closed.";
  return result;
}

export async function cancelMaintenance(id: number, reason: string, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  const why = clean(reason, 500);
  if (!why || why.length < 3) return { ok: false, code: "INVALID", message: "Say why it is cancelled.", fieldErrors: { reason: "Say why (at least 3 characters)." } };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [peek] = await conn.query<Row[]>("SELECT asset_id FROM asset_maintenance WHERE id = ?", [id]);
        if (!peek[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const asset = await lockAsset(Number(peek[0].asset_id), conn);
        const record = await lockMaintenance(id, conn);
        if (!OPEN_STATES.includes(record.status as (typeof OPEN_STATES)[number])) throw new AssetError("STATE", `This record is already ${String(record.status).toLowerCase()}.`);
        await conn.query("UPDATE asset_maintenance SET status = 'CANCELLED', resolution = ?, closed_at = UTC_TIMESTAMP(), closed_by = ? WHERE id = ?", [`Cancelled: ${why}`, actor.id, id]);
        await appendEvent(asset.id, { type: "MAINTENANCE_CANCELLED", summary: `${String(record.maint_no)} cancelled: ${why}`.slice(0, 500), actorId: actor.id, payload: { maintenanceId: id } }, conn);
        await releaseIfLast(asset, id, String(record.maint_no), actor, conn, "cancelled");
        await recordAudit({ actorUserId: actor.id, action: "ASSET_MAINTENANCE_CANCELLED", entityType: "ASSET_MAINTENANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { reason: why } }, conn);
        return undefined;
      }),
    "Cancelled.",
  );
}

// ---------------------------------------------------------------- reading
export interface MaintenanceRow {
  id: number;
  maintNo: string;
  assetId: number;
  assetTag: string | null;
  assetName: string;
  assetStatus: string;
  kind: string;
  status: string;
  complaint: string;
  reportedByName: string | null;
  reportedBy: number | null;
  technician: string | null;
  vendorId: number | null;
  vendorName: string | null;
  ticketId: number | null;
  ticketNo: string | null;
  ticketStatus: string | null;
  underWarranty: boolean;
  scheduledOn: string | null;
  dueOn: string | null;
  startedAt: Date | null;
  closedAt: Date | null;
  resolution: string | null;
  parts: string | null;
  cost: string | null; // null when withheld (no view_financial)
  downtimeHours: string | null;
  statusBefore: string | null;
  overdue: boolean;
  createdAt: Date;
}

export interface MaintenanceFilter {
  state?: "open" | "closed" | "overdue" | "all";
  kind?: string;
  vendorId?: number | null;
  assetId?: number | null;
  q?: string;
}

const SELECT = `SELECT m.*, a.asset_tag, a.name AS asset_name, a.status AS asset_status, ru.name AS reported_by_name, v.name AS vendor_name, t.ticket_no, t.status AS ticket_status
  FROM asset_maintenance m
  JOIN assets a ON a.id = m.asset_id
  LEFT JOIN users ru ON ru.id = m.reported_by
  LEFT JOIN asset_vendors v ON v.id = m.vendor_id
  LEFT JOIN tickets t ON t.id = m.ticket_id`;

// Overdue in SQL, the same rule as isMaintenanceOverdue (India dates).
const OVERDUE_SQL = `(m.status IN ('OPEN', 'IN_PROGRESS') AND ((m.due_on IS NOT NULL AND m.due_on < ?) OR (m.due_on IS NULL AND DATE(DATE_ADD(m.created_at, INTERVAL 330 MINUTE)) < DATE_SUB(?, INTERVAL ? DAY))))`;

function toRow(row: Row, mayMoney: boolean, overdue: boolean): MaintenanceRow {
  return {
    id: Number(row.id),
    maintNo: String(row.maint_no),
    assetId: Number(row.asset_id),
    assetTag: (row.asset_tag as string | null) ?? null,
    assetName: String(row.asset_name),
    assetStatus: String(row.asset_status),
    kind: String(row.kind),
    status: String(row.status),
    complaint: String(row.complaint),
    reportedByName: (row.reported_by_name as string | null) ?? null,
    reportedBy: row.reported_by === null ? null : Number(row.reported_by),
    technician: (row.technician as string | null) ?? null,
    vendorId: row.vendor_id === null ? null : Number(row.vendor_id),
    vendorName: (row.vendor_name as string | null) ?? null,
    ticketId: row.ticket_id === null ? null : Number(row.ticket_id),
    ticketNo: (row.ticket_no as string | null) ?? null,
    ticketStatus: (row.ticket_status as string | null) ?? null,
    underWarranty: Boolean(row.under_warranty),
    scheduledOn: day(row.scheduled_on),
    dueOn: day(row.due_on),
    startedAt: (row.started_at as Date | null) ?? null,
    closedAt: (row.closed_at as Date | null) ?? null,
    resolution: (row.resolution as string | null) ?? null,
    parts: (row.parts as string | null) ?? null,
    cost: mayMoney ? String(row.cost) : null,
    downtimeHours: row.downtime_hours === null ? null : String(row.downtime_hours),
    statusBefore: (row.status_before as string | null) ?? null,
    overdue,
    createdAt: row.created_at as Date,
  };
}

// Staff (view_all) see every record; anyone else only the records they reported.
export async function listMaintenance(filter: MaintenanceFilter, actor: AssetActor, db: Queryable = getDbPool()): Promise<MaintenanceRow[]> {
  const settings = await getAssetSettings(db);
  const today = todayIndia();
  const parts = ["a.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (!can(actor, "view_all")) {
    parts.push("m.reported_by = ?");
    params.push(actor.id);
  }
  const state = filter.state ?? "open";
  if (state === "open") parts.push("m.status IN ('OPEN', 'IN_PROGRESS')");
  else if (state === "closed") parts.push("m.status IN ('CLOSED', 'CANCELLED')");
  else if (state === "overdue") {
    parts.push(OVERDUE_SQL);
    params.push(today, today, settings.maintenanceOverdueDays);
  }
  if (filter.kind && (MAINTENANCE_KINDS as readonly string[]).includes(filter.kind)) {
    parts.push("m.kind = ?");
    params.push(filter.kind);
  }
  if (filter.vendorId) {
    parts.push("m.vendor_id = ?");
    params.push(filter.vendorId);
  }
  if (filter.assetId) {
    parts.push("m.asset_id = ?");
    params.push(filter.assetId);
  }
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push("(m.maint_no LIKE ? OR a.asset_tag LIKE ? OR a.name LIKE ? OR m.complaint LIKE ?)");
    params.push(like, like, like, like);
  }
  const [rows] = await db.query<Row[]>(`SELECT x.*, ${OVERDUE_SQL.replace(/m\./g, "x.")} AS is_overdue FROM (${SELECT} WHERE ${parts.join(" AND ")} ORDER BY m.id DESC LIMIT 500) x ORDER BY x.id DESC`, [today, today, settings.maintenanceOverdueDays, ...params]);
  const mayMoney = can(actor, "view_financial");
  return rows.map((row) => toRow(row, mayMoney, Boolean(row.is_overdue)));
}

// Not found (null) for an id the viewer may not see.
export async function getMaintenance(id: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<MaintenanceRow | null> {
  const settings = await getAssetSettings(db);
  const today = todayIndia();
  const [rows] = await db.query<Row[]>(`SELECT x.*, ${OVERDUE_SQL.replace(/m\./g, "x.")} AS is_overdue FROM (${SELECT} WHERE m.id = ? AND a.deleted_at IS NULL) x`, [today, today, settings.maintenanceOverdueDays, id]);
  const row = rows[0];
  if (!row) return null;
  if (!can(actor, "view_all") && Number(row.reported_by) !== actor.id) return null;
  return toRow(row, can(actor, "view_financial"), Boolean(row.is_overdue));
}

// The asset a "report a problem" / "new record" form is for, if the viewer may use it.
export async function maintenanceTarget(assetId: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<{ id: number; assetTag: string | null; name: string; status: string; custodianName: string | null } | null> {
  const [rows] = await db.query<Row[]>("SELECT a.id, a.asset_tag, a.name, a.status, a.is_draft, a.custodian_user_id, u.name AS custodian_name FROM assets a LEFT JOIN users u ON u.id = a.custodian_user_id WHERE a.id = ? AND a.deleted_at IS NULL", [assetId]);
  const row = rows[0];
  if (!row || row.is_draft) return null;
  if (!can(actor, "maintenance") && !inScope(actor.scope, row.custodian_user_id === null ? null : Number(row.custodian_user_id))) return null;
  return { id: Number(row.id), assetTag: (row.asset_tag as string | null) ?? null, name: String(row.name), status: String(row.status), custodianName: (row.custodian_name as string | null) ?? null };
}

// The "open a record" page accepts an Asset ID typed by staff.
export async function assetIdByTag(tag: string, db: Queryable = getDbPool()): Promise<number | null> {
  const clean = tag.trim().toUpperCase().slice(0, 40);
  if (!clean) return null;
  const [rows] = await db.query<Row[]>("SELECT id FROM assets WHERE asset_tag = ? AND deleted_at IS NULL", [clean]);
  return rows[0] ? Number(rows[0].id) : null;
}
