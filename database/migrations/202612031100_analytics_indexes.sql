-- v1.109.0 (D-634; owner's Analytics brief §17 "indexes where justified", Stage 1
-- audit §7 migration M3): three indexes for the heavy Analytics reads, each one
-- chosen by EXPLAIN on the module loaders' OWN SQL on a large seeded database
-- (60,000 tasks, 180,000 task events, 30,000 tickets;
-- tests/perf/v1109-indexes.perf.test.ts; results in docs/PERFORMANCE_ANALYTICS.md):
--   task_events (event_type, created_at): reopens, due-date changes and blocked
--     spells in a period (two runs: Task Analytics overview p50 2.0 s / 0.89 s
--     → 0.76 s / 0.73 s; the Register's Reopened view 481 / 400 ms → 24 / 19 ms;
--     rows examined 59,600 → 1,500);
--   tasks (completed_at): tasks completed in a period (the Register's Completed
--     view 41 / 40 ms → 19 / 18 ms; rows examined 29,800 → 2,500);
--   tickets (submitted_at): tickets raised in a period (Ticket Register
--     87 / 103 ms → 20 / 14 ms; rows examined 14,900 → 234).
-- Candidates NOT added, with the reason: approval_events (event_type,
-- created_at) and notification_deliveries (created_at): those queries wrap the
-- column in an India-date function (TD-012), so MySQL can't use an index on it;
-- tasks (deleted_at): almost every row is NULL, so it would not narrow anything.
--
-- Additive and backward compatible: only new secondary indexes (InnoDB builds
-- them in place without blocking reads or writes); no column, data or trigger
-- change, so the v1.108 code runs unchanged with them in place.
-- Detection: the runner records the file in schema_migrations (and each
-- statement's progress) and never runs it twice.
--
-- Recovery: rolling the code back needs nothing (the indexes are only used by
-- the optimizer). Only if an index must go, run in phpMyAdmin's SQL tab, one at
-- a time (never Database Manager → Import):
--   DROP INDEX idx_task_events_type_created ON task_events;
--   DROP INDEX idx_tasks_completed ON tasks;
--   DROP INDEX idx_tickets_submitted ON tickets;
--   DELETE FROM schema_migrations WHERE filename = '202612031100_analytics_indexes.sql';

CREATE INDEX idx_task_events_type_created ON task_events (event_type, created_at);
CREATE INDEX idx_tasks_completed ON tasks (completed_at);
CREATE INDEX idx_tickets_submitted ON tickets (submitted_at);
