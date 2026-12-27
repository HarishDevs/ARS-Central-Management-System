import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { getAssetSettings, todayIndia } from "@/server/assets/core";
import { queueAssetMessages, type AssetMessage } from "@/server/assets/notify";
import { featureMode } from "@/server/settings/features";

// v1.128.0 (spec §11, §17; owner: reuse notifications, scheduled jobs, retry,
// logs): the IT Assets reminders, run by the job runner (automation
// "assetReminders"; the cron runs every 5 minutes, this works once per India
// day). Messages go through the notification outbox (in-app + email; the
// outbox's claim, retries and logs apply).
// - No duplicates: each reminder has a key (e.g. warranty:<asset>:<end date>)
//   claimed with INSERT IGNORE in asset_alert_sends; only a key claimed by
//   this run is sent, so a second run (or a second process) sends nothing.
//   The claim and the queued messages commit together.
// - One digest per kind and person (not one message per asset).
// - Escalation: a repair overdue by more than the overdue period again
//   (2 x when it has no due date) also goes to the IT Assets admins.
// - Feature switch OFF: nothing runs. IT_ONLY: only IT staff are told (no
//   holder reminders, as holders can't open the module).

type Row = RowDataPacket & Record<string, unknown>;
const RUN_TYPE = "RUN";

