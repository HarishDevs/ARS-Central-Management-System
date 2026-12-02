import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { peopleScopeSql } from "@/lib/db/repositories/analytics-center.repository";
import { averageOf, countBuckets, medianOf, rate, type AgeBucket } from "@/server/analytics/center";
import { bucketKey, buckets, grainFor, type Grain, type Period } from "@/server/analytics/periods";
import type { Scope, Viewer } from "@/server/analytics/scope";
import type {
  InfoBasis,
  InfoChannel,
  InfoDeliverySort,
  InfoDeliveryView,
  InfoEmployeeSort,
  InfoItemSort,
  InfoRecipientSort,
  InfoRecipientView,
  InfoStateKey,
  InfoView,
} from "@/server/analytics/modules/information/spec";

// v1.103.0 (D-558..D-560; owner's Analytics brief §7 "04 Information
// Analytics"): the SQL of the Information Analytics module. Every query is
// limited to the viewer's Analytics scope on the server:
//  - records (and their notices) by the SENDER (info_items.created_by): MINE =
//    sent by the person; My team = sent by anyone in the whole reporting line
//    below them (scope.teamIds, D-538); My department(s) = sent by their
//    people; Whole organisation = everything (IT);
//  - acknowledgement rankings and the pending list of the Acknowledgement
//    Performance tab by the RECIPIENT (basis "received", D-559).
// Filters (type, sender, sender's department, acknowledgement required) only
// narrow. Information has no Super Admin bin (no deleted_at); drafts never
// count as published. Privacy (D-560): a record's title is shown to its sender
// and IT only (as before, v1.12.0); a recipient's name is shown to the
// sender, IT, or when the recipient is inside the viewer's own people scope,
// otherwise the row stays (so every count equals its list) with the name
// masked. Times are UTC in the database; the period's India days arrive as UTC
// instants [from, to); `today` is the India date (YYYY-MM-DD) for the
// effective / expiry dates.
type Row = RowDataPacket & Record<string, unknown>;
type Sql = { sql: string; params: unknown[] };
const num = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) => (value === null || value === undefined ? null : String(value));
const orNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
const INDIA_DAY = (column: string) => `DATE_FORMAT(DATE(DATE_ADD(${column}, INTERVAL 330 MINUTE)), '%Y-%m-%d')`;
const PUBLISHED_STATUSES = "i.status IN ('PUBLISHED', 'WITHDRAWN', 'ARCHIVED')";
const LIVE_STATUSES = "i.status IN ('PUBLISHED', 'ARCHIVED')";

async function query(sql: string, params: unknown[]): Promise<Row[]> {
  const [rows] = await getDbPool().query<Row[]>(sql, params);
  return rows;
}

const isAdmin = (viewer: Viewer) => viewer.roles.includes("IT_ADMIN") || viewer.roles.includes("SUPER_ADMIN");

// The lifecycle state now (same rule as infoLifecycle in the spec).
export const STATE_SQL = "(CASE WHEN i.status = 'PUBLISHED' AND i.expires_on < ? THEN 'EXPIRED' WHEN i.status = 'PUBLISHED' AND i.effective_on > ? THEN 'SCHEDULED' WHEN i.status = 'PUBLISHED' THEN 'ACTIVE' ELSE i.status END)";
const stateParams = (today: string) => [today, today];

// ---- Filters --------------------------------------------------------------------
export interface InfoFilter {
  typeId: number | null;
  senderId: number | null;
  departmentId: number | null; // the sender's department; 0 = none
  ackRequired: "yes" | "no" | null;
}

