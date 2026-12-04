import { describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";

// v1.109.0 (D-634): migration M3 (202612031100_analytics_indexes.sql) is
// applied by the runner and recorded, and each index has the columns the
// EXPLAIN run chose (tests/perf/v1109-indexes.perf.test.ts).
const EXPECTED: [table: string, index: string, columns: string[]][] = [
  ["task_events", "idx_task_events_type_created", ["event_type", "created_at"]],
  ["tasks", "idx_tasks_completed", ["completed_at"]],
  ["tickets", "idx_tickets_submitted", ["submitted_at"]],
];

describe("migration M3 (D-634)", () => {
  it("is recorded in schema_migrations", async () => {
    const [rows] = await getDbPool().query<RowDataPacket[]>("SELECT filename FROM schema_migrations WHERE filename = '202612031100_analytics_indexes.sql'");
    expect(rows).toHaveLength(1);
  });

  it.each(EXPECTED)("%s has %s on the expected columns", async (table, index, columns) => {
    const [rows] = await getDbPool().query<RowDataPacket[]>(
      "SELECT COLUMN_NAME AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? ORDER BY SEQ_IN_INDEX",
      [table, index],
    );
    expect(rows.map((row) => row.c)).toEqual(columns);
  });
});
