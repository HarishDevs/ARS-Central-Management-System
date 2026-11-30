-- v1.97.0 (D-491..D-500, owner 30 Nov 2026: "if a task is assigned to a
-- person that assignee should be able to create subtask against that task and
-- assign to others and the assignee can delegate the task to single or
-- multiple people"). Delegating a task.
--
-- tasks.delegated_by / delegation_kind / delegated_at say that a task came
-- from a delegation and who delegated it ("Delegated by X"):
--   SUBTASK  = one of the subtasks made by "one subtask each" (D-492); the
--              delegator stays the assignee of the parent task.
--   HANDOVER = the assignee handed the whole task over (D-493); delegated_by
--              is the previous assignee, who stays as a collaborator. A
--              repeating task's next occurrence goes back to them (D-497).
-- The history of every delegation is in task_events (DELEGATED on the parent;
-- REASSIGN with payload.delegated for a hand-over) and audit_logs.
--
-- Additive and backward compatible: three nullable columns; existing rows
-- stay NULL (not delegated); the v1.96 code never reads them. No trigger.
-- Detection: the runner records the file in schema_migrations and never runs
-- it twice (and resumes per statement after a failure).
--
-- Recovery (forward fix preferred). To roll the code back, leave the columns
-- in place (harmless). Only if they must go, after rolling the code back:
--   ALTER TABLE tasks DROP FOREIGN KEY fk_tasks_delegated_by, DROP COLUMN delegated_by, DROP COLUMN delegation_kind, DROP COLUMN delegated_at;
--   DELETE FROM schema_migrations WHERE filename = '202611301000_task_delegation.sql';

ALTER TABLE tasks
  ADD COLUMN delegated_by    BIGINT UNSIGNED NULL COMMENT 'D-491: who delegated this task (Delegated by X)',
  ADD COLUMN delegation_kind ENUM('SUBTASK', 'HANDOVER') NULL COMMENT 'D-492 / D-493: one subtask each, or a full hand-over',
  ADD COLUMN delegated_at    DATETIME NULL COMMENT 'UTC',
  ADD CONSTRAINT fk_tasks_delegated_by FOREIGN KEY (delegated_by) REFERENCES users(id);
