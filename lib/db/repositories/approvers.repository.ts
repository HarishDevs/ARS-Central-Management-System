import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { isApproverEligible, type ApproverStatus } from "@/server/approvals/approver-rules";
import { NO_COVER_FACTS, routeNamesPerson, type CoverFacts } from "@/server/approvals/needs-cover";
import type { WorkflowDefinition } from "@/server/engine/types";

// Approver eligibility reads (S11-03, D-085).
const STATUS_SQL = `SELECT u.id, u.name, u.login_id, u.active, u.is_break_glass, d.name AS designation, COALESCE(d.is_approver, FALSE) AS designation_is_approver, dep.name AS department_name
  FROM users u LEFT JOIN designations d ON d.id = u.designation_id LEFT JOIN departments dep ON dep.id = u.department_id`;

type StatusRow = RowDataPacket & { id: number; name: string; login_id: string; active: number; is_break_glass: number; designation: string | null; designation_is_approver: number; department_name: string | null };

const toStatus = (row: StatusRow): ApproverStatus => ({
  id: row.id,
  name: row.name,
  active: Number(row.active) === 1,
  isBreakGlass: Number(row.is_break_glass) === 1,
  designation: row.designation,
  designationIsApprover: Number(row.designation_is_approver) === 1,
});

export async function approverStatuses(ids: readonly number[], db: Queryable = getDbPool()): Promise<Map<number, ApproverStatus>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const [rows] = await db.query<StatusRow[]>(`${STATUS_SQL} WHERE u.id IN (?)`, [unique]);
  return new Map(rows.map((row) => [row.id, toStatus(row)]));
}

export interface PersonOption {
  id: number;
  name: string;
  loginId: string;
  departmentName: string | null; // v1.52.1: shown below the name
}

// For approver pickers: eligible people, plus any ids passed in `keep`
// (values already saved, which stay selectable until changed).
export async function listApproverOptions(keep: readonly (number | null | undefined)[] = [], db: Queryable = getDbPool()): Promise<PersonOption[]> {
  const keepIds = keep.filter((id): id is number => typeof id === "number");
  const [rows] = await db.query<StatusRow[]>(
    `${STATUS_SQL} WHERE (u.active = TRUE AND u.is_break_glass = FALSE AND d.is_approver = TRUE)${keepIds.length ? " OR u.id IN (?)" : ""} ORDER BY u.name`,
    keepIds.length ? [keepIds] : [],
  );
  return rows.map((row) => {
    const status = toStatus(row);
    return { id: row.id, name: isApproverEligible(status) ? row.name : `${row.name} — not an approver`, loginId: row.login_id, departmentName: row.department_name };
  });
}

// v1.111.0 (D-648): the facts that decide whether a person going out of
// office must name a delegate (server/approvals/needs-cover.ts).
export async function loadCoverFacts(userId: number, db: Queryable = getDbPool()): Promise<CoverFacts> {
  const [[people], [pending], [hod], [reports], [groups], [roles], [routes]] = await Promise.all([
    db.query<(RowDataPacket & { active: number; is_break_glass: number; designation_id: number | null; designation_is_approver: number })[]>(
      `SELECT u.active, u.is_break_glass, u.designation_id, COALESCE(d.is_approver, FALSE) AS designation_is_approver
       FROM users u LEFT JOIN designations d ON d.id = u.designation_id WHERE u.id = ?`,
      [userId],
    ),
    db.query<(RowDataPacket & { total: number })[]>(
      `SELECT COUNT(*) AS total FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id
       WHERE t.approver_id = ? AND t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL`,
      [userId],
    ),
    db.query<RowDataPacket[]>("SELECT 1 FROM departments WHERE hod_user_id = ? AND active = TRUE LIMIT 1", [userId]),
    db.query<RowDataPacket[]>("SELECT 1 FROM users WHERE reporting_manager_id = ? AND active = TRUE AND id <> ? LIMIT 1", [userId, userId]),
    db.query<RowDataPacket[]>("SELECT 1 FROM approver_group_members m JOIN approver_groups g ON g.id = m.group_id WHERE m.user_id = ? AND g.active = TRUE LIMIT 1", [userId]),
    db.query<(RowDataPacket & { code: string })[]>("SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.active = TRUE", [userId]),
    // Live routes: the published version of every active predefined approval
    // type, and the versions open requests run on (custom ones included).
    db.query<(RowDataPacket & { definition_json: Pick<WorkflowDefinition, "nodes"> | string })[]>(
      `SELECT v.definition_json FROM workflow_versions v JOIN workflow_definitions w ON w.id = v.workflow_id
       WHERE v.status = 'PUBLISHED' AND w.active = TRUE AND w.kind = 'PREDEFINED'
       UNION
       SELECT v.definition_json FROM workflow_versions v
       WHERE v.id IN (SELECT r.workflow_version_id FROM approval_requests r WHERE r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL)`,
    ),
  ]);
  const person = people[0];
  if (!person) return NO_COVER_FACTS;
  const definitions = routes.map((row) => {
    try {
      return typeof row.definition_json === "string" ? (JSON.parse(row.definition_json) as Pick<WorkflowDefinition, "nodes">) : row.definition_json;
    } catch {
      return { nodes: [] };
    }
  });
  const designationId = person.designation_id === null ? null : Number(person.designation_id);
  return {
    designationApprover: isApproverEligible({ active: Number(person.active) === 1, isBreakGlass: Number(person.is_break_glass) === 1, designationIsApprover: Number(person.designation_is_approver) === 1 }),
    pendingApprovals: Number(pending[0]?.total ?? 0),
    isHod: hod.length > 0,
    isReportingManager: reports.length > 0,
    inApproverGroup: groups.length > 0,
    namedInRoute: routeNamesPerson(definitions, { id: userId, roleCodes: roles.map((row) => String(row.code)), designationId }),
  };
}
