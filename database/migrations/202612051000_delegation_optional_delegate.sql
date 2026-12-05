-- v1.111.0 (D-648, owner 5 Dec 2026: "if I am not an approver I don't need
-- this delegatee field at all"). An out-of-office for someone who is not an
-- approver (server/approvals/needs-cover.ts) is saved with no delegate:
-- delegations.delegate_id becomes nullable. NULL = nobody covers; the dates,
-- the Work-task move and the away-day warning still apply. Every reader
-- ignores a NULL delegate (approval routing, Waiting for me, SLA reminders,
-- the overdue report, notification rules; list joins are LEFT JOINs).
--
-- Backward compatible: rows already saved keep their delegate; the foreign
-- key fk_delegations_delegate and the index idx_delegations_delegate stay
-- (both allow NULL). The v1.110 code joins users on delegate_id with an inner
-- join, so after a code rollback a no-delegate row would simply not be listed
-- (harmless; its away days still count). No data changes. No trigger.
-- Detection: the runner records the file in schema_migrations and never runs
-- it twice; re-running the statement is also harmless (same definition).
--
-- Recovery (forward fix preferred). Only if NOT NULL must come back, after
-- rolling the code back, first close the no-delegate rows (they can't be
-- given a delegate retroactively):
--   UPDATE delegations SET ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP) WHERE delegate_id IS NULL;
--   -- then either keep them (leave the column nullable) or, if they must go:
--   -- DELETE FROM delegations WHERE delegate_id IS NULL;
--   ALTER TABLE delegations MODIFY COLUMN delegate_id BIGINT UNSIGNED NOT NULL;
--   DELETE FROM schema_migrations WHERE filename = '202612051000_delegation_optional_delegate.sql';

ALTER TABLE delegations
  MODIFY COLUMN delegate_id BIGINT UNSIGNED NULL COMMENT 'NULL = no delegate: the person is not an approver (D-648)';
