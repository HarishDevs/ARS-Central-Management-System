-- v1.114.0 (owner, 7 Dec 2026: "in description, comments and wherever long
-- text is used it should show all the formatting options while editing, and
-- while viewing it should show like that too").
--
-- 1. Long-text columns that were VARCHAR(1000 / 2000) become TEXT. A
--    formatted value is stored as sanitised HTML (lib/richtext), whose markup
--    makes it longer than the words a person typed; the limits on the words
--    stay as they were (checked by the app, lib/richtext/field.ts). TEXT holds
--    65,535 bytes; the app keeps the HTML under 60,000 bytes.
-- 2. rich_images: pictures put into a long text with the editor. Each is
--    stored like every other upload (UPLOAD_DIR, checked type and bytes) and
--    served at /api/rich-images/<token> to signed-in people only. The token
--    is 32 random bytes (base64url, 43 characters).
--
-- Backward compatible: widening VARCHAR to TEXT keeps every value; the v1.113
-- code reads and writes TEXT the same way. The new table is only used by the
-- new code. No trigger is created or changed (request_comments keeps its
-- optional append-only triggers; MODIFY COLUMN does not touch them). No data
-- changes.
-- Detection: the runner records the file in schema_migrations and never runs
-- it twice; re-running the ALTERs is harmless (same definition), CREATE TABLE
-- uses IF NOT EXISTS.
--
-- Recovery (forward fix preferred). Only if the old sizes must come back,
-- after rolling the code back, and only once no value is longer than the old
-- size (check with SELECT MAX(CHAR_LENGTH(col)) ... first; a longer value
-- would be cut or refused):
--   ALTER TABLE request_comments MODIFY COLUMN body VARCHAR(2000) NOT NULL;
--   ALTER TABLE approval_tasks MODIFY COLUMN comment VARCHAR(2000) NULL;
--   ALTER TABLE consultations MODIFY COLUMN question VARCHAR(2000) NOT NULL, MODIFY COLUMN answer VARCHAR(2000) NULL;
--   ALTER TABLE task_events MODIFY COLUMN body VARCHAR(2000) NULL;
--   ALTER TABLE tasks MODIFY COLUMN completion_note VARCHAR(2000) NULL;
--   ALTER TABLE meeting_actions MODIFY COLUMN description VARCHAR(2000) NULL;
--   ALTER TABLE users MODIFY COLUMN about_me VARCHAR(1000) NULL;
--   DROP TABLE rich_images;   -- pictures already in texts then show as missing
--   DELETE FROM schema_migrations WHERE filename = '202612071400_rich_text.sql';

ALTER TABLE request_comments MODIFY COLUMN body TEXT NOT NULL;
ALTER TABLE approval_tasks MODIFY COLUMN comment TEXT NULL;
ALTER TABLE consultations MODIFY COLUMN question TEXT NOT NULL, MODIFY COLUMN answer TEXT NULL;
ALTER TABLE task_events MODIFY COLUMN body TEXT NULL;
ALTER TABLE tasks MODIFY COLUMN completion_note TEXT NULL;
ALTER TABLE meeting_actions MODIFY COLUMN description TEXT NULL;
ALTER TABLE users MODIFY COLUMN about_me TEXT NULL;

CREATE TABLE IF NOT EXISTS rich_images (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  token         CHAR(43)        NOT NULL COMMENT 'random, base64url: the picture''s address',
  uploaded_by   BIGINT UNSIGNED NOT NULL,
  stored_path   VARCHAR(255)    NOT NULL,
  content_type  VARCHAR(50)     NOT NULL COMMENT 'image/png, image/jpeg or image/webp',
  size_bytes    INT UNSIGNED    NOT NULL,
  sha256        CHAR(64)        NOT NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT uq_rich_images_token UNIQUE (token),
  CONSTRAINT uq_rich_images_path UNIQUE (stored_path),
  CONSTRAINT fk_rich_images_user FOREIGN KEY (uploaded_by) REFERENCES users(id),
  INDEX idx_rich_images_user (uploaded_by, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
