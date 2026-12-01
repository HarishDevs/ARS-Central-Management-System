-- v1.100.0 (D-519..D-529, owner's brief "Personalised Consolidated Overdue
-- Escalation Report", 1 Dec 2026, and the owner's change the same day: "Only
-- one level of escalation it should be sent to the user and user's the
-- manager"). The daily overdue report: one email per person per India working
-- day, with the person's own overdue items (approvals, tasks, project tasks,
-- tickets, meeting actions / schedules / follow-ups) and the PDF, the
-- reporting manager (else the department HOD) in CC.
--
-- overdue_report_runs: one row per India day and person, claimed (INSERT
-- IGNORE on the primary key) before the email, so nobody gets the report twice
-- on one day. Only people with something overdue get a row (nothing to report
-- = no email, no row). The row keeps the counts, the record keys and the hash
-- of the snapshot the email and the PDF were both built from (D-523).
--
-- Additive and backward compatible: one new table; nothing existing changes;
-- the v1.99 code never reads it. The settings (Super Admin → Security →
-- General) live in the existing settings table with defaults in code (Off),
-- so no settings rows are inserted. No trigger.
-- Detection: the runner records the file in schema_migrations and never runs
-- it twice.
--
-- Recovery (forward fix preferred). To roll the code back, leave the table in
-- place (harmless). Only if it must go, after rolling the code back:
--   DROP TABLE overdue_report_runs;
--   DELETE FROM schema_migrations WHERE filename = '202612011000_overdue_report.sql';

CREATE TABLE overdue_report_runs (
  run_day        DATE            NOT NULL COMMENT 'India date of the report',
  user_id        BIGINT UNSIGNED NOT NULL COMMENT 'the person the report is about and sent to',
  cc_user_id     BIGINT UNSIGNED NULL COMMENT 'reporting manager (else HOD) copied; NULL = nobody',
  cc_kind        ENUM('MANAGER', 'HOD') NULL,
  status         ENUM('SENDING', 'SENT', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'SENDING' COMMENT 'SKIPPED = Do not disturb or no email address',
  item_count     INT UNSIGNED    NOT NULL DEFAULT 0,
  counts_json    JSON            NULL COMMENT 'items per module, as in the email',
  keys_json      JSON            NULL COMMENT 'the record keys in the report (e.g. TASK:12), in order',
  snapshot_hash  CHAR(64)        NULL COMMENT 'sha256 of the snapshot the email and the PDF were built from',
  pdf_attached   BOOLEAN         NOT NULL DEFAULT FALSE,
  attempts       TINYINT UNSIGNED NOT NULL DEFAULT 1,
  note           VARCHAR(500)    NULL,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (run_day, user_id),
  CONSTRAINT fk_overdue_runs_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_overdue_runs_cc FOREIGN KEY (cc_user_id) REFERENCES users(id),
  INDEX idx_overdue_runs_status (status, updated_at),
  INDEX idx_overdue_runs_user (user_id, run_day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
