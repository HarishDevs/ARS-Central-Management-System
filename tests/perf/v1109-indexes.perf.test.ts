import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { generalTypeVersion } from "@/lib/db/repositories/work.repository";
import { percentile } from "@/server/analytics/semantics";
import { createDepartment, createUser } from "../integration/helpers";

// v1.109.0 (Stage 1 audit §7 M3; TD-072, TD-012): which of the candidate indexes
// the heavy Analytics queries would use, with timings before and after, on a
// throw-away database with a realistic large volume (60,000 tasks, 180,000 task
// events, 30,000 tickets). Every query is the module loader's OWN SQL: the pool
// is wrapped while the loader runs, each statement is recorded, then EXPLAINed
// before and after the index is created. An index is recommended only when the
// optimizer picks it AND the loader gets faster. Not part of CI (timing on shared
// runners isn't meaningful). Run (Docker MySQL on 3307, a database of its own):
//   TEST_DB_NAME=ars_approvals_test_v1109 npx vitest run --config vitest.perf.config.ts tests/perf/v1109-indexes.perf.test.ts
// Results: test-results/perf/v1109-indexes.json (summarised in docs/PERFORMANCE_ANALYTICS.md).
const TASKS = 60_000;
const EVENTS_PER_TASK = 3;
const TICKETS = 30_000;
const RUNS = 9;

type Captured = { sql: string; params: unknown[] };
type Timing = { p50: number; p95: number };
interface Candidate {
  name: string; // the index (as migration 202612031100_analytics_indexes.sql names it) and its columns
  key: string;
  table: string;
  create: string;
  drop: string;
  loaders: { name: string; run: () => Promise<unknown> }[];
}
interface Result {
  index: string;
  loader: string;
  before: Timing;
  after: Timing;
  statements: { sql: string; keyBefore: string | null; keyAfter: string | null; rowsBefore: number; rowsAfter: number }[];
  used: boolean;
}

const results: Result[] = [];
let admin = 0;
const viewer = () => ({ id: admin, roles: ["USER", "IT_ADMIN"] as const });

async function timing(run: () => Promise<unknown>): Promise<Timing> {
  await run(); // warm up (buffer pool, plan cache)
  const samples: number[] = [];
  for (let index = 0; index < RUNS; index += 1) {
    const started = performance.now();
    await run();
    samples.push(performance.now() - started);
  }
  const round = (value: number | null) => Math.round((value ?? 0) * 10) / 10;
  return { p50: round(percentile(samples, 50)), p95: round(percentile(samples, 95)) };
}

// Records every statement a loader sends (pool.query and pool.execute).
async function capture(run: () => Promise<unknown>): Promise<Captured[]> {
  const pool = getDbPool() as unknown as { query: (...args: unknown[]) => unknown; execute: (...args: unknown[]) => unknown };
  const seen: Captured[] = [];
  const query = pool.query;
  const execute = pool.execute;
  pool.query = function (this: unknown, ...args: unknown[]) {
    if (typeof args[0] === "string") seen.push({ sql: args[0], params: (args[1] as unknown[]) ?? [] });
    return query.apply(this, args);
  };
  pool.execute = function (this: unknown, ...args: unknown[]) {
    if (typeof args[0] === "string") seen.push({ sql: args[0], params: (args[1] as unknown[]) ?? [] });
    return execute.apply(this, args);
  };
  try {
    await run();
  } finally {
    pool.query = query;
    pool.execute = execute;
  }
  return seen;
}

