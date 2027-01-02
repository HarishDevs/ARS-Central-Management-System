-- v1.132.0 (D-861..D-863, owner 2 Jan 2027): "Approval Resumption Behaviour"
-- per approval type. BEGINNING = "Restart from first approver" (the new
-- default), REQUESTING_STEP = "Resume from requesting approver" (the old
-- default, D-101).
--
-- 1. Every request keeps the behaviour it was submitted with: a new column on
--    approval_requests, captured at submission (approvals.repository.ts
--    insertRequest). Requests raised before this release are set to
--    REQUESTING_STEP, the behaviour they were raised under, so nothing in
--    flight changes. NULL (a row written by the old code during a deploy) is
--    read as REQUESTING_STEP as well.
-- 2. Approval types move to the new default (owner's spec: existing types take
--    the default). There was no screen to choose it before v1.132.0, so every
--    type holds the old column default, not a choice. Admins can switch any
--    type back to "Resume" afterwards; that change is never undone by this
--    file, because the runner records it in schema_migrations and never runs
--    it twice.
--
-- Backward compatible: one new nullable column and a changed column default;
-- no trigger, no row deleted. The v1.131 code never reads the new column and
-- reads the type's value as before (it would resume or restart per type).
-- Detection: schema_migrations (runner); a file that stops halfway resumes at
-- the failed statement (schema_migration_progress).
-- Recovery (forward fix preferred). Only if the schema must go, after rolling
-- the code back:
--   UPDATE workflow_definitions SET resubmit_policy = 'REQUESTING_STEP';
--   ALTER TABLE workflow_definitions MODIFY COLUMN resubmit_policy ENUM('REQUESTING_STEP', 'BEGINNING') NOT NULL DEFAULT 'REQUESTING_STEP' COMMENT 'D-101';
--   ALTER TABLE approval_requests DROP COLUMN resubmit_policy;
--   DELETE FROM schema_migrations WHERE filename = '202701021400_approval_resumption.sql';
ALTER TABLE approval_requests
  ADD COLUMN resubmit_policy ENUM('REQUESTING_STEP', 'BEGINNING') NULL COMMENT 'D-862: Approval resumption behaviour captured at submission; NULL = before v1.132.0 (REQUESTING_STEP)' AFTER round;

UPDATE approval_requests SET resubmit_policy = 'REQUESTING_STEP' WHERE resubmit_policy IS NULL;

ALTER TABLE workflow_definitions
  MODIFY COLUMN resubmit_policy ENUM('REQUESTING_STEP', 'BEGINNING') NOT NULL DEFAULT 'BEGINNING' COMMENT 'D-101, D-862: Approval resumption behaviour (BEGINNING = restart from first approver)';

UPDATE workflow_definitions SET resubmit_policy = 'BEGINNING' WHERE resubmit_policy = 'REQUESTING_STEP';
