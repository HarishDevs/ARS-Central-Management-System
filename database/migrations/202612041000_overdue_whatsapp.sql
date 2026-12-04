-- v1.110.0 (D-640..D-645, owner-approved design 4 Dec 2026): the daily overdue
-- report on WhatsApp. Two templates (approved in CEOITBox): a person's own
-- overdue PDF, and a manager's team PDF (everyone below them in the reporting
-- line, all levels, D-538, who has something overdue). Both carry the PDF as
-- a DOCUMENT header, fetched by CEOITBox / Meta from a short-lived link.
--
-- overdue_whatsapp_runs: one row per India day, person and kind, claimed
-- (INSERT IGNORE on the primary key) before the WhatsApp message, so nobody
-- gets the same WhatsApp twice on one day. The send itself is a normal
-- notification delivery (notification_deliveries: retries, receipts, the
-- delivery log); the row keeps the counts and the snapshot hash.
--
-- overdue_report_links: the PDF behind a WhatsApp message, at an unguessable
-- address (/api/overdue-file/<token>; 256 random bits, only the SHA-256 hash
-- is stored), for one recipient and one day, read without signing in until
-- it expires (48 hours). The PDF bytes are kept with it, so the link serves
-- exactly what the message said; expired rows are deleted by the daily job.
--
-- Additive and backward compatible: two new tables; nothing existing changes;
-- the v1.109 code never reads them. Settings live in the existing settings
-- table with defaults in code (channel Email), so no rows are inserted. No
-- trigger. Detection: the runner records the file in schema_migrations and
-- never runs it twice.
--
-- Recovery (forward fix preferred). To roll the code back, leave the tables in
-- place (harmless). Only if they must go, after rolling the code back:
--   DROP TABLE overdue_report_links;
--   DROP TABLE overdue_whatsapp_runs;
--   DELETE FROM schema_migrations WHERE filename = '202612041000_overdue_whatsapp.sql';

CREATE TABLE overdue_whatsapp_runs (
  run_day          DATE            NOT NULL COMMENT 'India date of the report',
  user_id          BIGINT UNSIGNED NOT NULL COMMENT 'the person the message goes to',
  kind             ENUM('SELF', 'TEAM') NOT NULL COMMENT 'SELF = their own items; TEAM = everyone below them',
  status           ENUM('SENDING', 'SENT', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'SENDING' COMMENT 'FAILED = the delivery is retried by the outbox when the error allows it',
  people_count     INT UNSIGNED    NOT NULL DEFAULT 1 COMMENT 'people with overdue items in the PDF',
  item_count       INT UNSIGNED    NOT NULL DEFAULT 0,
  snapshot_hash    CHAR(64)        NULL COMMENT 'sha256 of the snapshot the PDF was built from',
  notification_id  BIGINT UNSIGNED NULL COMMENT 'the notification whose WhatsApp delivery carried it',
  note             VARCHAR(500)    NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (run_day, user_id, kind),
  CONSTRAINT fk_overdue_wa_runs_user FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_overdue_wa_runs_status (status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE overdue_report_links (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  token_hash      CHAR(64)        NOT NULL COMMENT 'sha256 of the address secret; the secret itself is never stored',
  user_id         BIGINT UNSIGNED NOT NULL COMMENT 'the recipient',
  kind            ENUM('SELF', 'TEAM') NOT NULL,
  run_day         DATE            NOT NULL,
  file_name       VARCHAR(120)    NOT NULL,
  pdf             MEDIUMBLOB      NOT NULL,
  snapshot_hash   CHAR(64)        NOT NULL,
  expires_at      DATETIME        NOT NULL,
  fetch_count     INT UNSIGNED    NOT NULL DEFAULT 0,
  last_fetched_at DATETIME        NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_overdue_links_token (token_hash),
  CONSTRAINT fk_overdue_links_user FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_overdue_links_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
