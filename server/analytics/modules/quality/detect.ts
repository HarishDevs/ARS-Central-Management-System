import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { logError } from "@/lib/logging/logger";
import { qualityCheckRecords, qualityCheckSql, type QualityCheckSql, type QualityRecord } from "@/lib/db/repositories/analytics-center.repository";
import { indiaToday } from "@/server/analytics/periods";
import type { Scope, Viewer } from "@/server/analytics/scope";
import { CHECK_SEVERITY, isCheckKey, type IssueStatus } from "@/server/analytics/modules/quality/spec";

// v1.106.0 (D-604, D-606; Stage 1 audit §8 "v1.106.0": "the 14 check counts
// equal the open issues per check after detection"): the detection run. It runs
// the 14 checks over the whole organisation (their SQL, unchanged) and brings
// dq_issues in line with what they find, idempotently:
//  - a record found with no issue yet          → a new OPEN issue (DETECTED);
//  - found, issue Open / Reopened             → last_seen_at moves on (no event);
//  - found, issue Fixed / Verified            → REOPENED, the same issue (D-606);
//  - not found, issue Open / Reopened         → FIXED by the run (AUTO_FIXED,
//                                               fixed_by NULL), waiting to be verified;
//  - not found, issue Fixed / Verified        → unchanged.
// So, right after a run, the Open + Reopened issues of each check are exactly
// the records the check counts. One run at a time (a MySQL named lock per
// database); each check is brought in line in its own transaction.
const ORGANISATION: Scope = { kind: "ORGANISATION", label: "Whole organisation" };
const SYSTEM: Viewer = { id: 0, roles: ["IT_ADMIN"] };
const LOCK = "LEFT(CONCAT('ars_dq_detect:', COALESCE(DATABASE(), '')), 64)";

export interface DetectionResult {
  ran: boolean; // false: another run held the lock
  found: number;
  created: number;
  reopened: number;
  autoFixed: number;
  perCheck: Record<string, number>;
}

export const organisationChecks = (today: string): QualityCheckSql[] => qualityCheckSql(ORGANISATION, SYSTEM, today);

const cut = (value: string | null, max: number) => (value === null ? null : value.slice(0, max));