// The key the optimizer chooses for `table` in a statement (null = a full scan or another table only).
async function explain(statement: Captured, table: string): Promise<{ key: string | null; rows: number } | null> {
  if (!new RegExp(`\\b${table}\\b`).test(statement.sql) || !/^\s*(SELECT|WITH|\()/i.test(statement.sql)) return null;
  const [rows] = await getDbPool().query<RowDataPacket[]>(`EXPLAIN ${statement.sql}`, statement.params);
  const mine = rows.filter((row) => String(row.table ?? "").length > 0);
  const hit = mine.find((row) => row.table && String(row.table).replace(/^.*\./, "") === table && row.key) ?? mine.find((row) => row.key && String(row.key).includes(table.replace(/s$/, ""))) ?? null;
  const rowsTotal = mine.reduce((sum, row) => sum + Number(row.rows ?? 0), 0);
  return { key: hit ? String(hit.key) : null, rows: rowsTotal };
}

async function seed(connection: PoolConnection) {
  const people: number[] = [];
  const departments = await Promise.all([1, 2, 3, 4, 5].map(() => createDepartment(null)));
  for (let index = 0; index < 40; index += 1) people.push(await createUser({ name: `V1109 Perf ${index}`, departmentId: departments[index % departments.length] }));
  admin = await createUser({ name: "V1109 Perf Admin", roles: ["USER", "IT_ADMIN"] });
  const version = (await generalTypeVersion())!.versionId;
  await connection.query("SET SESSION cte_max_recursion_depth = 1000000");
  const ids = people.join(",");
  // Tasks over the last 400 days: a third completed (on time or late), a few cancelled / blocked, the rest open.
  await connection.query(
    `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at)
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${TASKS})
     SELECT CONCAT('PF9-', i), ?, CONCAT('V1109 perf task ', i), ELT(1 + i % 4, 'NORMAL', 'HIGH', 'URGENT', 'NORMAL'),
            ELT(1 + i % 6, 'COMPLETED', 'OPEN', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED', 'CANCELLED'),
            ELT(1 + i % 40, ${ids}), ELT(1 + (i * 7) % 40, ${ids}), ELT(1 + i % 40, ${ids}),
            UTC_TIMESTAMP() - INTERVAL (i % 400) DAY + INTERVAL (i % 20) DAY, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL (i % 400) DAY,
            IF(i % 6 IN (0, 3), UTC_TIMESTAMP() - INTERVAL (i % 400) DAY + INTERVAL (i % 25) DAY, NULL)
     FROM n`,
    [version],
  );
  await connection.query("UPDATE tasks SET completed_at = LEAST(completed_at, UTC_TIMESTAMP()) WHERE task_no LIKE 'PF9-%' AND completed_at IS NOT NULL");
  // Three events per task: CREATE, an EDIT and either STATUS / REOPEN / BLOCK, dated around the task.
  await connection.query(
    `INSERT INTO task_events (task_id, actor_id, event_type, from_status, to_status, created_at)
     SELECT t.id, t.created_by, ELT(k.j, 'CREATE', 'EDIT', ELT(1 + t.id % 3, 'STATUS', 'REOPEN', 'BLOCK')),
            IF(k.j = 3, 'OPEN', NULL), IF(k.j = 3, ELT(1 + t.id % 3, 'IN_PROGRESS', 'OPEN', 'BLOCKED'), NULL), t.created_at + INTERVAL (k.j - 1) DAY
     FROM tasks t JOIN (SELECT 1 AS j UNION ALL SELECT 2 UNION ALL SELECT 3) k WHERE t.task_no LIKE 'PF9-%'`,
  );
  expect(EVENTS_PER_TASK).toBe(3);
  const [[category]] = await connection.query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  await connection.query(
    `INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, requester_department_id, priority, status, assignee_id, due_at, submitted_at, resolved_at, closed_at, submission_key)
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${TICKETS})
     SELECT CONCAT('PF9-', i), ?, ?, CONCAT('V1109 perf ticket ', i), '{}', ELT(1 + i % 40, ${ids}), ?,
            ELT(1 + i % 3, 'HIGH', 'NORMAL', 'URGENT'), ELT(1 + i % 5, 'CLOSED', 'IN_PROGRESS', 'ASSIGNED', 'CLOSED', 'AWAITING_CONFIRMATION'), ELT(1 + (i * 3) % 40, ${ids}),
            UTC_TIMESTAMP() - INTERVAL (i % 400) DAY + INTERVAL 3 DAY, UTC_TIMESTAMP() - INTERVAL (i % 400) DAY,
            IF(i % 5 IN (0, 3, 4), UTC_TIMESTAMP() - INTERVAL (i % 400) DAY + INTERVAL 2 DAY, NULL), IF(i % 5 IN (0, 3), UTC_TIMESTAMP() - INTERVAL (i % 400) DAY + INTERVAL 3 DAY, NULL), CONCAT('pf9-', i)
     FROM n`,
    [Number(category!.id), version, departments[0]],
  );
  await connection.query("UPDATE tickets SET resolved_at = LEAST(resolved_at, UTC_TIMESTAMP()), closed_at = LEAST(closed_at, UTC_TIMESTAMP()) WHERE ticket_no LIKE 'PF9-%'");
  await connection.query("ANALYZE TABLE tasks, task_events, tickets");
}

describe("v1.109.0 candidate indexes (M3), EXPLAIN-driven", () => {
  const candidates: Candidate[] = [];

  beforeAll(async () => {
    const connection = await getDbPool().getConnection();
    try {
      await seed(connection);
    } finally {
      connection.release();
    }
    const tasks = await import("@/server/analytics/modules/tasks/data");
    const tickets = await import("@/server/analytics/modules/tickets/data");
    const executive = await import("@/server/analytics/modules/executive/data");
    const taskContext = (raw: Record<string, string>) => tasks.taskBoardContext(viewer(), { scope: "ORGANISATION", period: "30d", ...raw });
    const ticketContext = (raw: Record<string, string>) => tickets.ticketBoardContext(viewer(), { scope: "ORGANISATION", period: "this_month", ...raw });
    candidates.push(
      {
        name: "idx_task_events_type_created (event_type, created_at)",
        key: "idx_task_events_type_created",
        table: "task_events",
        create: "CREATE INDEX idx_task_events_type_created ON task_events (event_type, created_at)",
        drop: "DROP INDEX idx_task_events_type_created ON task_events",
        loaders: [
          { name: "Task Analytics overview (30 days)", run: async () => tasks.loadOverview(await taskContext({})) },
          { name: "Task Analytics delivery (30 days)", run: async () => tasks.loadDelivery(await taskContext({ tab: "delivery" })) },
          { name: "Task Register, reopened view", run: async () => tasks.loadRegister(await taskContext({ tab: "register", view: "reopened" })) },
        ],
      },
      {
        name: "idx_tasks_completed (completed_at)",
        key: "idx_tasks_completed",
        table: "tasks",
        create: "CREATE INDEX idx_tasks_completed ON tasks (completed_at)",
        drop: "DROP INDEX idx_tasks_completed ON tasks",
        loaders: [
          { name: "Task Register, completed view (30 days)", run: async () => tasks.loadRegister(await taskContext({ tab: "register", view: "completed" })) },
          { name: "Task Analytics delivery (30 days)", run: async () => tasks.loadDelivery(await taskContext({ tab: "delivery" })) },
        ],
      },
      {
        name: "idx_tickets_submitted (submitted_at)",
        key: "idx_tickets_submitted",
        table: "tickets",
        create: "CREATE INDEX idx_tickets_submitted ON tickets (submitted_at)",
        drop: "DROP INDEX idx_tickets_submitted ON tickets",
        loaders: [
          { name: "Ticket Analytics overview (this month)", run: async () => tickets.loadOverview(await ticketContext({})) },
          { name: "Ticket Register (this month)", run: async () => tickets.loadRegister(await ticketContext({ tab: "register" })) },
          { name: "Executive overview (30 days)", run: async () => executive.loadExecutiveOverview(await executive.executiveContext(viewer(), { scope: "ORGANISATION", period: "30d" })) },
        ],
      },
    );
  }, 600_000);

  it("measures every candidate before and after, from the loaders' own SQL", async () => {
    for (const candidate of candidates) {
      // The migration (M3) has already made the index in this database: measure without it first.
      const [[present]] = await getDbPool().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?", [candidate.table, candidate.key]);
      if (Number(present!.n)) await getDbPool().query(candidate.drop);
      await getDbPool().query(`ANALYZE TABLE ${candidate.table}`);
      const before: Map<string, { timing: Timing; plans: { sql: string; key: string | null; rows: number }[] }> = new Map();
      for (const loader of candidate.loaders) {
        const statements = await capture(loader.run);
        const plans: { sql: string; key: string | null; rows: number }[] = [];
        for (const statement of statements) {
          const plan = await explain(statement, candidate.table);
          if (plan) plans.push({ sql: statement.sql.replace(/\s+/g, " ").slice(0, 160), ...plan });
        }
        before.set(loader.name, { timing: await timing(loader.run), plans });
      }
      await getDbPool().query(candidate.create);
      await getDbPool().query(`ANALYZE TABLE ${candidate.table}`);
      for (const loader of candidate.loaders) {
        const statements = await capture(loader.run);
        const after: { key: string | null; rows: number }[] = [];
        for (const statement of statements) {
          const plan = await explain(statement, candidate.table);
          if (plan) after.push(plan);
        }
        const was = before.get(loader.name)!;
        results.push({
          index: candidate.name,
          loader: loader.name,
          before: was.timing,
          after: await timing(loader.run),
          statements: was.plans.map((plan, index) => ({ sql: plan.sql, keyBefore: plan.key, keyAfter: after[index]?.key ?? null, rowsBefore: plan.rows, rowsAfter: after[index]?.rows ?? 0 })),
          used: after.some((plan) => plan.key === candidate.key),
        });
      }
      // Left in place, as the migration has it.
    }
    expect(results.length).toBeGreaterThan(0);
  }, 1_800_000);
});

afterAll(() => {
  const dir = path.resolve(__dirname, "../../test-results/perf");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "v1109-indexes.json"), JSON.stringify({ when: new Date().toISOString(), volume: { tasks: TASKS, taskEvents: TASKS * EVENTS_PER_TASK, tickets: TICKETS }, runs: RUNS, results }, null, 2));
});
