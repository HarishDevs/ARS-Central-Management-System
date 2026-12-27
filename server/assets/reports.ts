import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { scopeSql } from "@/lib/db/repositories/assets.repository";
import { getAssetSettings, todayIndia } from "@/server/assets/core";
import { annualSchedule, fyOf, monthOf, monthText, projectSchedule } from "@/server/assets/depreciation";
import { assetSchedule, paramsOf, periodEntries } from "@/server/assets/finance";
import { toDecimal, type Paise } from "@/server/assets/money";
import { STATUS_LABEL, isStatus } from "@/server/assets/lifecycle";
import { ASSET_ROLES, can, type AssetCapability } from "@/server/assets/permissions";
import { AUDIT_STATUS_LABEL, RESOLUTION_LABEL, RESULT_LABEL, type AuditResultCode, type AuditStatus, type Resolution } from "@/server/assets/audits";
import type { Cell, Column, ReportResult } from "@/server/reports/catalogue";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §15, §10, §20): IT Assets reports, the depreciation and
// disposal read models. Every report runs on the server for one viewer:
// - only people with the "reports" capability (staff) run any report; HR
//   (with no other IT Assets role) runs only the Employee Asset Register;
// - financial columns (costs, book values, depreciation, disposal values)
//   are removed for viewers without "view_financial", infrastructure columns
//   (hostname, IP, MAC) for viewers without "view_infra" — before anything
//   leaves the server (screen, CSV, Excel, PDF);
// - asset rows are limited to the viewer's scope in SQL.
// The same ReportResult feeds the screen and server/reports/export.ts.

export const ASSET_REPORT_MAX_ROWS = 5000;

export type FilterKey = "range" | "category" | "department" | "location" | "status" | "person" | "days" | "audit" | "fy";
export interface AssetReportFilter {
  from: string | null;
  to: string | null;
  categoryId: number | null;
  departmentId: number | null;
  locationId: number | null;
  status: string | null;
  personId: number | null;
  days: number;
  auditId: number | null;
  fy: string | null; // first month of the FY, YYYY-MM
  q: string | null; // Asset ID, name or serial (the register's search)
  includeDisposed: boolean;
}

type ReportColumn = Column & { financial?: boolean; infra?: boolean };
interface Definition {
  key: string;
  name: string;
  description: string;
  rangeLabel?: string; // what the date range filters on
  filters: FilterKey[];
  statuses?: { value: string; label: string }[];
  needs?: AssetCapability; // beyond "reports"
  hr?: boolean; // HR may run it
  columns: ReportColumn[];
  rows: (filter: AssetReportFilter, actor: AssetActor, db: Queryable) => Promise<Cell[][]>;
}

