-- v1.106.0 (D-604..D-609; owner's Analytics brief §7 "10 Data Quality
-- Management", Stage 1 audit §7 migration M1): the 14 existing data-quality
-- checks become an actionable issue register. The checks themselves are NOT
-- changed (same SQL, same definitions); a daily detection run (the job runner's
-- "dataQuality" step, or "Run checks now" on the page) records each record a
-- check finds as one issue, and people with the Data Quality board (the IT team:
-- Whole organisation scope) assign, comment, mark fixed, verify and reopen.
--
-- dq_issues: one row per check and record (UNIQUE check_key + entity_key), so
--   re-running the checks never duplicates an issue: a record still found keeps
--   its issue (last_seen_at moves on); a record no longer found while the issue
--   is Open / Reopened is set Fixed by the detection run (fixed_by NULL); a Fixed
--   or Verified issue whose record is found again is REOPENED (the same issue,
--   reopen_count + 1), so recurring problems are counted on one row (D-606).
--   row_version guards every change (optimistic concurrency).
-- dq_issue_events: the append-only history (detected, assigned, commented,
--   fixed, auto-fixed, verified, reopened). actor_id NULL = the detection run.
-- dq_detection_runs: one row per detection run (cron or manual), with counts;
--   the cron step runs once per India day.
--
-- Additive and backward compatible: three new tables; nothing existing
-- changes; the v1.105 code never reads them. Each trigger block is marked
-- "-- @optional" (GoDaddy may not allow triggers; the app never updates or
-- deletes events anyway). No data is inserted: the first detection run fills
-- the register.
-- Detection: the runner records the file in schema_migrations and never runs
-- it twice.
--
-- Recovery (forward fix preferred). To roll the code back, leave the tables in
-- place (harmless; the old Data quality board reads only the live counts).
-- Only if they must go, after rolling the code back:
--   DROP TRIGGER IF EXISTS trg_dq_issue_events_no_update;
--   DROP TRIGGER IF EXISTS trg_dq_issue_events_no_delete;
--   DROP TABLE dq_issue_events;
--   DROP TABLE dq_detection_runs;
--   DROP TABLE dq_issues;
--   DELETE FROM schema_migrations WHERE filename = '202612021000_data_quality_issues.sql';
-- (Run these in phpMyAdmin's SQL tab one at a time; never through Database
-- Manager → Import.)

CREATE TABLE dq_issues (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  check_key      VARCHAR(40)     NOT NULL COMMENT 'one of the 14 checks (server/analytics/modules/quality/checks.ts)',
  module         VARCHAR(20)     NOT NULL COMMENT 'Approvals / Tasks / Information / People',
  entity_type    VARCHAR(20)     NOT NULL COMMENT 'request / approval_task / task / info / info_recipient / user',
  entity_id      BIGINT UNSIGNED NOT NULL COMMENT 'the record the link opens (request, task, information item or user)',
  entity_key     VARCHAR(64)     NOT NULL COMMENT 'what the check counts: the row id, or info_id:user_id for a recipient',
  entity_ref     VARCHAR(80)     NOT NULL COMMENT 'request / task / information number, or User ID',
  entity_title   VARCHAR(300)    NULL,
  department_id  BIGINT UNSIGNED NULL COMMENT 'the department the record counts under (as analytics), at the last detection',
  severity       ENUM('CRITICAL', 'HIGH', 'MEDIUM', 'LOW') NOT NULL,
  status         ENUM('OPEN', 'FIXED', 'VERIFIED', 'REOPENED') NOT NULL DEFAULT 'OPEN',
  assigned_to    BIGINT UNSIGNED NULL,
  detected_at    DATETIME        NOT NULL COMMENT 'first found',
  last_seen_at   DATETIME        NOT NULL COMMENT 'last found by a detection run',
  fixed_at       DATETIME        NULL COMMENT 'resolution date: marked fixed, or no longer found',
  fixed_by       BIGINT UNSIGNED NULL COMMENT 'NULL with fixed_at = the detection run found it gone',
  verified_at    DATETIME        NULL,
  verified_by    BIGINT UNSIGNED NULL,
  reopen_count   INT UNSIGNED    NOT NULL DEFAULT 0,
  row_version    INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_dq_issues_record UNIQUE (check_key, entity_key),
  CONSTRAINT fk_dq_issues_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_dq_issues_assignee FOREIGN KEY (assigned_to) REFERENCES users(id),
  CONSTRAINT fk_dq_issues_fixed_by FOREIGN KEY (fixed_by) REFERENCES users(id),
  CONSTRAINT fk_dq_issues_verified_by FOREIGN KEY (verified_by) REFERENCES users(id),
  INDEX idx_dq_issues_status (status, severity),
  INDEX idx_dq_issues_assignee (assigned_to, status),
  INDEX idx_dq_issues_detected (detected_at),
  INDEX idx_dq_issues_fixed (fixed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dq_issue_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  issue_id     BIGINT UNSIGNED NOT NULL,
  actor_id     BIGINT UNSIGNED NULL COMMENT 'NULL = the detection run',
  event_type   VARCHAR(20)     NOT NULL COMMENT 'DETECTED / ASSIGNED / COMMENTED / FIXED / AUTO_FIXED / VERIFIED / REOPENED',
  from_status  VARCHAR(10)     NULL,
  to_status    VARCHAR(10)     NULL,
  assigned_to  BIGINT UNSIGNED NULL COMMENT 'ASSIGNED: the new assignee (NULL = unassigned)',
  note         VARCHAR(1000)   NULL,
  created_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_dq_events_issue FOREIGN KEY (issue_id) REFERENCES dq_issues(id),
  CONSTRAINT fk_dq_events_actor FOREIGN KEY (actor_id) REFERENCES users(id),
  INDEX idx_dq_events_issue (issue_id, id),
  INDEX idx_dq_events_created (created_at),
  INDEX idx_dq_events_actor (actor_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE dq_detection_runs (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  run_day        DATE            NOT NULL COMMENT 'India date',
  trigger_kind   ENUM('CRON', 'MANUAL') NOT NULL,
  actor_id       BIGINT UNSIGNED NULL COMMENT 'MANUAL: who ran it',
  started_at     DATETIME        NOT NULL,
  finished_at    DATETIME        NULL,
  found          INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT 'records found by the 14 checks',
  created_issues INT UNSIGNED    NOT NULL DEFAULT 0,
  reopened       INT UNSIGNED    NOT NULL DEFAULT 0,
  auto_fixed     INT UNSIGNED    NOT NULL DEFAULT 0,
  counts_json    JSON            NULL COMMENT 'records found per check',
  CONSTRAINT fk_dq_runs_actor FOREIGN KEY (actor_id) REFERENCES users(id),
  INDEX idx_dq_runs_day (run_day, trigger_kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- @optional
-- @begin
CREATE TRIGGER trg_dq_issue_events_no_update BEFORE UPDATE ON dq_issue_events
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'dq_issue_events is append-only';
END;
-- @end

-- @optional
-- @begin
CREATE TRIGGER trg_dq_issue_events_no_delete BEFORE DELETE ON dq_issue_events
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'dq_issue_events is append-only';
END;
-- @end