async function syncCheck(connection: PoolConnection, check: QualityCheckSql, records: QualityRecord[], now: Date): Promise<{ created: number; reopened: number; autoFixed: number }> {
  const [existing] = await connection.query<(RowDataPacket & { id: number; entity_key: string; status: IssueStatus })[]>("SELECT id, entity_key, status FROM dq_issues WHERE check_key = ? FOR UPDATE", [check.key]);
  const byKey = new Map(existing.map((row) => [String(row.entity_key), { id: Number(row.id), status: row.status }]));
  const seen = new Set<string>();
  let created = 0;
  let reopened = 0;
  let autoFixed = 0;
  const severity = isCheckKey(check.key) ? CHECK_SEVERITY[check.key] : "MEDIUM";
  for (const record of records) {
    if (seen.has(record.key)) continue;
    seen.add(record.key);
    const issue = byKey.get(record.key);
    const fields = [record.entityId, cut(record.ref, 80) ?? "", cut(record.title, 300), record.departmentId, now];
    if (!issue) {
      const [result] = await connection.query<ResultSetHeader>(
        `INSERT INTO dq_issues (check_key, module, entity_type, entity_id, entity_key, entity_ref, entity_title, department_id, severity, status, detected_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
        [check.key, check.module, record.entity, record.entityId, record.key, cut(record.ref, 80) ?? "", cut(record.title, 300), record.departmentId, severity, now, now],
      );
      await connection.query("INSERT INTO dq_issue_events (issue_id, actor_id, event_type, to_status, note) VALUES (?, NULL, 'DETECTED', 'OPEN', ?)", [result.insertId, `Found by the check “${check.label}”.`]);
      created += 1;
    } else if (issue.status === "FIXED" || issue.status === "VERIFIED") {
      await connection.query(
        "UPDATE dq_issues SET entity_id = ?, entity_ref = ?, entity_title = ?, department_id = ?, last_seen_at = ?, status = 'REOPENED', reopen_count = reopen_count + 1, fixed_at = NULL, fixed_by = NULL, verified_at = NULL, verified_by = NULL, row_version = row_version + 1 WHERE id = ?",
        [...fields, issue.id],
      );
      await connection.query("INSERT INTO dq_issue_events (issue_id, actor_id, event_type, from_status, to_status, note) VALUES (?, NULL, 'REOPENED', ?, 'REOPENED', 'Found again by the check run.')", [issue.id, issue.status]);
      reopened += 1;
    } else {
      await connection.query("UPDATE dq_issues SET entity_id = ?, entity_ref = ?, entity_title = ?, department_id = ?, last_seen_at = ? WHERE id = ?", [...fields, issue.id]);
    }
  }
  for (const [key, issue] of byKey) {
    if (seen.has(key) || (issue.status !== "OPEN" && issue.status !== "REOPENED")) continue;
    await connection.query("UPDATE dq_issues SET status = 'FIXED', fixed_at = ?, fixed_by = NULL, row_version = row_version + 1 WHERE id = ?", [now, issue.id]);
    await connection.query("INSERT INTO dq_issue_events (issue_id, actor_id, event_type, from_status, to_status, note) VALUES (?, NULL, 'AUTO_FIXED', ?, 'FIXED', 'No longer found by the check run. Verify it.')", [issue.id, issue.status]);
    autoFixed += 1;
  }
  return { created, reopened, autoFixed };
}

export async function runQualityDetection(input: { trigger: "CRON" | "MANUAL"; actorId?: number | null; now?: Date } = { trigger: "CRON" }): Promise<DetectionResult> {
  const now = new Date(Math.floor((input.now ?? new Date()).getTime() / 1000) * 1000);
  const lock = await getDbPool().getConnection();
  try {
    const [[got]] = await lock.query<RowDataPacket[]>(`SELECT GET_LOCK(${LOCK}, 0) AS got`);
    if (Number(got?.got) !== 1) {
      lock.release();
      return { ran: false, found: 0, created: 0, reopened: 0, autoFixed: 0, perCheck: {} };
    }
  } catch (error) {
    lock.release();
    throw error;
  }
  try {
    const today = indiaToday(now);
    const [run] = await getDbPool().query<ResultSetHeader>("INSERT INTO dq_detection_runs (run_day, trigger_kind, actor_id, started_at) VALUES (?, ?, ?, ?)", [today, input.trigger, input.actorId ?? null, now]);
    const result: DetectionResult = { ran: true, found: 0, created: 0, reopened: 0, autoFixed: 0, perCheck: {} };
    for (const check of organisationChecks(today)) {
      const records = await qualityCheckRecords(check);
      result.perCheck[check.key] = records.length;
      result.found += records.length;
      const counts = await withTransaction((connection) => syncCheck(connection, check, records, now));
      result.created += counts.created;
      result.reopened += counts.reopened;
      result.autoFixed += counts.autoFixed;
    }
    await getDbPool().query("UPDATE dq_detection_runs SET finished_at = ?, found = ?, created_issues = ?, reopened = ?, auto_fixed = ?, counts_json = ? WHERE id = ?", [new Date(), result.found, result.created, result.reopened, result.autoFixed, JSON.stringify(result.perCheck), run.insertId]);
    return result;
  } finally {
    try {
      await lock.query(`SELECT RELEASE_LOCK(${LOCK})`);
      lock.release();
    } catch (error) {
      logError("data quality: couldn't release the detection lock", error);
      lock.destroy();
    }
  }
}

// The job runner's "dataQuality" step: once per India day (the first run of
// the day that finds no scheduled run yet). A manual run doesn't count.
export async function runDailyQualityDetection(now = new Date()): Promise<Record<string, number | string>> {
  const today = indiaToday(now);
  const [[done]] = await getDbPool().query<RowDataPacket[]>("SELECT EXISTS(SELECT 1 FROM dq_detection_runs WHERE run_day = ? AND trigger_kind = 'CRON' AND finished_at IS NOT NULL) AS done", [today]);
  if (Number(done?.done)) return { skipped: "already ran today" };
  const result = await runQualityDetection({ trigger: "CRON", now });
  if (!result.ran) return { skipped: "already running" };
  return { found: result.found, created: result.created, reopened: result.reopened, autoFixed: result.autoFixed };
}

// When the checks last ran (the page's "Last checked").
export async function lastDetection(): Promise<{ at: Date; trigger: string; found: number } | null> {
  const [rows] = await getDbPool().query<(RowDataPacket & { finished_at: Date; trigger_kind: string; found: number })[]>("SELECT finished_at, trigger_kind, found FROM dq_detection_runs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1");
  const row = rows[0];
  return row ? { at: new Date(row.finished_at), trigger: String(row.trigger_kind), found: Number(row.found) } : null;
}