export function infoFilterCondition(filter: InfoFilter): Sql {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (filter.typeId) {
    parts.push("i.type_version_id IN (SELECT ftv.id FROM module_type_versions ftv WHERE ftv.type_id = ?)");
    params.push(filter.typeId);
  }
  if (filter.senderId) {
    parts.push("i.created_by = ?");
    params.push(filter.senderId);
  }
  if (filter.departmentId === 0) parts.push("ic.department_id IS NULL");
  else if (filter.departmentId) {
    parts.push("ic.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.ackRequired === "yes") parts.push("i.ack_required = TRUE");
  if (filter.ackRequired === "no") parts.push("i.ack_required = FALSE");
  return { sql: parts.length ? parts.join(" AND ") : "TRUE", params };
}

// Records in scope: by the sender (ic), narrowed by the filters.
function senderScoped(scope: Scope, viewer: Viewer, filter: InfoFilter): Sql {
  const s = peopleScopeSql(scope, viewer, "ic");
  const f = infoFilterCondition(filter);
  return { sql: `(${s.sql}) AND (${f.sql})`, params: [...s.params, ...f.params] };
}

// A recipient's name may be shown: IT, the record's sender, or the recipient is in the viewer's people scope.
function visibleRecipient(scope: Scope, viewer: Viewer, recipientAlias: string): Sql {
  if (isAdmin(viewer)) return { sql: "TRUE", params: [] };
  const people = peopleScopeSql(scope, viewer, recipientAlias);
  return { sql: `(i.created_by = ? OR ${recipientAlias}.id = ? OR (${people.sql}))`, params: [viewer.id, viewer.id, ...people.params] };
}

// A record's title may be shown: IT or its sender.
function visibleTitle(viewer: Viewer): Sql {
  return isAdmin(viewer) ? { sql: "TRUE", params: [] } : { sql: "(i.created_by = ?)", params: [viewer.id] };
}

// ---- Record lists -----------------------------------------------------------------
export function itemViewCondition(view: InfoView, from: Date, to: Date): Sql {
  switch (view) {
    case "published":
      return { sql: `${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ?`, params: [from, to] };
    case "ack_required":
      return { sql: `${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ? AND i.ack_required = TRUE`, params: [from, to] };
    case "withdrawn":
      return { sql: "i.status = 'WITHDRAWN' AND i.withdrawn_at >= ? AND i.withdrawn_at < ?", params: [from, to] };
    case "low_ack":
      return { sql: "i.ack_required = TRUE AND i.status = 'PUBLISHED' AND i.published_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)", params: [] };
    case "all":
      return { sql: "TRUE", params: [] };
  }
}

export interface InfoItemRow {
  id: number;
  infoNo: string;
  title: string | null; // null = not shown to this viewer (sender and IT only)
  type: string;
  sender: string;
  status: string;
  state: InfoStateKey;
  ackRequired: boolean;
  publishedAt: Date | null;
  expiresOn: string | null;
  recipients: number;
  acknowledged: number | null; // null when no acknowledgement is asked
  pending: number | null;
  ackRate: number | null;
  opened: number;
}

const RECIPIENT_TOTALS = "LEFT JOIN (SELECT info_id, COUNT(*) AS n, SUM(acknowledged_at IS NOT NULL) AS acked, SUM(read_at IS NOT NULL) AS readn FROM info_recipients GROUP BY info_id) rs ON rs.info_id = i.id";
const ITEM_SORT: Record<InfoItemSort, string> = {
  number: "i.info_no",
  title: "shown_title",
  type: "mt.name",
  sender: "ic.name",
  published: "i.published_at",
  recipients: "COALESCE(rs.n, 0)",
  acked: "CASE WHEN i.ack_required THEN COALESCE(rs.acked, 0) END",
  pending: "CASE WHEN i.ack_required THEN COALESCE(rs.n, 0) - COALESCE(rs.acked, 0) END",
  rate: "CASE WHEN i.ack_required AND rs.n > 0 THEN rs.acked / rs.n END",
  state: "state",
  expires: "i.expires_on",
};

export interface ItemOptions {
  view: InfoView;
  state: InfoStateKey | null;
  from: Date;
  to: Date;
  today: string;
  filter: InfoFilter;
  q: string;
  sort: InfoItemSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

function itemWhere(scope: Scope, viewer: Viewer, options: Omit<ItemOptions, "sort" | "dir" | "offset" | "limit">): Sql {
  const s = senderScoped(scope, viewer, options.filter);
  const view = itemViewCondition(options.view, options.from, options.to);
  const parts = [s.sql, view.sql];
  const params = [...s.params, ...view.params];
  if (options.state) {
    parts.push(`${STATE_SQL} = ?`);
    params.push(...stateParams(options.today), options.state);
  }
  if (options.q) {
    // A title is searched only where it may be shown (never confirms a hidden title).
    const title = visibleTitle(viewer);
    parts.push(`(i.info_no LIKE ? OR ic.name LIKE ? OR (i.title LIKE ? AND ${title.sql}))`);
    params.push(likeEscape(options.q), likeEscape(options.q), likeEscape(options.q), ...title.params);
  }
  return { sql: parts.join(" AND "), params };
}

export async function infoItemRegister(scope: Scope, viewer: Viewer, options: ItemOptions): Promise<{ rows: InfoItemRow[]; total: number }> {
  const w = itemWhere(scope, viewer, options);
  const from = `FROM info_items i JOIN users ic ON ic.id = i.created_by JOIN module_type_versions v ON v.id = i.type_version_id JOIN module_types mt ON mt.id = v.type_id ${RECIPIENT_TOTALS} WHERE ${w.sql}`;
  const title = visibleTitle(viewer);
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // Default: the newest published first (drafts, never published, last); low acknowledgement: the lowest rate first.
  const order = options.sort
    ? `${ITEM_SORT[options.sort]} ${dir}, i.id ${dir}`
    : options.view === "low_ack"
      ? "COALESCE(rs.acked, 0) / NULLIF(rs.n, 0) ASC, i.published_at ASC, i.id ASC"
      : "i.published_at IS NULL, i.published_at DESC, i.id DESC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${from}`, w.params),
    query(
      `SELECT i.id, i.info_no, i.status, i.ack_required, i.published_at, DATE_FORMAT(i.expires_on, '%Y-%m-%d') AS expires_on, mt.name AS type_name, ic.name AS sender,
              CASE WHEN ${title.sql} THEN i.title END AS shown_title, ${STATE_SQL} AS state,
              COALESCE(rs.n, 0) AS recipients, COALESCE(rs.acked, 0) AS acked, COALESCE(rs.readn, 0) AS readn
       ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...title.params, ...stateParams(options.today), ...w.params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => {
      const ack = Boolean(Number(row.ack_required));
      const recipients = num(row.recipients);
      const acked = num(row.acked);
      return {
        id: num(row.id),
        infoNo: String(row.info_no),
        title: str(row.shown_title),
        type: String(row.type_name),
        sender: String(row.sender),
        status: String(row.status),
        state: String(row.state) as InfoStateKey,
        ackRequired: ack,
        publishedAt: (row.published_at as Date | null) ?? null,
        expiresOn: str(row.expires_on),
        recipients,
        acknowledged: ack ? acked : null,
        pending: ack ? recipients - acked : null,
        ackRate: ack ? rate(acked, recipients) : null,
        opened: num(row.readn),
      };
    }),
  };
}

// ---- Recipient lists ----------------------------------------------------------------
export function recipientViewCondition(view: InfoRecipientView, from: Date, to: Date): Sql {
  const cohort = { sql: `${LIVE_STATUSES} AND i.published_at >= ? AND i.published_at < ?`, params: [from, to] };
  switch (view) {
    case "eligible":
      return { sql: `i.ack_required = TRUE AND ${cohort.sql}`, params: cohort.params };
    case "acked":
      return { sql: `i.ack_required = TRUE AND ${cohort.sql} AND rc.acknowledged_at IS NOT NULL`, params: cohort.params };
    case "pending":
      return { sql: `i.ack_required = TRUE AND ${cohort.sql} AND rc.acknowledged_at IS NULL`, params: cohort.params };
    case "pending_now":
      return { sql: "i.ack_required = TRUE AND i.status = 'PUBLISHED' AND rc.acknowledged_at IS NULL", params: [] };
    case "acked_period":
      return { sql: "i.ack_required = TRUE AND rc.acknowledged_at >= ? AND rc.acknowledged_at < ?", params: [from, to] };
    case "reached":
      return cohort;
    case "opened":
      return { sql: `${cohort.sql} AND rc.read_at IS NOT NULL`, params: cohort.params };
  }
}

const RECIPIENT_FROM = "FROM info_recipients rc JOIN info_items i ON i.id = rc.info_id JOIN users ic ON ic.id = i.created_by JOIN users ru ON ru.id = rc.user_id LEFT JOIN departments rd ON rd.id = ru.department_id";

export interface RecipientFilter {
  basis: InfoBasis;
  infoId: number | null;
  recipientDepartmentId: number | null; // 0 = none
  recipientId: number | null;
  age: AgeBucket | null; // pending since publishing, in this age bucket
  buckets: readonly AgeBucket[];
}

// The rows a recipient list may hold: the basis decides whose scope applies (D-559).
function recipientScoped(scope: Scope, viewer: Viewer, filter: InfoFilter, recipient: RecipientFilter): Sql {
  const f = infoFilterCondition(filter);
  const s = recipient.basis === "received" ? peopleScopeSql(scope, viewer, "ru") : peopleScopeSql(scope, viewer, "ic");
  const parts = [`(${s.sql})`, `(${f.sql})`];
  const params = [...s.params, ...f.params];
  if (recipient.infoId) {
    parts.push("rc.info_id = ?");
    params.push(recipient.infoId);
  }
  if (recipient.recipientDepartmentId === 0) parts.push("ru.department_id IS NULL");
  else if (recipient.recipientDepartmentId) {
    parts.push("ru.department_id = ?");
    params.push(recipient.recipientDepartmentId);
  }
  if (recipient.recipientId) {
    parts.push("rc.user_id = ?");
    params.push(recipient.recipientId);
  }
  if (recipient.age) {
    const index = recipient.buckets.findIndex((bucket) => bucket.key === recipient.age!.key);
    const low = index > 0 ? recipient.buckets[index - 1]!.maxHours! : 0;
    parts.push("TIMESTAMPDIFF(MINUTE, i.published_at, UTC_TIMESTAMP()) / 60 >= ?");
    params.push(low);
    if (recipient.age.maxHours !== null) {
      parts.push("TIMESTAMPDIFF(MINUTE, i.published_at, UTC_TIMESTAMP()) / 60 < ?");
      params.push(recipient.age.maxHours);
    }
  }
  return { sql: parts.join(" AND "), params };
}

export interface InfoRecipientRow {
  infoId: number;
  infoNo: string;
  title: string | null;
  personId: number | null; // null = masked
  person: string | null; // null = masked (outside the viewer's scope)
  department: string | null;
  departmentMasked: boolean;
  publishedAt: Date | null;
  readAt: Date | null;
  acknowledgedAt: Date | null;
  ackRequired: boolean;
  ageHours: number | null; // since publishing, while waiting
}

const RECIPIENT_SORT: Record<InfoRecipientSort, string> = {
  number: "i.info_no",
  person: "shown_person",
  department: "shown_department",
  published: "i.published_at",
  read: "rc.read_at",
  acknowledged: "rc.acknowledged_at",
  age: "i.published_at",
};

export interface RecipientOptions {
  view: InfoRecipientView;
  from: Date;
  to: Date;
  filter: InfoFilter;
  recipient: RecipientFilter;
  q: string;
  sort: InfoRecipientSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

export async function infoRecipientRegister(scope: Scope, viewer: Viewer, options: RecipientOptions): Promise<{ rows: InfoRecipientRow[]; total: number }> {
  const s = recipientScoped(scope, viewer, options.filter, options.recipient);
  const view = recipientViewCondition(options.view, options.from, options.to);
  const visible = visibleRecipient(scope, viewer, "ru");
  const parts = [s.sql, view.sql];
  const params = [...s.params, ...view.params];
  if (options.q) {
    parts.push(`(i.info_no LIKE ? OR (ru.name LIKE ? AND ${visible.sql}))`);
    params.push(likeEscape(options.q), likeEscape(options.q), ...visible.params);
  }
  const where = `${RECIPIENT_FROM} WHERE ${parts.join(" AND ")}`;
  const title = visibleTitle(viewer);
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // "age": the oldest waiting first when ascending is asked for the age (older publishing = older wait).
  const sortSql = options.sort === "age" ? `i.published_at ${dir === "ASC" ? "DESC" : "ASC"}, rc.info_id ${dir}, rc.user_id ${dir}` : options.sort ? `${RECIPIENT_SORT[options.sort]} ${dir}, rc.info_id ${dir}, rc.user_id ${dir}` : "i.published_at DESC, rc.info_id DESC, rc.user_id ASC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${where}`, params),
    query(
      `SELECT rc.info_id, rc.user_id, i.info_no, i.ack_required, i.published_at, rc.read_at, rc.acknowledged_at,
              CASE WHEN ${title.sql} THEN i.title END AS shown_title,
              CASE WHEN ${visible.sql} THEN ru.name END AS shown_person,
              CASE WHEN ${visible.sql} THEN COALESCE(rd.name, 'No department') END AS shown_department,
              CASE WHEN rc.acknowledged_at IS NULL AND i.ack_required AND i.published_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, i.published_at, UTC_TIMESTAMP()) / 60 END AS age_hours
       ${where} ORDER BY ${sortSql} LIMIT ? OFFSET ?`,
      [...title.params, ...visible.params, ...visible.params, ...params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => {
      const person = str(row.shown_person);
      return {
        infoId: num(row.info_id),
        infoNo: String(row.info_no),
        title: str(row.shown_title),
        personId: person === null ? null : num(row.user_id),
        person,
        department: str(row.shown_department),
        departmentMasked: person === null,
        publishedAt: (row.published_at as Date | null) ?? null,
        readAt: (row.read_at as Date | null) ?? null,
        acknowledgedAt: (row.acknowledged_at as Date | null) ?? null,
        ackRequired: Boolean(Number(row.ack_required)),
        ageHours: row.age_hours === null || row.age_hours === undefined ? null : Math.max(0, Number(row.age_hours)),
      };
    }),
  };
}

// ---- Overview figures (records the scope sent) ------------------------------------------
export interface InfoCounts {
  published: number;
  ackRequired: number;
  withdrawn: number;
  states: Record<InfoStateKey, number>;
}
export interface RecipientCounts {
  eligible: number;
  acknowledged: number;
  pending: number;
  ackRate: number | null;
  reached: number;
  opened: number;
  openRate: number | null;
}

export async function infoCounts(scope: Scope, viewer: Viewer, from: Date, to: Date, today: string, filter: InfoFilter): Promise<InfoCounts> {
  const s = senderScoped(scope, viewer, filter);
  const [row] = await query(
    `SELECT SUM(${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ?) AS published,
            SUM(${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ? AND i.ack_required = TRUE) AS ack_required,
            SUM(i.status = 'WITHDRAWN' AND i.withdrawn_at >= ? AND i.withdrawn_at < ?) AS withdrawn,
            SUM(${STATE_SQL} = 'DRAFT') AS s_draft, SUM(${STATE_SQL} = 'SCHEDULED') AS s_scheduled, SUM(${STATE_SQL} = 'ACTIVE') AS s_active,
            SUM(${STATE_SQL} = 'EXPIRED') AS s_expired, SUM(${STATE_SQL} = 'WITHDRAWN') AS s_withdrawn, SUM(${STATE_SQL} = 'ARCHIVED') AS s_archived
     FROM info_items i JOIN users ic ON ic.id = i.created_by WHERE ${s.sql}`,
    [from, to, from, to, from, to, ...stateParams(today), ...stateParams(today), ...stateParams(today), ...stateParams(today), ...stateParams(today), ...stateParams(today), ...s.params],
  );
  return {
    published: num(row?.published),
    ackRequired: num(row?.ack_required),
    withdrawn: num(row?.withdrawn),
    states: { DRAFT: num(row?.s_draft), SCHEDULED: num(row?.s_scheduled), ACTIVE: num(row?.s_active), EXPIRED: num(row?.s_expired), WITHDRAWN: num(row?.s_withdrawn), ARCHIVED: num(row?.s_archived) },
  };
}

// Eligible / acknowledged / pending / reached / opened for records published in [from, to), on a basis.
export async function recipientCounts(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter, recipient: RecipientFilter): Promise<RecipientCounts> {
  const s = recipientScoped(scope, viewer, filter, recipient);
  const [row] = await query(
    `SELECT SUM(i.ack_required) AS eligible, SUM(i.ack_required AND rc.acknowledged_at IS NOT NULL) AS acked,
            COUNT(*) AS reached, SUM(rc.read_at IS NOT NULL) AS opened
     ${RECIPIENT_FROM} WHERE ${s.sql} AND ${LIVE_STATUSES} AND i.published_at >= ? AND i.published_at < ?`,
    [...s.params, from, to],
  );
  const eligible = num(row?.eligible);
  const acknowledged = num(row?.acked);
  const reached = num(row?.reached);
  const opened = num(row?.opened);
  return { eligible, acknowledged, pending: eligible - acknowledged, ackRate: rate(acknowledged, eligible), reached, opened, openRate: rate(opened, reached) };
}

export interface InfoTrend {
  grain: Grain;
  points: { key: string; published: number; acknowledged: number }[];
}

// Published per India day (records), acknowledgements per India day of acknowledging.
export async function infoTrend(scope: Scope, viewer: Viewer, period: Period, from: Date, to: Date, filter: InfoFilter): Promise<InfoTrend> {
  const s = senderScoped(scope, viewer, filter);
  const grain = grainFor(period);
  const [published, acked] = await Promise.all([
    query(`SELECT ${INDIA_DAY("i.published_at")} AS day, COUNT(*) AS n FROM info_items i JOIN users ic ON ic.id = i.created_by WHERE ${s.sql} AND ${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ? GROUP BY day`, [...s.params, from, to]),
    query(`SELECT ${INDIA_DAY("rc.acknowledged_at")} AS day, COUNT(*) AS n ${RECIPIENT_FROM} WHERE ${s.sql} AND i.ack_required = TRUE AND rc.acknowledged_at >= ? AND rc.acknowledged_at < ? GROUP BY day`, [...s.params, from, to]),
  ]);
  const points = new Map(buckets(period, grain).map((key) => [key, { key, published: 0, acknowledged: 0 }]));
  for (const row of published) {
    const point = points.get(bucketKey(String(row.day), grain));
    if (point) point.published += num(row.n);
  }
  for (const row of acked) {
    const point = points.get(bucketKey(String(row.day), grain));
    if (point) point.acknowledged += num(row.n);
  }
  return { grain, points: [...points.values()] };
}

export interface InfoGroupRow {
  id: number;
  label: string;
  published: number;
  ackRate: number | null; // among recipients of the group's acknowledgement-required records
}

// Published in the period, by type and by sender (the 15 largest each).
export async function infoBreakdown(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter): Promise<{ byType: InfoGroupRow[]; bySender: InfoGroupRow[] }> {
  const s = senderScoped(scope, viewer, filter);
  const base = `FROM info_items i JOIN users ic ON ic.id = i.created_by JOIN module_type_versions v ON v.id = i.type_version_id JOIN module_types mt ON mt.id = v.type_id ${RECIPIENT_TOTALS}
                WHERE ${s.sql} AND ${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ?`;
  const select = "COUNT(*) AS published, SUM(CASE WHEN i.ack_required THEN COALESCE(rs.n, 0) ELSE 0 END) AS eligible, SUM(CASE WHEN i.ack_required THEN COALESCE(rs.acked, 0) ELSE 0 END) AS acked";
  const [byType, bySender] = await Promise.all([
    query(`SELECT mt.id, mt.name AS label, ${select} ${base} GROUP BY mt.id, mt.name ORDER BY published DESC, mt.name LIMIT 15`, [...s.params, from, to]),
    query(`SELECT ic.id, ic.name AS label, ${select} ${base} GROUP BY ic.id, ic.name ORDER BY published DESC, ic.name LIMIT 15`, [...s.params, from, to]),
  ]);
  const map = (rows: Row[]) => rows.map((row) => ({ id: num(row.id), label: String(row.label), published: num(row.published), ackRate: rate(num(row.acked), num(row.eligible)) }));
  return { byType: map(byType), bySender: map(bySender) };
}

// v1.105.0 (D-579, People & Departments): records published in the period, by
// the sender (every sender, not the top 15): the Information Register's own
// "published" view in the sender's scope, so a person's figure is exactly the
// register total with the sender filter.
export async function infoPublishedBySender(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter): Promise<Map<number, number>> {
  const s = senderScoped(scope, viewer, filter);
  const v = itemViewCondition("published", from, to);
  const rows = await query(`SELECT i.created_by AS id, COUNT(*) AS n FROM info_items i JOIN users ic ON ic.id = i.created_by WHERE ${s.sql} AND ${v.sql} GROUP BY i.created_by`, [...s.params, ...v.params]);
  return new Map(rows.map((row) => [num(row.id), num(row.n)]));
}

// ---- Acknowledgement Performance (people in the scope, basis "received") -----------------
export interface AckTimes {
  medianHours: number | null;
  avgHours: number | null;
  acknowledged: number;
}

export async function ackTimes(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter, recipient: RecipientFilter): Promise<AckTimes> {
  const s = recipientScoped(scope, viewer, filter, recipient);
  const rows = await query(
    `SELECT TIMESTAMPDIFF(MINUTE, i.published_at, rc.acknowledged_at) / 60 AS hours ${RECIPIENT_FROM}
     WHERE ${s.sql} AND i.ack_required = TRUE AND ${LIVE_STATUSES} AND i.published_at >= ? AND i.published_at < ? AND rc.acknowledged_at IS NOT NULL LIMIT 50000`,
    [...s.params, from, to],
  );
  const hours = rows.map((row) => Math.max(0, Number(row.hours)));
  return { medianHours: round1(medianOf(hours)), avgHours: round1(averageOf(hours)), acknowledged: hours.length };
}

export async function pendingNow(scope: Scope, viewer: Viewer, filter: InfoFilter, recipient: RecipientFilter): Promise<{ total: number; aging: Record<string, number> }> {
  const s = recipientScoped(scope, viewer, filter, { ...recipient, age: null });
  const rows = await query(
    `SELECT TIMESTAMPDIFF(MINUTE, i.published_at, UTC_TIMESTAMP()) / 60 AS age ${RECIPIENT_FROM}
     WHERE ${s.sql} AND i.ack_required = TRUE AND i.status = 'PUBLISHED' AND rc.acknowledged_at IS NULL LIMIT 100000`,
    s.params,
  );
  return { total: rows.length, aging: countBuckets(rows.map((row) => Math.max(0, Number(row.age))), recipient.buckets) };
}

export interface AckPersonRow {
  id: number | null; // department id (0 = none) or person id
  name: string;
  department: string | null;
  eligible: number;
  acknowledged: number;
  pending: number;
  ackRate: number | null;
  avgHours: number | null;
}

const EMPLOYEE_SORT: Record<InfoEmployeeSort, string> = {
  name: "name",
  department: "department",
  eligible: "eligible",
  acked: "acked",
  pending: "(eligible - acked)",
  rate: "acked / NULLIF(eligible, 0)",
  hours: "avg_hours",
};
const ACK_GROUP_SELECT =
  "SUM(i.ack_required) AS eligible, SUM(i.ack_required AND rc.acknowledged_at IS NOT NULL) AS acked, AVG(CASE WHEN rc.acknowledged_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, i.published_at, rc.acknowledged_at) / 60 END) AS avg_hours";
const toPersonRow = (row: Row): AckPersonRow => {
  const eligible = num(row.eligible);
  const acknowledged = num(row.acked);
  return { id: orNull(row.id), name: String(row.name), department: str(row.department), eligible, acknowledged, pending: eligible - acknowledged, ackRate: rate(acknowledged, eligible), avgHours: round1(orNull(row.avg_hours)) };
};

// By the recipient's department today (records published in the period that asked for acknowledgement).
export async function ackByDepartment(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter, recipient: RecipientFilter): Promise<AckPersonRow[]> {
  const s = recipientScoped(scope, viewer, filter, recipient);
  const rows = await query(
    `SELECT COALESCE(rd.id, 0) AS id, COALESCE(rd.name, 'No department') AS name, NULL AS department, ${ACK_GROUP_SELECT}
     ${RECIPIENT_FROM} WHERE ${s.sql} AND i.ack_required = TRUE AND ${LIVE_STATUSES} AND i.published_at >= ? AND i.published_at < ?
     GROUP BY COALESCE(rd.id, 0), COALESCE(rd.name, 'No department') ORDER BY acked / NULLIF(eligible, 0) ASC, name LIMIT 100`,
    [...s.params, from, to],
  );
  return rows.map(toPersonRow);
}

// By person (server-side pages). Only people inside the viewer's scope (basis "received").
export async function ackByEmployee(
  scope: Scope,
  viewer: Viewer,
  options: { from: Date; to: Date; filter: InfoFilter; recipient: RecipientFilter; q: string; sort: InfoEmployeeSort | null; dir: "asc" | "desc"; offset: number; limit: number },
): Promise<{ rows: AckPersonRow[]; total: number }> {
  const s = recipientScoped(scope, viewer, options.filter, { ...options.recipient, basis: "received" });
  const search = options.q ? { sql: " AND (ru.name LIKE ? OR ru.login_id LIKE ?)", params: [likeEscape(options.q), likeEscape(options.q)] } : { sql: "", params: [] };
  const grouped = `SELECT ru.id, ru.name AS name, rd.name AS department, ${ACK_GROUP_SELECT}
     ${RECIPIENT_FROM} WHERE ${s.sql}${search.sql} AND i.ack_required = TRUE AND ${LIVE_STATUSES} AND i.published_at >= ? AND i.published_at < ?
     GROUP BY ru.id, ru.name, rd.name`;
  const params = [...s.params, ...search.params, options.from, options.to];
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  const order = options.sort ? `${EMPLOYEE_SORT[options.sort]} ${dir}, id ${dir}` : "(eligible - acked) DESC, name ASC, id ASC";
  const [[count], rows] = await Promise.all([query(`SELECT COUNT(*) AS n FROM (${grouped}) x`, params), query(`SELECT * FROM (${grouped}) x ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, options.limit, options.offset])]);
  return { total: num(count?.n), rows: rows.map(toPersonRow) };
}

// ---- Notification Delivery (notices of records the scope sent, published in the period) ----
const DELIVERY_FROM =
  "FROM notification_deliveries nd JOIN notifications n ON n.id = nd.notification_id JOIN info_items i ON i.id = n.entity_id JOIN users ic ON ic.id = i.created_by JOIN users ru ON ru.id = n.user_id";
const DELIVERY_BASE = `n.entity_type = 'INFO' AND n.event_type = 'INFO_PUBLISHED' AND ${PUBLISHED_STATUSES} AND i.published_at >= ? AND i.published_at < ?`;

export function deliveryViewCondition(view: InfoDeliveryView): string {
  switch (view) {
    case "all":
      return "TRUE";
    case "sent":
      return "nd.status IN ('SENT', 'DELIVERED', 'READ')";
    case "delivered":
      return "nd.status IN ('DELIVERED', 'READ')";
    case "failed":
      return "nd.status = 'FAILED'";
    case "skipped":
      return "nd.status = 'SKIPPED'";
    case "queued":
      return "nd.status = 'QUEUED'";
  }
}

export interface ChannelRow {
  channel: InfoChannel;
  total: number;
  queued: number;
  sent: number; // SENT + DELIVERED + READ
  delivered: number; // DELIVERED + READ (WhatsApp receipts; email has none)
  failed: number;
  skipped: number;
}

export async function deliveryByChannel(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: InfoFilter): Promise<ChannelRow[]> {
  const s = senderScoped(scope, viewer, filter);
  const rows = await query(
    `SELECT nd.channel, COUNT(*) AS total, SUM(nd.status = 'QUEUED') AS queued, SUM(nd.status IN ('SENT', 'DELIVERED', 'READ')) AS sent, SUM(nd.status IN ('DELIVERED', 'READ')) AS delivered,
            SUM(nd.status = 'FAILED') AS failed, SUM(nd.status = 'SKIPPED') AS skipped
     ${DELIVERY_FROM} WHERE ${DELIVERY_BASE} AND ${s.sql} GROUP BY nd.channel`,
    [from, to, ...s.params],
  );
  const byChannel = new Map(rows.map((row) => [String(row.channel), row]));
  return (["EMAIL", "WHATSAPP"] as const).map((channel) => {
    const row = byChannel.get(channel);
    return { channel, total: num(row?.total), queued: num(row?.queued), sent: num(row?.sent), delivered: num(row?.delivered), failed: num(row?.failed), skipped: num(row?.skipped) };
  });
}

export interface DeliveryTrend {
  grain: Grain;
  points: { key: string; emailFailed: number; whatsappFailed: number; attempts: number }[];
}

// Failures per India day the notice was made (attempts = sent + failed).
export async function deliveryTrend(scope: Scope, viewer: Viewer, period: Period, from: Date, to: Date, filter: InfoFilter): Promise<DeliveryTrend> {
  const s = senderScoped(scope, viewer, filter);
  const grain = grainFor(period);
  const rows = await query(
    `SELECT ${INDIA_DAY("nd.created_at")} AS day, SUM(nd.channel = 'EMAIL' AND nd.status = 'FAILED') AS email_failed, SUM(nd.channel = 'WHATSAPP' AND nd.status = 'FAILED') AS whatsapp_failed,
            SUM(nd.status IN ('SENT', 'DELIVERED', 'READ', 'FAILED')) AS attempts
     ${DELIVERY_FROM} WHERE ${DELIVERY_BASE} AND ${s.sql} GROUP BY day`,
    [from, to, ...s.params],
  );
  const points = new Map(buckets(period, grain).map((key) => [key, { key, emailFailed: 0, whatsappFailed: 0, attempts: 0 }]));
  for (const row of rows) {
    const point = points.get(bucketKey(String(row.day), grain));
    if (point) {
      point.emailFailed += num(row.email_failed);
      point.whatsappFailed += num(row.whatsapp_failed);
      point.attempts += num(row.attempts);
    }
  }
  return { grain, points: [...points.values()] };
}

export interface DeliveryRow {
  id: number;
  infoId: number;
  infoNo: string;
  person: string | null; // null = masked
  channel: string;
  status: string;
  failureCode: string | null;
  createdAt: Date;
  sentAt: Date | null;
}
const DELIVERY_SORT: Record<InfoDeliverySort, string> = { number: "i.info_no", person: "shown_person", channel: "nd.channel", status: "FIELD(nd.status, 'QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED')", created: "nd.created_at" };

export async function deliveryRegister(
  scope: Scope,
  viewer: Viewer,
  options: { view: InfoDeliveryView; channel: InfoChannel | null; from: Date; to: Date; filter: InfoFilter; q: string; sort: InfoDeliverySort | null; dir: "asc" | "desc"; offset: number; limit: number },
): Promise<{ rows: DeliveryRow[]; total: number }> {
  const s = senderScoped(scope, viewer, options.filter);
  const visible = visibleRecipient(scope, viewer, "ru");
  const parts = [DELIVERY_BASE, s.sql, deliveryViewCondition(options.view)];
  const params: unknown[] = [options.from, options.to, ...s.params];
  if (options.channel) {
    parts.push("nd.channel = ?");
    params.push(options.channel);
  }
  if (options.q) {
    parts.push(`(i.info_no LIKE ? OR (ru.name LIKE ? AND ${visible.sql}))`);
    params.push(likeEscape(options.q), likeEscape(options.q), ...visible.params);
  }
  const where = `${DELIVERY_FROM} WHERE ${parts.join(" AND ")}`;
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  const order = options.sort ? `${DELIVERY_SORT[options.sort]} ${dir}, nd.id ${dir}` : "nd.created_at DESC, nd.id DESC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${where}`, params),
    query(
      `SELECT nd.id, i.id AS info_id, i.info_no, nd.channel, nd.status, nd.failure_code, nd.created_at, nd.sent_at, CASE WHEN ${visible.sql} THEN ru.name END AS shown_person
       ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...visible.params, ...params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => ({
      id: num(row.id),
      infoId: num(row.info_id),
      infoNo: String(row.info_no),
      person: str(row.shown_person),
      channel: String(row.channel),
      status: String(row.status),
      failureCode: str(row.failure_code),
      createdAt: row.created_at as Date,
      sentAt: (row.sent_at as Date | null) ?? null,
    })),
  };
}

// ---- Filter choices: only what appears on records in the viewer's scope ----------------
export interface InfoFilterChoices {
  types: { id: number; name: string }[];
  senders: { id: number; name: string }[];
  departments: { id: number; name: string }[]; // senders' departments
  recipientDepartments: { id: number; name: string }[];
}

export async function infoFilterChoices(scope: Scope, viewer: Viewer): Promise<InfoFilterChoices> {
  const s = peopleScopeSql(scope, viewer, "ic");
  const r = peopleScopeSql(scope, viewer, "ru");
  const base = "FROM info_items i JOIN users ic ON ic.id = i.created_by";
  const [types, senders, departments, recipientDepartments] = await Promise.all([
    query(`SELECT DISTINCT mt.id, mt.name ${base} JOIN module_type_versions v ON v.id = i.type_version_id JOIN module_types mt ON mt.id = v.type_id WHERE ${s.sql} ORDER BY mt.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT ic.id, ic.name ${base} WHERE ${s.sql} ORDER BY ic.name LIMIT 500`, s.params),
    query(`SELECT DISTINCT d.id, d.name ${base} JOIN departments d ON d.id = ic.department_id WHERE ${s.sql} ORDER BY d.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT d.id, d.name FROM info_recipients rc JOIN users ru ON ru.id = rc.user_id JOIN departments d ON d.id = ru.department_id WHERE ${r.sql} ORDER BY d.name LIMIT 200`, r.params),
  ]);
  const pick = (rows: Row[]) => rows.map((row) => ({ id: num(row.id), name: String(row.name) }));
  return { types: pick(types), senders: pick(senders), departments: pick(departments), recipientDepartments: pick(recipientDepartments) };
}

// The name of a person the viewer may see (their people scope; IT everyone), for a filter chip.
export async function personNameInScope(scope: Scope, viewer: Viewer, id: number): Promise<string | null> {
  const s = peopleScopeSql(scope, viewer, "u");
  const [row] = await query(`SELECT u.name FROM users u WHERE u.id = ? AND (${s.sql}) LIMIT 1`, [id, ...s.params]);
  return str(row?.name);
}