export interface ReminderItem {
  key: string;
  line: string; // one line of the digest
  path: string;
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
const dayOf = (value: unknown): string => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const tagName = (row: Row) => `${row.asset_tag ? `${String(row.asset_tag)} ` : ""}${String(row.name)}`;

async function holdersOf(roles: readonly string[], conn: PoolConnection): Promise<number[]> {
  const [rows] = await conn.query<(RowDataPacket & { id: number })[]>(
    "SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.active = TRUE AND r.code IN (?) ORDER BY u.id",
    [roles],
  );
  return rows.map((row) => Number(row.id));
}

// Claims the keys not sent before; returns the items this run owns.
async function claim(items: readonly ReminderItem[], type: string, conn: PoolConnection): Promise<ReminderItem[]> {
  const mine: ReminderItem[] = [];
  for (const item of items) {
    const [result] = await conn.query<ResultSetHeader>("INSERT IGNORE INTO asset_alert_sends (alert_key, alert_type) VALUES (?, ?)", [item.key.slice(0, 120), type]);
    if (result.affectedRows === 1) mine.push(item);
  }
  return mine;
}

async function markSent(items: readonly ReminderItem[], recipients: number, conn: PoolConnection): Promise<void> {
  if (items.length) await conn.query("UPDATE asset_alert_sends SET sent_to = ? WHERE alert_key IN (?)", [recipients, items.map((item) => item.key.slice(0, 120))]);
}

function digest(kind: string, title: string, items: readonly ReminderItem[], userIds: readonly number[], fallbackPath: string): AssetMessage[] {
  if (!items.length || !userIds.length) return [];
  const shown = items.slice(0, 25).map((item) => `- ${item.line}`);
  if (items.length > 25) shown.push(`…and ${items.length - 25} more.`);
  const path = items.length === 1 ? items[0]!.path : fallbackPath;
  return userIds.map((userId) => ({ eventType: "ASSET_REMINDER" as const, userId, title: `${title} (${items.length})`, message: `${kind}:\n${shown.join("\n")}`, path }));
}

export interface ReminderCounts {
  [key: string]: number | string;
}

// One kind of reminder: find, claim, queue — one transaction.
async function sendKind(
  type: string,
  find: (conn: PoolConnection) => Promise<ReminderItem[]>,
  build: (items: ReminderItem[], conn: PoolConnection) => Promise<{ messages: AssetMessage[]; recipients: number }>,
): Promise<{ claimed: number; outbox: number[] }> {
  return withTransaction(async (conn) => {
    const mine = await claim(await find(conn), type, conn);
    if (!mine.length) return { claimed: 0, outbox: [] };
    const { messages, recipients } = await build(mine, conn);
    await markSent(mine, recipients, conn);
    return { claimed: mine.length, outbox: await queueAssetMessages(messages, conn) };
  });
}

export async function runAssetReminders(options: { now?: Date; force?: boolean } = {}): Promise<ReminderCounts> {
  const mode = await featureMode("it_assets");
  if (mode === "OFF") return { skipped: "feature off" };
  const today = todayIndia(options.now);
  const pool = getDbPool();
  // Once per India day: the day's run key (released again if the run fails).
  const runKey = `run:${today}`;
  if (!options.force) {
    const [claimed] = await pool.query<ResultSetHeader>("INSERT IGNORE INTO asset_alert_sends (alert_key, alert_type) VALUES (?, ?)", [runKey, RUN_TYPE]);
    if (claimed.affectedRows !== 1) return { skipped: "already ran today" };
  }
  try {
    const settings = await getAssetSettings();
    const staffOnly = mode === "IT_ONLY";
    const counts: ReminderCounts = {};
    const outbox: number[] = [];
    const itPeople = async (conn: PoolConnection) => holdersOf(["ASSET_IT_ADMIN", "ASSET_IT_EXEC"], conn);
    const toIt = (kind: string, title: string, path: string) => async (items: ReminderItem[], conn: PoolConnection) => {
      const people = await itPeople(conn);
      return { messages: digest(kind, title, items, people, path), recipients: people.length };
    };
    const run = async (type: string, find: (conn: PoolConnection) => Promise<ReminderItem[]>, build: (items: ReminderItem[], conn: PoolConnection) => Promise<{ messages: AssetMessage[]; recipients: number }>) => {
      const done = await sendKind(type, find, build);
      counts[type] = done.claimed;
      outbox.push(...done.outbox);
    };

    // Warranty ending within the alert window.
    await run(
      "WARRANTY",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          "SELECT id, asset_tag, name, warranty_end FROM assets WHERE deleted_at IS NULL AND is_draft = FALSE AND status NOT IN ('RETIRED', 'DISPOSED') AND warranty_end BETWEEN ? AND ? ORDER BY warranty_end, id LIMIT 500",
          [today, addDays(today, settings.warrantyAlertDays)],
        );
        return rows.map((row) => ({ key: `warranty:${row.id}:${dayOf(row.warranty_end)}`, line: `${tagName(row)}: warranty ends ${dayOf(row.warranty_end)}`, path: `/users/it-assets/${row.id}` }));
      },
      toIt("Warranties ending soon", "Warranties ending soon", "/users/it-assets/reports?report=warranty"),
    );
    // AMC / extended warranty contracts ending.
    await run(
      "AMC",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          "SELECT ct.id, ct.contract_no, ct.kind, ct.end_date, v.name AS vendor FROM asset_contracts ct JOIN asset_vendors v ON v.id = ct.vendor_id WHERE ct.active = TRUE AND ct.end_date BETWEEN ? AND ? ORDER BY ct.end_date LIMIT 500",
          [today, addDays(today, settings.amcAlertDays)],
        );
        return rows.map((row) => ({ key: `amc:${row.id}:${dayOf(row.end_date)}`, line: `${String(row.contract_no)} (${String(row.vendor)}): ${String(row.kind) === "AMC" ? "AMC" : "extended warranty"} ends ${dayOf(row.end_date)}`, path: "/users/it-assets/contracts" }));
      },
      toIt("AMC and extended warranty contracts ending soon", "AMC contracts ending soon", "/users/it-assets/contracts"),
    );
    // Licence / subscription renewals.
    await run(
      "LICENCE",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          "SELECT id, license_no, name, kind, renewal_date FROM asset_licenses WHERE status = 'ACTIVE' AND renewal_date BETWEEN ? AND ? ORDER BY renewal_date LIMIT 500",
          [today, addDays(today, settings.licenseAlertDays)],
        );
        return rows.map((row) => ({ key: `licence:${row.id}:${dayOf(row.renewal_date)}`, line: `${String(row.license_no)} ${String(row.name)}: ${String(row.kind) === "SUBSCRIPTION" ? "subscription" : "licence"} renews ${dayOf(row.renewal_date)}`, path: "/users/it-assets/licences" }));
      },
      toIt("Licences and subscriptions renewing soon", "Renewals due soon", "/users/it-assets/reports?report=subscriptions"),
    );
    // Scheduled (preventive) maintenance due in the next 7 days or today.
    await run(
      "MAINT_DUE",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          `SELECT mt.id, mt.maint_no, mt.scheduled_on, a.asset_tag, a.name FROM asset_maintenance mt JOIN assets a ON a.id = mt.asset_id
            WHERE mt.status = 'OPEN' AND mt.kind <> 'REPAIR' AND mt.scheduled_on IS NOT NULL AND mt.scheduled_on <= ? ORDER BY mt.scheduled_on LIMIT 500`,
          [addDays(today, 7)],
        );
        return rows.map((row) => ({ key: `maint:${row.id}:${dayOf(row.scheduled_on)}`, line: `${String(row.maint_no)} ${tagName(row)}: scheduled ${dayOf(row.scheduled_on)}`, path: "/users/it-assets/maintenance" }));
      },
      toIt("Scheduled maintenance due", "Maintenance due", "/users/it-assets/maintenance"),
    );
    // Overdue repairs (and the escalation to IT admins).
    const overdueSql = `SELECT mt.id, mt.maint_no, mt.due_on, mt.created_at, a.asset_tag, a.name,
            COALESCE(mt.due_on, DATE(DATE_ADD(mt.created_at, INTERVAL ? DAY))) AS overdue_from
       FROM asset_maintenance mt JOIN assets a ON a.id = mt.asset_id
      WHERE mt.status IN ('OPEN', 'IN_PROGRESS') AND mt.kind = 'REPAIR' AND COALESCE(mt.due_on, DATE(DATE_ADD(mt.created_at, INTERVAL ? DAY))) < ?
      ORDER BY overdue_from LIMIT 500`;
    await run(
      "REPAIR_OVERDUE",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(overdueSql, [settings.maintenanceOverdueDays, settings.maintenanceOverdueDays, today]);
        return rows.map((row) => ({ key: `repair:${row.id}`, line: `${String(row.maint_no)} ${tagName(row)}: overdue since ${dayOf(row.overdue_from)}`, path: "/users/it-assets/maintenance" }));
      },
      toIt("Repairs overdue", "Repairs overdue", "/users/it-assets/maintenance"),
    );
    await run(
      "REPAIR_ESCALATION",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(overdueSql, [settings.maintenanceOverdueDays, settings.maintenanceOverdueDays, addDays(today, -settings.maintenanceOverdueDays)]);
        return rows.map((row) => ({ key: `repair-esc:${row.id}`, line: `${String(row.maint_no)} ${tagName(row)}: overdue since ${dayOf(row.overdue_from)} (escalated)`, path: "/users/it-assets/maintenance" }));
      },
      async (items, conn) => {
        const admins = await holdersOf(["ASSET_IT_ADMIN"], conn);
        return { messages: digest("Repairs long overdue (escalation)", "Escalation: repairs long overdue", items, admins, "/users/it-assets/maintenance"), recipients: admins.length };
      },
    );
    // Low stock: available (in stock) items of a category under its level; once a week per category.
    const week = `w${Math.floor(Date.parse(`${today}T00:00:00Z`) / (7 * 86_400_000))}`; // weeks since 1970
    await run(
      "LOW_STOCK",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          `SELECT c.id, c.name, c.low_stock_level, (SELECT COUNT(*) FROM assets a WHERE a.category_id = c.id AND a.deleted_at IS NULL AND a.is_draft = FALSE AND a.status = 'AVAILABLE') AS in_stock
             FROM asset_categories c WHERE c.active = TRUE AND c.low_stock_level IS NOT NULL HAVING in_stock < c.low_stock_level ORDER BY c.name`,
        );
        return rows.map((row) => ({ key: `stock:${row.id}:${week}`, line: `${String(row.name)}: ${Number(row.in_stock)} in stock (level ${Number(row.low_stock_level)})`, path: "/users/it-assets/register?status=AVAILABLE" }));
      },
      toIt("Stock below the set level", "Low stock", "/users/it-assets/register?status=AVAILABLE"),
    );
    // Handovers not acknowledged after 3 days: the holder, and IT.
    await run(
      "ACK_PENDING",
      async (conn) => {
        const [rows] = await conn.query<Row[]>(
          `SELECT h.id, h.handover_no, h.user_id, h.created_at, u.name AS holder FROM asset_handovers h JOIN users u ON u.id = h.user_id
            WHERE h.kind = 'ISSUE' AND h.acknowledged_at IS NULL AND h.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 DAY) AND u.active = TRUE
              AND EXISTS (SELECT 1 FROM asset_allocations al WHERE al.handover_id = h.id AND al.end_at IS NULL)
            ORDER BY h.id LIMIT 500`,
        );
        return rows.map((row) => ({ key: `ack:${row.id}`, line: `Handover ${String(row.handover_no)} to ${String(row.holder)}, issued ${dayOf(row.created_at)}`, path: `/users/it-assets/mine?handover=${row.id}`, holder: Number(row.user_id) }) as ReminderItem & { holder: number });
      },
      async (items, conn) => {
        const people = await itPeople(conn);
        const messages = digest("Handovers not acknowledged after 3 days", "Handovers waiting for acknowledgement", items, people, "/users/it-assets/movements");
        if (!staffOnly) {
          for (const item of items as (ReminderItem & { holder: number })[]) {
            messages.push({ eventType: "ASSET_REMINDER", userId: item.holder, title: "Please acknowledge the assets issued to you", message: `${item.line}. Please check the assets and acknowledge receipt in IT Assets.`, path: item.path });
          }
        }
        return { messages, recipients: people.length + (staffOnly ? 0 : 1) };
      },
    );
    counts.messages = outbox.length;
    if (outbox.length) {
      const { deliverOutbox } = await import("@/server/approvals/service");
      counts.delivered = await deliverOutbox(outbox); // anything not sent here is retried by the outbox step
    }
    return counts;
  } catch (error) {
    if (!options.force) await pool.query("DELETE FROM asset_alert_sends WHERE alert_key = ? AND alert_type = ?", [runKey, RUN_TYPE]);
    throw error;
  }
}