type Row = RowDataPacket & Record<string, unknown>;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateCell = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const timeCell = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : value ? String(value) : null);
const moneyCell = (value: unknown): number | null => (value === null || value === undefined || value === "" ? null : Number(value));
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const statusText = (value: unknown): string | null => (typeof value === "string" && isStatus(value) ? STATUS_LABEL[value] : text(value));
const words = (value: unknown): string | null => (typeof value === "string" ? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ") : text(value));
const paise = (value: Paise): number => Number(toDecimal(value));

const BOOK_SQL = `COALESCE((SELECT e.closing_value FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.capitalized_cost - a.opening_accumulated_dep)`;
const ACCUM_SQL = `COALESCE((SELECT e.accumulated FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.opening_accumulated_dep)`;

// WHERE parts shared by the asset-based reports.
function assetWhere(filter: AssetReportFilter, actor: AssetActor, dateColumn: string | null, options: { status?: boolean } = {}): { sql: string; params: unknown[] } {
  const scoped = scopeSql(actor.scope);
  const parts = ["a.deleted_at IS NULL", "a.is_draft = FALSE", scoped.sql];
  const params: unknown[] = [...scoped.params];
  if (filter.categoryId) {
    parts.push("a.category_id = ?");
    params.push(filter.categoryId);
  }
  if (filter.departmentId) {
    parts.push("a.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.locationId) {
    parts.push("a.location_id = ?");
    params.push(filter.locationId);
  }
  if (filter.personId) {
    parts.push("a.custodian_user_id = ?");
    params.push(filter.personId);
  }
  if (options.status !== false && filter.status && isStatus(filter.status)) {
    parts.push("a.status = ?");
    params.push(filter.status);
  }
  if (filter.q) {
    const like = `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push("(a.asset_tag LIKE ? OR a.name LIKE ? OR a.serial_no LIKE ?)");
    params.push(like, like, like);
  }
  if (dateColumn && filter.from) {
    parts.push(`${dateColumn} >= ?`);
    params.push(filter.from);
  }
  if (dateColumn && filter.to) {
    parts.push(`${dateColumn} < DATE_ADD(?, INTERVAL 1 DAY)`);
    params.push(filter.to);
  }
  return { sql: parts.join(" AND "), params };
}

const ASSET_JOINS = `FROM assets a
  JOIN asset_categories c ON c.id = a.category_id
  LEFT JOIN asset_brands b ON b.id = a.brand_id
  LEFT JOIN asset_models m ON m.id = a.model_id
  LEFT JOIN users u ON u.id = a.custodian_user_id
  LEFT JOIN departments d ON d.id = a.department_id
  LEFT JOIN asset_locations l ON l.id = a.location_id`;

const LIMIT = `LIMIT ${ASSET_REPORT_MAX_ROWS + 1}`;
const ASSET_STATUSES = Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }));

function summaryDefinition(key: "department" | "location"): Definition {
  const group = key === "department" ? { id: "a.department_id", name: "d.name", label: "Department" } : { id: "a.location_id", name: "l.name", label: "Location" };
  return {
    key,
    name: key === "department" ? "Department report" : "Location report",
    description: `Assets by ${key}: how many are in use, in stock, under repair, missing or retired, and their value.`,
    filters: ["category", key === "department" ? "location" : "department"],
    columns: [
      { key: "group", label: group.label, kind: "text" },
      { key: "total", label: "Assets", kind: "number" },
      { key: "allocated", label: "Allocated", kind: "number" },
      { key: "available", label: "Available", kind: "number" },
      { key: "repair", label: "Under repair / inspection", kind: "number" },
      { key: "missing", label: "Missing", kind: "number" },
      { key: "retired", label: "Retired", kind: "number" },
      { key: "cost", label: "Purchase value (₹)", kind: "number", financial: true },
      { key: "nbv", label: "Net book value (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere(filter, actor, null, { status: false });
      const [rows] = await db.query<Row[]>(
        `SELECT COALESCE(${group.name}, 'Not set') AS group_name, COUNT(*) AS total, SUM(a.status = 'ALLOCATED') AS allocated, SUM(a.status IN ('AVAILABLE', 'RESERVED')) AS available,
                SUM(a.status IN ('UNDER_REPAIR', 'UNDER_INSPECTION', 'DAMAGED')) AS repair, SUM(a.status = 'MISSING') AS missing, SUM(a.status = 'RETIRED') AS retired,
                SUM(COALESCE(a.purchase_cost, 0)) AS cost, SUM(COALESCE(${BOOK_SQL}, 0)) AS nbv
           ${ASSET_JOINS} WHERE ${where.sql} AND a.status <> 'DISPOSED' GROUP BY ${group.id}, ${group.name} ORDER BY group_name ${LIMIT}`,
        where.params,
      );
      return rows.map((row) => [text(row.group_name), Number(row.total), Number(row.allocated), Number(row.available), Number(row.repair), Number(row.missing), Number(row.retired), moneyCell(row.cost), moneyCell(row.nbv)]);
    },
  };
}

const DEFINITIONS: Definition[] = [
  {
    key: "register",
    name: "Asset register",
    description: "Every registered asset with where it is, who has it, warranty and value.",
    rangeLabel: "Purchase date",
    filters: ["range", "category", "department", "location", "status", "person"],
    statuses: ASSET_STATUSES,
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Name", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "brand", label: "Brand / model", kind: "text" },
      { key: "serial", label: "Serial number", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "condition", label: "Condition", kind: "text" },
      { key: "holder", label: "Held by", kind: "text" },
      { key: "department", label: "Department", kind: "text" },
      { key: "location", label: "Location", kind: "text" },
      { key: "purchased", label: "Purchased", kind: "date" },
      { key: "warranty", label: "Warranty ends", kind: "date" },
      { key: "cost", label: "Purchase cost (₹)", kind: "number", financial: true },
      { key: "capitalised", label: "Capitalised cost (₹)", kind: "number", financial: true },
      { key: "nbv", label: "Net book value (₹)", kind: "number", financial: true },
      { key: "hostname", label: "Hostname", kind: "text", infra: true },
      { key: "ip", label: "IP address", kind: "text", infra: true },
      { key: "mac", label: "MAC address", kind: "text", infra: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere(filter, actor, "a.purchase_date");
      if (!filter.includeDisposed && filter.status !== "DISPOSED") where.sql += " AND a.status <> 'DISPOSED'";
      const [rows] = await db.query<Row[]>(
        `SELECT a.asset_tag, a.name, c.name AS category, CONCAT_WS(' ', b.name, m.name) AS brand, a.serial_no, a.status, a.asset_condition, u.name AS holder, d.name AS department,
                l.name AS location, a.purchase_date, a.warranty_end, a.purchase_cost, a.capitalized_cost, ${BOOK_SQL} AS nbv, a.hostname, a.ip_address, a.mac_address
           ${ASSET_JOINS} WHERE ${where.sql} ORDER BY a.asset_tag ${LIMIT}`,
        where.params,
      );
      return rows.map((row) => [
        text(row.asset_tag),
        text(row.name),
        text(row.category),
        text(row.brand) || null,
        text(row.serial_no),
        statusText(row.status),
        words(row.asset_condition),
        text(row.holder),
        text(row.department),
        text(row.location),
        dateCell(row.purchase_date),
        dateCell(row.warranty_end),
        moneyCell(row.purchase_cost),
        moneyCell(row.capitalized_cost),
        moneyCell(row.nbv),
        text(row.hostname),
        text(row.ip_address),
        text(row.mac_address),
      ]);
    },
  },
  {
    key: "employee",
    name: "Employee asset register",
    description: "Who holds what now: every open allocation, with the handover and its acknowledgement.",
    rangeLabel: "Allocated on",
    filters: ["range", "department", "person", "category"],
    hr: true,
    columns: [
      { key: "employee", label: "Employee", kind: "text" },
      { key: "empDepartment", label: "Employee's department", kind: "text" },
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "serial", label: "Serial number", kind: "text" },
      { key: "since", label: "Allocated on", kind: "date" },
      { key: "handover", label: "Handover", kind: "text" },
      { key: "ack", label: "Acknowledged", kind: "date" },
      { key: "returnBy", label: "Expected return", kind: "date" },
      { key: "cost", label: "Purchase cost (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const scoped = scopeSql(actor.scope);
      const parts = ["al.end_at IS NULL", "a.deleted_at IS NULL", scoped.sql];
      const params: unknown[] = [...scoped.params];
      if (filter.personId) {
        parts.push("al.user_id = ?");
        params.push(filter.personId);
      }
      if (filter.departmentId) {
        parts.push("eu.department_id = ?");
        params.push(filter.departmentId);
      }
      if (filter.categoryId) {
        parts.push("a.category_id = ?");
        params.push(filter.categoryId);
      }
      if (filter.from) {
        parts.push("al.start_at >= ?");
        params.push(filter.from);
      }
      if (filter.to) {
        parts.push("al.start_at < DATE_ADD(?, INTERVAL 1 DAY)");
        params.push(filter.to);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT eu.name AS employee, ed.name AS emp_department, a.asset_tag, a.name, c.name AS category, a.serial_no, al.start_at, h.handover_no, h.acknowledged_at, al.expected_return_on, a.purchase_cost
           FROM asset_allocations al JOIN assets a ON a.id = al.asset_id JOIN asset_categories c ON c.id = a.category_id JOIN users eu ON eu.id = al.user_id
           LEFT JOIN departments ed ON ed.id = eu.department_id LEFT JOIN asset_handovers h ON h.id = al.handover_id
          WHERE ${parts.join(" AND ")} ORDER BY eu.name, a.asset_tag ${LIMIT}`,
        params,
      );
      return rows.map((row) => [text(row.employee), text(row.emp_department), text(row.asset_tag), text(row.name), text(row.category), text(row.serial_no), dateCell(row.start_at), text(row.handover_no), dateCell(row.acknowledged_at), dateCell(row.expected_return_on), moneyCell(row.purchase_cost)]);
    },
  },
  summaryDefinition("department"),
  summaryDefinition("location"),
  {
    key: "transfer",
    name: "Transfer report",
    description: "Transfers asked for, with their approval and what changed (person, department, location).",
    rangeLabel: "Asked on",
    filters: ["range", "category", "status"],
    statuses: ["PENDING_APPROVAL", "APPROVED", "COMPLETED", "REJECTED", "CANCELLED", "FAILED"].map((value) => ({ value, label: words(value)! })),
    columns: [
      { key: "no", label: "Transfer", kind: "text" },
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "from", label: "From", kind: "text" },
      { key: "to", label: "To", kind: "text" },
      { key: "fromPlace", label: "From department / location", kind: "text" },
      { key: "toPlace", label: "To department / location", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "request", label: "Approval request", kind: "text" },
      { key: "asked", label: "Asked on", kind: "datetime" },
      { key: "done", label: "Completed", kind: "datetime" },
      { key: "reason", label: "Reason", kind: "text" },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null }, actor, "t.created_at");
      const parts = [where.sql];
      const params = [...where.params];
      if (filter.status) {
        parts.push("t.status = ?");
        params.push(filter.status);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT t.transfer_no, a.asset_tag, a.name, fu.name AS from_user, tu.name AS to_user, CONCAT_WS(' / ', fd.name, fl.name) AS from_place, CONCAT_WS(' / ', td.name, tl.name) AS to_place,
                t.status, r.request_no, t.created_at, t.completed_at, t.reason
           FROM asset_transfers t JOIN assets a ON a.id = t.asset_id
           LEFT JOIN users fu ON fu.id = t.from_user_id LEFT JOIN users tu ON tu.id = t.to_user_id
           LEFT JOIN departments fd ON fd.id = t.from_department_id LEFT JOIN departments td ON td.id = t.to_department_id
           LEFT JOIN asset_locations fl ON fl.id = t.from_location_id LEFT JOIN asset_locations tl ON tl.id = t.to_location_id
           LEFT JOIN approval_requests r ON r.id = t.request_id
          WHERE ${parts.join(" AND ")} ORDER BY t.id DESC ${LIMIT}`,
        params,
      );
      return rows.map((row) => [text(row.transfer_no), text(row.asset_tag), text(row.name), text(row.from_user), text(row.to_user), text(row.from_place) || null, text(row.to_place) || null, words(row.status), text(row.request_no), timeCell(row.created_at), timeCell(row.completed_at), text(row.reason)]);
    },
  },
  {
    key: "return",
    name: "Return report",
    description: "Assets given back, the condition reported and IT's inspection.",
    rangeLabel: "Returned on",
    filters: ["range", "category", "department", "location"],
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "by", label: "Returned by", kind: "text" },
      { key: "received", label: "Received by", kind: "text" },
      { key: "at", label: "Returned on", kind: "datetime" },
      { key: "reason", label: "Reason", kind: "text" },
      { key: "condition", label: "Condition reported", kind: "text" },
      { key: "inspection", label: "Inspection", kind: "text" },
      { key: "inspected", label: "Inspected on", kind: "datetime" },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null }, actor, "rt.returned_at");
      const [rows] = await db.query<Row[]>(
        `SELECT a.asset_tag, a.name, bu.name AS by_name, ru.name AS received_name, rt.returned_at, rt.reason, rt.reported_condition, rt.inspection_result, rt.inspected_at
           FROM asset_returns rt JOIN assets a ON a.id = rt.asset_id LEFT JOIN users bu ON bu.id = rt.returned_by_user LEFT JOIN users ru ON ru.id = rt.received_by
          WHERE ${where.sql} ORDER BY rt.returned_at DESC ${LIMIT}`,
        where.params,
      );
      return rows.map((row) => [text(row.asset_tag), text(row.name), text(row.by_name), text(row.received_name), timeCell(row.returned_at), words(row.reason), words(row.reported_condition), row.inspection_result ? words(row.inspection_result) : "Waiting", timeCell(row.inspected_at)]);
    },
  },
  {
    key: "maintenance",
    name: "Maintenance report",
    description: "Repairs, preventive maintenance and upgrades: complaint, vendor, status, cost and downtime.",
    rangeLabel: "Logged on",
    filters: ["range", "category", "department", "location", "status"],
    statuses: ["OPEN", "IN_PROGRESS", "CLOSED", "CANCELLED"].map((value) => ({ value, label: words(value)! })),
    columns: [
      { key: "no", label: "Maintenance", kind: "text" },
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "complaint", label: "Complaint", kind: "text" },
      { key: "vendor", label: "Vendor / technician", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "warranty", label: "Under warranty", kind: "text" },
      { key: "logged", label: "Logged on", kind: "datetime" },
      { key: "due", label: "Due", kind: "date" },
      { key: "closed", label: "Closed", kind: "datetime" },
      { key: "downtime", label: "Downtime (hours)", kind: "hours" },
      { key: "cost", label: "Cost (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null }, actor, "mt.created_at");
      const parts = [where.sql];
      const params = [...where.params];
      if (filter.status) {
        parts.push("mt.status = ?");
        params.push(filter.status);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT mt.maint_no, a.asset_tag, a.name, mt.kind, mt.complaint, COALESCE(v.name, mt.technician) AS vendor, mt.status, mt.under_warranty, mt.created_at, mt.due_on, mt.closed_at, mt.downtime_hours, mt.cost
           FROM asset_maintenance mt JOIN assets a ON a.id = mt.asset_id LEFT JOIN asset_vendors v ON v.id = mt.vendor_id
          WHERE ${parts.join(" AND ")} ORDER BY mt.id DESC ${LIMIT}`,
        params,
      );
      return rows.map((row) => [text(row.maint_no), text(row.asset_tag), text(row.name), words(row.kind), text(row.complaint), text(row.vendor), words(row.status), row.under_warranty ? "Yes" : "No", timeCell(row.created_at), dateCell(row.due_on), timeCell(row.closed_at), row.downtime_hours === null ? null : Number(row.downtime_hours), moneyCell(row.cost)]);
    },
  },
  {
    key: "warranty",
    name: "Warranty report",
    description: "Warranties ending in the date range (default: the next 90 days), with any AMC that covers the asset.",
    rangeLabel: "Warranty ends",
    filters: ["range", "category", "department", "location"],
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "start", label: "Warranty start", kind: "date" },
      { key: "end", label: "Warranty end", kind: "date" },
      { key: "left", label: "Days left", kind: "number" },
      { key: "amc", label: "AMC / extended warranty", kind: "text" },
      { key: "amcEnd", label: "AMC ends", kind: "date" },
      { key: "holder", label: "Held by", kind: "text" },
    ],
    rows: async (filter, actor, db) => {
      const today = todayIndia();
      const range = { ...filter, from: filter.from ?? (filter.to ? null : today), to: filter.to ?? (filter.from ? null : addDaysText(today, 90)) };
      const where = assetWhere({ ...range, status: null }, actor, "a.warranty_end");
      const [rows] = await db.query<Row[]>(
        `SELECT a.asset_tag, a.name, c.name AS category, v.name AS vendor, a.warranty_start, a.warranty_end, DATEDIFF(a.warranty_end, ?) AS days_left, u.name AS holder,
                (SELECT CONCAT(ct.contract_no, ' (', LOWER(REPLACE(ct.kind, '_', ' ')), ')') FROM asset_contract_items ci JOIN asset_contracts ct ON ct.id = ci.contract_id WHERE ci.asset_id = a.id AND ct.active = TRUE ORDER BY ct.end_date DESC LIMIT 1) AS amc,
                (SELECT ct.end_date FROM asset_contract_items ci JOIN asset_contracts ct ON ct.id = ci.contract_id WHERE ci.asset_id = a.id AND ct.active = TRUE ORDER BY ct.end_date DESC LIMIT 1) AS amc_end
           ${ASSET_JOINS} LEFT JOIN asset_vendors v ON v.id = a.vendor_id
          WHERE ${where.sql} AND a.warranty_end IS NOT NULL AND a.status NOT IN ('RETIRED', 'DISPOSED') ORDER BY a.warranty_end, a.asset_tag ${LIMIT}`,
        [today, ...where.params],
      );
      return rows.map((row) => [text(row.asset_tag), text(row.name), text(row.category), text(row.vendor), dateCell(row.warranty_start), dateCell(row.warranty_end), Number(row.days_left), text(row.amc), dateCell(row.amc_end), text(row.holder)]);
    },
  },
  {
    key: "audit",
    name: "Audit report",
    description: "Physical audit results: each asset's expected and found place and holder, the result and its resolution.",
    rangeLabel: "Audit starts",
    filters: ["audit", "range", "status"],
    statuses: ["VERIFIED", "MISMATCH", "MISSING", "UNEXPECTED", "PENDING"].map((value) => ({ value, label: RESULT_LABEL[value as AuditResultCode] })),
    columns: [
      { key: "audit", label: "Audit", kind: "text" },
      { key: "auditStatus", label: "Audit status", kind: "text" },
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "expectedLocation", label: "Expected location", kind: "text" },
      { key: "foundLocation", label: "Found location", kind: "text" },
      { key: "expectedHolder", label: "Expected holder", kind: "text" },
      { key: "foundHolder", label: "Found with", kind: "text" },
      { key: "condition", label: "Condition", kind: "text" },
      { key: "result", label: "Result", kind: "text" },
      { key: "resolution", label: "Resolution", kind: "text" },
      { key: "scannedBy", label: "Scanned by", kind: "text" },
      { key: "scannedAt", label: "Scanned at", kind: "datetime" },
      { key: "note", label: "Note", kind: "text" },
    ],
    rows: async (filter, _actor, db) => {
      const parts = ["1 = 1"];
      const params: unknown[] = [];
      if (filter.auditId) {
        parts.push("au.id = ?");
        params.push(filter.auditId);
      }
      if (filter.from) {
        parts.push("au.starts_on >= ?");
        params.push(filter.from);
      }
      if (filter.to) {
        parts.push("au.starts_on <= ?");
        params.push(filter.to);
      }
      if (filter.status) {
        parts.push("i.result = ?");
        params.push(filter.status);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT au.audit_no, au.status AS audit_status, a.asset_tag, a.name, el.name AS el, fl.name AS fl, eu.name AS eu, fu.name AS fu, i.found_condition, i.result, i.resolution, sb.name AS scanned_by, i.scanned_at, i.note
           FROM asset_audit_items i JOIN asset_audits au ON au.id = i.audit_id JOIN assets a ON a.id = i.asset_id
           LEFT JOIN asset_locations el ON el.id = i.expected_location_id LEFT JOIN asset_locations fl ON fl.id = i.found_location_id
           LEFT JOIN users eu ON eu.id = i.expected_user_id LEFT JOIN users fu ON fu.id = i.found_user_id LEFT JOIN users sb ON sb.id = i.scanned_by
          WHERE ${parts.join(" AND ")} ORDER BY au.id DESC, FIELD(i.result, 'MISMATCH', 'UNEXPECTED', 'MISSING', 'PENDING', 'VERIFIED'), a.asset_tag ${LIMIT}`,
        params,
      );
      return rows.map((row) => [
        text(row.audit_no),
        AUDIT_STATUS_LABEL[row.audit_status as AuditStatus] ?? text(row.audit_status),
        text(row.asset_tag),
        text(row.name),
        text(row.el),
        text(row.fl),
        text(row.eu),
        text(row.fu),
        words(row.found_condition),
        RESULT_LABEL[row.result as AuditResultCode] ?? text(row.result),
        row.resolution ? RESOLUTION_LABEL[row.resolution as Resolution] : null,
        text(row.scanned_by),
        timeCell(row.scanned_at),
        text(row.note),
      ]);
    },
  },
  {
    key: "missing",
    name: "Missing assets",
    description: "Assets marked missing, when and by whom, and who last held them.",
    rangeLabel: "Marked missing",
    filters: ["range", "category", "department", "location"],
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "holder", label: "Last held by", kind: "text" },
      { key: "department", label: "Department", kind: "text" },
      { key: "location", label: "Location", kind: "text" },
      { key: "since", label: "Missing since", kind: "datetime" },
      { key: "why", label: "Recorded as", kind: "text" },
      { key: "nbv", label: "Net book value (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null }, actor, null);
      const parts = [where.sql, "a.status = 'MISSING'"];
      const params = [...where.params];
      const since = "(SELECT MAX(e.created_at) FROM asset_events e WHERE e.asset_id = a.id AND e.to_status = 'MISSING')";
      if (filter.from) {
        parts.push(`${since} >= ?`);
        params.push(filter.from);
      }
      if (filter.to) {
        parts.push(`${since} < DATE_ADD(?, INTERVAL 1 DAY)`);
        params.push(filter.to);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT a.asset_tag, a.name, c.name AS category, u.name AS holder, d.name AS department, l.name AS location, ${since} AS since,
                (SELECT e.summary FROM asset_events e WHERE e.asset_id = a.id AND e.to_status = 'MISSING' ORDER BY e.id DESC LIMIT 1) AS why, ${BOOK_SQL} AS nbv
           ${ASSET_JOINS} WHERE ${parts.join(" AND ")} ORDER BY since DESC ${LIMIT}`,
        params,
      );
      return rows.map((row) => [text(row.asset_tag), text(row.name), text(row.category), text(row.holder), text(row.department), text(row.location), timeCell(row.since), text(row.why), moneyCell(row.nbv)]);
    },
  },
  {
    key: "idle",
    name: "Idle assets",
    description: "Assets in stock (available) with nothing recorded on them for more than the chosen number of days.",
    filters: ["days", "category", "department", "location"],
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "location", label: "Location", kind: "text" },
      { key: "last", label: "Last activity", kind: "datetime" },
      { key: "idle", label: "Idle (days)", kind: "number" },
      { key: "condition", label: "Condition", kind: "text" },
      { key: "nbv", label: "Net book value (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null, from: null, to: null }, actor, null);
      const last = "COALESCE((SELECT MAX(e.created_at) FROM asset_events e WHERE e.asset_id = a.id), a.created_at)";
      const [rows] = await db.query<Row[]>(
        `SELECT a.asset_tag, a.name, c.name AS category, l.name AS location, ${last} AS last_at, DATEDIFF(UTC_TIMESTAMP(), ${last}) AS idle_days, a.asset_condition, ${BOOK_SQL} AS nbv
           ${ASSET_JOINS} WHERE ${where.sql} AND a.status = 'AVAILABLE' AND ${last} < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) ORDER BY idle_days DESC ${LIMIT}`,
        [...where.params, filter.days],
      );
      return rows.map((row) => [text(row.asset_tag), text(row.name), text(row.category), text(row.location), timeCell(row.last_at), Number(row.idle_days), words(row.asset_condition), moneyCell(row.nbv)]);
    },
  },
  {
    key: "depreciation",
    name: "Depreciation schedule",
    description: "Book depreciation per asset for a financial year: opening value, charge, closing value and accumulated depreciation (forecast from the schedule), with what has been approved and posted.",
    filters: ["fy", "category", "department", "location"],
    needs: "view_financial",
    columns: [
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "category", label: "Category", kind: "text" },
      { key: "method", label: "Method", kind: "text" },
      { key: "start", label: "Depreciation from", kind: "date" },
      { key: "cost", label: "Capitalised cost (₹)", kind: "number", financial: true },
      { key: "opening", label: "Opening value (₹)", kind: "number", financial: true },
      { key: "charge", label: "Charge for the year (₹)", kind: "number", financial: true },
      { key: "closing", label: "Closing value (₹)", kind: "number", financial: true },
      { key: "accumulated", label: "Accumulated (₹)", kind: "number", financial: true },
      { key: "posted", label: "Approved and posted in the year (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => depreciationRows(filter, actor, db),
  },
  {
    key: "disposal",
    name: "Disposal report",
    description: "Disposals: method, approval, the value received, the book value at disposal and the gain or loss.",
    rangeLabel: "Asked on",
    filters: ["range", "category", "status"],
    statuses: ["PENDING_APPROVAL", "APPROVED", "COMPLETED", "REJECTED", "CANCELLED"].map((value) => ({ value, label: words(value)! })),
    columns: [
      { key: "no", label: "Disposal", kind: "text" },
      { key: "tag", label: "Asset ID", kind: "text" },
      { key: "name", label: "Asset", kind: "text" },
      { key: "method", label: "Method", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "request", label: "Approval request", kind: "text" },
      { key: "buyer", label: "Buyer / vendor", kind: "text" },
      { key: "wiped", label: "Data wiped", kind: "text" },
      { key: "asked", label: "Asked on", kind: "datetime" },
      { key: "completed", label: "Completed", kind: "datetime" },
      { key: "proposed", label: "Expected value (₹)", kind: "number", financial: true },
      { key: "final", label: "Final value (₹)", kind: "number", financial: true },
      { key: "nbv", label: "Book value at disposal (₹)", kind: "number", financial: true },
      { key: "gain", label: "Gain / loss (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, actor, db) => {
      const where = assetWhere({ ...filter, status: null }, actor, "ds.created_at", { status: false });
      const parts = [where.sql.replace("a.is_draft = FALSE AND ", "")];
      const params = [...where.params];
      if (filter.status) {
        parts.push("ds.status = ?");
        params.push(filter.status);
      }
      const [rows] = await db.query<Row[]>(
        `SELECT ds.disposal_no, a.asset_tag, a.name, ds.method, ds.status, r.request_no, COALESCE(ds.buyer, v.name) AS buyer, ds.data_wiped, ds.created_at, ds.completed_at, ds.proposed_value, ds.final_value, ds.nbv_at_disposal, ds.gain_loss
           FROM asset_disposals ds JOIN assets a ON a.id = ds.asset_id LEFT JOIN approval_requests r ON r.id = ds.request_id LEFT JOIN asset_vendors v ON v.id = ds.vendor_id
          WHERE ${parts.join(" AND ")} ORDER BY ds.id DESC ${LIMIT}`,
        params,
      );
      return rows.map((row) => [text(row.disposal_no), text(row.asset_tag), text(row.name), words(row.method), words(row.status), text(row.request_no), text(row.buyer), row.data_wiped ? "Yes" : "No", timeCell(row.created_at), timeCell(row.completed_at), moneyCell(row.proposed_value), moneyCell(row.final_value), moneyCell(row.nbv_at_disposal), moneyCell(row.gain_loss)]);
    },
  },
  {
    key: "licences",
    name: "Software licences",
    description: "Licences and subscriptions: seats bought and in use, renewal and status.",
    rangeLabel: "Renews",
    filters: ["range", "department", "status"],
    statuses: ["ACTIVE", "EXPIRED", "CANCELLED"].map((value) => ({ value, label: words(value)! })),
    columns: [
      { key: "no", label: "Licence", kind: "text" },
      { key: "name", label: "Name", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "type", label: "Licence type", kind: "text" },
      { key: "publisher", label: "Publisher", kind: "text" },
      { key: "seats", label: "Seats", kind: "number" },
      { key: "used", label: "In use", kind: "number" },
      { key: "renewal", label: "Renews", kind: "date" },
      { key: "status", label: "Status", kind: "text" },
      { key: "owner", label: "Owner", kind: "text" },
      { key: "cost", label: "Cost (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, _actor, db) => licenceRows(filter, db, false),
  },
  {
    key: "subscriptions",
    name: "Subscription renewals",
    description: "Subscriptions and term licences renewing in the date range (default: the next 90 days).",
    rangeLabel: "Renews",
    filters: ["range", "department"],
    columns: [
      { key: "no", label: "Licence", kind: "text" },
      { key: "name", label: "Name", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "cycle", label: "Billing", kind: "text" },
      { key: "renewal", label: "Renews", kind: "date" },
      { key: "left", label: "Days left", kind: "number" },
      { key: "auto", label: "Auto-renews", kind: "text" },
      { key: "owner", label: "Owner", kind: "text" },
      { key: "cost", label: "Cost (₹)", kind: "number", financial: true },
    ],
    rows: async (filter, _actor, db) => licenceRows(filter, db, true),
  },
];

function addDaysText(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

async function licenceRows(filter: AssetReportFilter, db: Queryable, renewals: boolean): Promise<Cell[][]> {
  const parts = ["1 = 1"];
  const params: unknown[] = [];
  const today = todayIndia();
  const from = renewals ? (filter.from ?? (filter.to ? null : today)) : filter.from;
  const to = renewals ? (filter.to ?? (filter.from ? null : addDaysText(today, 90))) : filter.to;
  if (renewals) parts.push("li.status = 'ACTIVE' AND li.renewal_date IS NOT NULL AND (li.kind = 'SUBSCRIPTION' OR li.billing_cycle <> 'ONE_TIME')");
  if (from) {
    parts.push("li.renewal_date >= ?");
    params.push(from);
  }
  if (to) {
    parts.push("li.renewal_date <= ?");
    params.push(to);
  }
  if (filter.departmentId) {
    parts.push("li.department_id = ?");
    params.push(filter.departmentId);
  }
  if (!renewals && filter.status) {
    parts.push("li.status = ?");
    params.push(filter.status);
  }
  const [rows] = await db.query<Row[]>(
    `SELECT li.license_no, li.name, li.kind, li.license_type, li.publisher, li.seats, li.renewal_date, li.status, ou.name AS owner, li.cost, v.name AS vendor, li.billing_cycle, li.auto_renew,
            DATEDIFF(li.renewal_date, ?) AS days_left,
            (SELECT COUNT(*) FROM asset_license_assignments la WHERE la.license_id = li.id AND la.released_at IS NULL) AS used
       FROM asset_licenses li LEFT JOIN users ou ON ou.id = li.owner_user_id LEFT JOIN asset_vendors v ON v.id = li.vendor_id
      WHERE ${parts.join(" AND ")} ORDER BY ${renewals ? "li.renewal_date" : "li.name"} ${LIMIT}`,
    [today, ...params],
  );
  if (renewals) return rows.map((row) => [text(row.license_no), text(row.name), words(row.kind), text(row.vendor), words(row.billing_cycle), dateCell(row.renewal_date), row.days_left === null ? null : Number(row.days_left), row.auto_renew ? "Yes" : "No", text(row.owner), moneyCell(row.cost)]);
  return rows.map((row) => [text(row.license_no), text(row.name), words(row.kind), words(row.license_type), text(row.publisher), Number(row.seats), Number(row.used), dateCell(row.renewal_date), words(row.status), text(row.owner), moneyCell(row.cost)]);
}

// ---- financial years ----
export async function currentFyStart(db: Queryable = getDbPool()): Promise<string> {
  const settings = await getAssetSettings(db);
  return monthText(fyOf(monthOf(todayIndia()), settings.fyStartMonth).startIndex);
}

export async function fyChoices(db: Queryable = getDbPool()): Promise<{ value: string; label: string }[]> {
  const settings = await getAssetSettings(db);
  const current = fyOf(monthOf(todayIndia()), settings.fyStartMonth);
  const choices: { value: string; label: string }[] = [];
  for (let offset = 2; offset >= -6; offset--) {
    const start = monthText(current.startIndex + offset * 12);
    choices.push({ value: start, label: fyOf(start, settings.fyStartMonth).label });
  }
  return choices;
}

const DEP_COLUMNS = "a.id, a.asset_tag, a.name, a.dep_method, a.capitalized_cost, a.residual_value, a.useful_life_months, a.wdv_rate_percent, a.pro_rata, a.dep_start_date, a.opening_accumulated_dep, a.opening_as_of, a.disposed_at";

// Register-wide schedule for one FY (forecast from each asset's own schedule).
async function depreciationRows(filter: AssetReportFilter, actor: AssetActor, db: Queryable): Promise<Cell[][]> {
  const settings = await getAssetSettings(db);
  const fyStart = filter.fy ?? (await currentFyStart(db));
  const fy = fyOf(fyStart, settings.fyStartMonth);
  const fyEnd = monthText(fy.endIndex);
  const where = assetWhere({ ...filter, status: null, from: null, to: null, personId: null }, actor, null, { status: false });
  const [rows] = await db.query<Row[]>(
    `SELECT ${DEP_COLUMNS}, c.name AS category,
            (SELECT COALESCE(SUM(e.charge), 0) FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id WHERE e.asset_id = a.id AND p.status = 'LOCKED' AND p.fy_label = ?) AS posted
       ${ASSET_JOINS} WHERE ${where.sql} AND a.dep_method <> 'NONE' AND a.capitalized_cost IS NOT NULL AND a.dep_start_date IS NOT NULL AND a.dep_start_date <= LAST_DAY(?)
      ORDER BY a.asset_tag ${LIMIT}`,
    [fy.label, ...where.params, `${fyEnd}-01`],
  );
  const out: Cell[][] = [];
  for (const row of rows) {
    const params = paramsOf(row as never, settings.fyStartMonth);
    if (!params) continue;
    let year;
    try {
      year = annualSchedule(projectSchedule(params, fyEnd)).find((y) => y.fy === fy.label);
    } catch {
      continue; // invalid settings on the asset: shown on the asset's page, not here
    }
    if (!year) continue;
    out.push([text(row.asset_tag), text(row.name), text(row.category), text(row.dep_method), dateCell(row.dep_start_date), paise(params.cost), paise(year.opening), paise(year.charge), paise(year.closing), paise(year.accumulated), moneyCell(row.posted)]);
  }
  return out;
}

// ---- the public surface ----
export interface ReportInfo {
  key: string;
  name: string;
  description: string;
  rangeLabel: string | null;
  filters: FilterKey[];
  statuses: { value: string; label: string }[];
}

const isHrOnly = (actor: { roles: readonly string[] }) => actor.roles.includes("ASSET_HR") && !actor.roles.includes("SUPER_ADMIN") && !ASSET_ROLES.some((role) => role !== "ASSET_HR" && actor.roles.includes(role));

function allowed(definition: Definition, actor: { roles: readonly string[]; id: number }): boolean {
  if (!can(actor, "reports")) return false;
  if (definition.needs && !can(actor, definition.needs)) return false;
  if (isHrOnly(actor) && !definition.hr) return false;
  return true;
}

export function reportsFor(actor: { id: number; roles: readonly string[] }): ReportInfo[] {
  return DEFINITIONS.filter((definition) => allowed(definition, actor)).map((definition) => ({ key: definition.key, name: definition.name, description: definition.description, rangeLabel: definition.rangeLabel ?? null, filters: definition.filters, statuses: definition.statuses ?? [] }));
}

const idParam = (value: string | undefined): number | null => (value && /^\d{1,10}$/.test(value) ? Number(value) : null);

export function parseReportFilter(query: Readonly<Record<string, string | undefined>>): AssetReportFilter {
  const date = (value: string | undefined) => (value && DATE_RE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null);
  const days = Number(query.days);
  return {
    from: date(query.from),
    to: date(query.to),
    categoryId: idParam(query.category),
    departmentId: idParam(query.department),
    locationId: idParam(query.location),
    status: query.status && /^[A-Z_]{3,20}$/.test(query.status) ? query.status : null,
    personId: idParam(query.person ?? query.holder),
    days: Number.isInteger(days) && days >= 1 && days <= 3650 ? days : 30,
    auditId: idParam(query.audit),
    fy: query.fy && /^\d{4}-(0[1-9]|1[0-2])$/.test(query.fy) ? query.fy : null,
    q: (query.q ?? "").trim().slice(0, 100) || null,
    includeDisposed: query.disposed === "1",
  };
}

// Removes the columns the viewer may not see (server side).
export function visibleColumns(columns: readonly ReportColumn[], actor: { id: number; roles: readonly string[] }): boolean[] {
  return columns.map((column) => (!column.financial || can(actor, "view_financial")) && (!column.infra || can(actor, "view_infra")));
}

export async function runAssetReport(key: string, filter: AssetReportFilter, actor: AssetActor, db: Queryable = getDbPool()): Promise<{ info: ReportInfo; result: ReportResult } | null> {
  const definition = DEFINITIONS.find((item) => item.key === key);
  if (!definition || !allowed(definition, actor)) return null;
  if (definition.statuses && filter.status && !definition.statuses.some((status) => status.value === filter.status)) filter = { ...filter, status: null };
  const all = await definition.rows(filter, actor, db);
  const keep = visibleColumns(definition.columns, actor);
  const truncated = all.length > ASSET_REPORT_MAX_ROWS;
  const rows = all.slice(0, ASSET_REPORT_MAX_ROWS).map((row) => row.filter((_cell, index) => keep[index]));
  const columns = definition.columns.filter((_column, index) => keep[index]).map(({ key: columnKey, label, kind }) => ({ key: columnKey, label, kind }));
  const info = reportsFor(actor).find((item) => item.key === key)!;
  return { info, result: { columns, rows, truncated } };
}

// ---- finance exports (view_financial only; the callers check too) ----
export async function periodReport(periodId: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<{ title: string; result: ReportResult } | null> {
  if (!can(actor, "view_financial")) return null;
  const [periods] = await db.query<Row[]>("SELECT period_month, fy_label, status FROM asset_dep_periods WHERE id = ?", [periodId]);
  const period = periods[0];
  if (!period) return null;
  const entries = await periodEntries(periodId, db);
  return {
    title: `Book depreciation ${String(period.period_month)} (${String(period.fy_label)}, ${words(period.status)})`,
    result: {
      columns: [
        { key: "tag", label: "Asset ID", kind: "text" },
        { key: "name", label: "Asset", kind: "text" },
        { key: "kind", label: "Entry", kind: "text" },
        { key: "method", label: "Method", kind: "text" },
        { key: "days", label: "Days in use", kind: "number" },
        { key: "opening", label: "Opening value (₹)", kind: "number" },
        { key: "charge", label: "Charge (₹)", kind: "number" },
        { key: "closing", label: "Closing value (₹)", kind: "number" },
        { key: "accumulated", label: "Accumulated (₹)", kind: "number" },
        { key: "note", label: "Note", kind: "text" },
      ],
      rows: entries.map((entry) => [entry.assetTag, entry.assetName, words(entry.kind), entry.method, entry.daysInUse, Number(entry.opening), Number(entry.charge), Number(entry.closing), Number(entry.accumulated), entry.note]),
      truncated: false,
    },
  };
}

export async function assetScheduleReport(assetId: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<{ title: string; result: ReportResult } | null> {
  if (!can(actor, "view_financial")) return null;
  const [assets] = await db.query<Row[]>("SELECT asset_tag, name FROM assets WHERE id = ? AND deleted_at IS NULL AND is_draft = FALSE", [assetId]);
  const asset = assets[0];
  if (!asset) return null;
  const schedule = await assetSchedule(assetId, db);
  return {
    title: `Depreciation schedule ${String(asset.asset_tag ?? "")} ${String(asset.name)}`.trim(),
    result: {
      columns: [
        { key: "month", label: "Month", kind: "text" },
        { key: "fy", label: "Financial year", kind: "text" },
        { key: "days", label: "Days in use", kind: "number" },
        { key: "opening", label: "Opening value (₹)", kind: "number" },
        { key: "charge", label: "Charge (₹)", kind: "number" },
        { key: "closing", label: "Closing value (₹)", kind: "number" },
        { key: "accumulated", label: "Accumulated (₹)", kind: "number" },
      ],
      rows: schedule.monthly.map((row) => [row.month, row.fy, row.daysInUse, paise(row.opening), paise(row.charge), paise(row.closing), paise(row.accumulated)]),
      truncated: false,
    },
  };
}

export interface CategorySummary {
  category: string;
  assets: number;
  purchaseCost: string;
  capitalised: string;
  accumulated: string;
  nbv: string;
  maintenance: string;
  disposalValue: string;
  gainLoss: string;
}

// Financial summary per category (view_financial only).
export async function financialSummary(actor: AssetActor, db: Queryable = getDbPool()): Promise<CategorySummary[] | null> {
  if (!can(actor, "view_financial")) return null;
  const [rows] = await db.query<Row[]>(
    `SELECT c.name AS category, COUNT(*) AS assets, SUM(COALESCE(a.purchase_cost, 0)) AS purchase_cost, SUM(COALESCE(a.capitalized_cost, 0)) AS capitalised,
            SUM(IF(a.status = 'DISPOSED', 0, COALESCE(${ACCUM_SQL}, 0))) AS accumulated, SUM(IF(a.status = 'DISPOSED', 0, COALESCE(${BOOK_SQL}, 0))) AS nbv,
            SUM((SELECT COALESCE(SUM(mt.cost), 0) FROM asset_maintenance mt WHERE mt.asset_id = a.id AND mt.status <> 'CANCELLED')) AS maintenance,
            SUM((SELECT COALESCE(SUM(ds.final_value), 0) FROM asset_disposals ds WHERE ds.asset_id = a.id AND ds.status = 'COMPLETED')) AS disposal_value,
            SUM((SELECT COALESCE(SUM(ds.gain_loss), 0) FROM asset_disposals ds WHERE ds.asset_id = a.id AND ds.status = 'COMPLETED')) AS gain_loss
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
      WHERE a.deleted_at IS NULL AND a.is_draft = FALSE
      GROUP BY c.id, c.name ORDER BY c.name`,
  );
  const dec = (value: unknown) => (value === null || value === undefined ? "0.00" : Number(value).toFixed(2));
  return rows.map((row) => ({
    category: String(row.category),
    assets: Number(row.assets),
    purchaseCost: dec(row.purchase_cost),
    capitalised: dec(row.capitalised),
    accumulated: dec(row.accumulated),
    nbv: dec(row.nbv),
    maintenance: dec(row.maintenance),
    disposalValue: dec(row.disposal_value),
    gainLoss: dec(row.gain_loss),
  }));
}

// ---- retire & dispose read model (the disposals page) ----
export interface RetirementRow {
  id: number;
  retireNo: string;
  kind: "RETIRE" | "WRITE_OFF";
  assetId: number;
  assetTag: string | null;
  assetName: string;
  status: string;
  reason: string;
  requestId: number | null;
  requestNo: string | null;
  requestedByName: string | null;
  createdAt: Date;
  failureReason: string | null;
}
export interface DisposalRow {
  id: number;
  disposalNo: string;
  assetId: number;
  assetTag: string | null;
  assetName: string;
  method: string;
  status: string;
  reason: string;
  buyer: string | null;
  requestId: number | null;
  requestNo: string | null;
  requestedByName: string | null;
  createdAt: Date;
  completedAt: Date | null;
  dataWiped: boolean;
  proposedValue: string | null;
  finalValue: string | null;
  nbvAtDisposal: string | null;
  gainLoss: string | null;
}

export async function listRetireDispose(actor: AssetActor, db: Queryable = getDbPool()): Promise<{ retirements: RetirementRow[]; disposals: DisposalRow[] } | null> {
  if (!can(actor, "view_all")) return null;
  const financial = can(actor, "view_financial");
  const [retirements] = await db.query<Row[]>(
    `SELECT rt.*, a.asset_tag, a.name AS asset_name, r.request_no, u.name AS requested_by_name FROM asset_retirements rt JOIN assets a ON a.id = rt.asset_id
       LEFT JOIN approval_requests r ON r.id = rt.request_id LEFT JOIN users u ON u.id = rt.requested_by ORDER BY rt.id DESC LIMIT 500`,
  );
  const [disposals] = await db.query<Row[]>(
    `SELECT ds.*, a.asset_tag, a.name AS asset_name, r.request_no, u.name AS requested_by_name, v.name AS vendor_name FROM asset_disposals ds JOIN assets a ON a.id = ds.asset_id
       LEFT JOIN approval_requests r ON r.id = ds.request_id LEFT JOIN users u ON u.id = ds.requested_by LEFT JOIN asset_vendors v ON v.id = ds.vendor_id ORDER BY ds.id DESC LIMIT 500`,
  );
  const money = (value: unknown) => (financial && value !== null && value !== undefined ? String(value) : null);
  return {
    retirements: retirements.map((row) => ({
      id: Number(row.id),
      retireNo: String(row.retire_no),
      kind: row.kind as RetirementRow["kind"],
      assetId: Number(row.asset_id),
      assetTag: text(row.asset_tag),
      assetName: String(row.asset_name),
      status: String(row.status),
      reason: String(row.reason),
      requestId: row.request_id === null ? null : Number(row.request_id),
      requestNo: text(row.request_no),
      requestedByName: text(row.requested_by_name),
      createdAt: row.created_at as Date,
      failureReason: text(row.failure_reason),
    })),
    disposals: disposals.map((row) => ({
      id: Number(row.id),
      disposalNo: String(row.disposal_no),
      assetId: Number(row.asset_id),
      assetTag: text(row.asset_tag),
      assetName: String(row.asset_name),
      method: String(row.method),
      status: String(row.status),
      reason: String(row.reason),
      buyer: text(row.buyer) ?? text(row.vendor_name),
      requestId: row.request_id === null ? null : Number(row.request_id),
      requestNo: text(row.request_no),
      requestedByName: text(row.requested_by_name),
      createdAt: row.created_at as Date,
      completedAt: (row.completed_at as Date | null) ?? null,
      dataWiped: Boolean(row.data_wiped),
      proposedValue: money(row.proposed_value),
      finalValue: money(row.final_value),
      nbvAtDisposal: money(row.nbv_at_disposal),
      gainLoss: money(row.gain_loss),
    })),
  };
}

// Assets that can be picked for each step (Asset IDs for the form's suggestions).
export async function eligibleAssets(kind: "RETIRE" | "WRITE_OFF" | "DISPOSE", db: Queryable = getDbPool()): Promise<{ id: number; assetTag: string; name: string }[]> {
  const statuses = kind === "RETIRE" ? ["AVAILABLE", "DAMAGED"] : kind === "WRITE_OFF" ? ["MISSING"] : ["RETIRED"];
  const [rows] = await db.query<Row[]>(
    `SELECT a.id, a.asset_tag, a.name FROM assets a WHERE a.deleted_at IS NULL AND a.is_draft = FALSE AND a.asset_tag IS NOT NULL AND a.status IN (?)
        AND NOT EXISTS (SELECT 1 FROM asset_retirements r WHERE r.open_asset_id = a.id) AND NOT EXISTS (SELECT 1 FROM asset_disposals d WHERE d.open_asset_id = a.id)
      ORDER BY a.asset_tag LIMIT 500`,
    [statuses],
  );
  return rows.map((row) => ({ id: Number(row.id), assetTag: String(row.asset_tag), name: String(row.name) }));
}
