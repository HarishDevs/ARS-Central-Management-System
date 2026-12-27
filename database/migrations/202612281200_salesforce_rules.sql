-- v1.130.0 (D-822..D-828; owner 27 Dec 2026: "Remove Dealer 360 part
-- completely. Instead in Projects use Salesforce Connectors to read … and
-- create tasks in the projects based on the Conditions"). A project rule can
-- now start with "A Salesforce record matches conditions": the job runner
-- reads the matching records (read-only, as the Salesforce integration user)
-- and makes exactly one task per record per rule.
--
-- 1. salesforce_rule_links: which task a rule made for which Salesforce record.
--    UNIQUE (automation_id, record_id) is the "exactly one task per record per
--    rule" guarantee: a run first claims the record by inserting the row
--    (task_id NULL), only the run whose insert succeeded makes the task, then
--    sets task_id. A claim whose task was never made (the process died) is
--    taken again after 10 minutes. No foreign keys: a deleted rule or a purged
--    task never waits on this table, and a task keeps its Salesforce panel
--    after its rule is deleted. Only the record's Id, object name and last
--    change time are stored here, never its field values.
-- 2. salesforce_rule_state: one row per published Salesforce rule: the
--    keyset cursor (last SystemModstamp + Id handled), when it was checked and
--    is next due, a lease so two job runners never check the same rule at
--    once, and the back-off after Salesforce errors (shown in the builder).
--    definition_hash: object + conditions; a publish that changes them starts
--    the cursor again (the link table still prevents a second task).
--
-- Additive and backward compatible: two new tables, no trigger, nothing
-- existing is changed. Dealer 360 (retired in this release, D-820) had no
-- tables or columns of its own; its audit rows (DEALER360_ACCOUNT_VIEWED) and
-- rate-limit buckets (dealer360:<user>) are left in place (TD-180).
-- Detection: the runner records the file in schema_migrations and never runs it twice.
-- Run order: after 202612271000_changes_respond_by.sql.
-- Recovery (forward fix preferred). Only if the schema must go, after rolling
-- the code back to v1.127.x (the tasks the rules made stay):
--   DROP TABLE salesforce_rule_state;
--   DROP TABLE salesforce_rule_links;
--   DELETE FROM schema_migrations WHERE filename = '202612281200_salesforce_rules.sql';

CREATE TABLE salesforce_rule_links (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  automation_id    BIGINT UNSIGNED NOT NULL COMMENT 'project_automations.id (no foreign key)',
  sf_object        VARCHAR(80)     NOT NULL COMMENT 'Salesforce object API name',
  record_id        CHAR(18)        NOT NULL COMMENT 'Salesforce record Id (18 characters)',
  task_id          BIGINT UNSIGNED NULL COMMENT 'NULL while the task is being made (claimed)',
  claimed_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  record_stamp     VARCHAR(30)     NULL COMMENT 'the record''s last change time (ISO UTC) when last seen',
  assignee_matched BOOLEAN         NOT NULL DEFAULT TRUE COMMENT 'FALSE: assigned to the fallback person',
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_salesforce_rule_links_record UNIQUE (automation_id, record_id),
  INDEX idx_salesforce_rule_links_task (task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE salesforce_rule_state (
  automation_id   BIGINT UNSIGNED NOT NULL PRIMARY KEY COMMENT 'project_automations.id (no foreign key)',
  sf_object       VARCHAR(80)     NULL,
  definition_hash CHAR(64)        NULL COMMENT 'object + conditions of the published version',
  since_at        VARCHAR(30)     NULL COMMENT 'only-new: records changed after this moment (ISO UTC)',
  cursor_stamp    VARCHAR(30)     NULL COMMENT 'keyset cursor: last change time handled (ISO UTC)',
  cursor_id       CHAR(18)        NULL COMMENT 'keyset cursor: last record Id handled',
  checked_at      DATETIME(3)     NULL,
  next_at         DATETIME(3)     NULL COMMENT 'next check due (every 5–60 minutes)',
  lease_until     DATETIME(3)     NULL COMMENT 'a check is running until then',
  failures        INT UNSIGNED    NOT NULL DEFAULT 0,
  backoff_until   DATETIME(3)     NULL,
  last_error      VARCHAR(500)    NULL,
  last_ok_at      DATETIME(3)     NULL,
  last_found      INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT 'records read in the last check',
  last_created    INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT 'tasks made in the last check',
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_salesforce_rule_state_next (next_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
