-- v1.131.0 (owner's spec, 2 Jan 2027; docs/specs/template-hub-v1131.md;
-- D-840..): Template Hub, department-wise Word / PDF templates that people
-- preview and download. An independent module: its own four tables; it
-- reuses users (employee master) and departments by id only.
--
-- 1. department_template_permissions: the Department PCs (persons in
--    charge): one row per department and person with the four permissions.
--    A person may be PC of several departments; a department has several PCs.
-- 2. department_templates: the templates. Soft delete (deleted_at /
--    deleted_by): a deleted template is in the Recycle Bin until it is
--    restored or removed for good (the job runner after the retention days, or
--    the Super Admin). `active_name` (generated) makes a template's name unique
--    among the ACTIVE templates of its department (D-846); a deleted one does
--    not block the name. The file lives under UPLOAD_DIR
--    (template-hub/<department>/<generated name>); storage_key is never shown.
-- 3. department_template_archive: the file a Replace took out of use (D-847).
--    Nothing serves these files; they are removed with the template's
--    permanent deletion or after the archive retention (setting).
-- 4. department_template_activity: upload, replace, delete, restore,
--    permanent delete, download and details edits. No foreign key to the
--    template, so the history outlives a permanent deletion (name kept).
--
-- Additive and backward compatible: four new tables, no trigger, nothing
-- existing changes. Detection: the runner records the file in
-- schema_migrations and never runs it twice. Run order: after
-- 202612281200_salesforce_rules.sql.
-- Recovery (forward fix preferred). Only if the schema must go, after rolling
-- the code back to v1.130.x (the template files under UPLOAD_DIR/template-hub
-- can then be deleted too):
--   DROP TABLE department_template_activity;
--   DROP TABLE department_template_archive;
--   DROP TABLE department_templates;
--   DROP TABLE department_template_permissions;
--   DELETE FROM schema_migrations WHERE filename = '202701021000_template_hub.sql';

CREATE TABLE department_template_permissions (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  department_id  BIGINT UNSIGNED NOT NULL,
  user_id        BIGINT UNSIGNED NOT NULL,
  can_upload     BOOLEAN         NOT NULL DEFAULT TRUE,
  can_replace    BOOLEAN         NOT NULL DEFAULT TRUE,
  can_delete     BOOLEAN         NOT NULL DEFAULT TRUE,
  can_restore    BOOLEAN         NOT NULL DEFAULT TRUE,
  is_active      BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by     BIGINT UNSIGNED NULL,
  updated_by     BIGINT UNSIGNED NULL,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_dtp_department_user UNIQUE (department_id, user_id),
  CONSTRAINT fk_dtp_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_dtp_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_dtp_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_dtp_updated_by FOREIGN KEY (updated_by) REFERENCES users(id),
  INDEX idx_dtp_user_active (user_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE department_templates (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  department_id     BIGINT UNSIGNED NOT NULL,
  name              VARCHAR(150)    NOT NULL,
  description       VARCHAR(1000)   NULL,
  category          VARCHAR(80)     NULL,
  file_name         VARCHAR(200)    NOT NULL COMMENT 'the uploaded file''s own name (shown, searched)',
  file_ext          ENUM('pdf', 'docx', 'doc') NOT NULL,
  content_type      VARCHAR(120)    NOT NULL COMMENT 'set by the server from the checked type',
  size_bytes        BIGINT UNSIGNED NOT NULL,
  sha256            CHAR(64)        NOT NULL,
  storage_key       VARCHAR(120)    NOT NULL COMMENT 'relative to UPLOAD_DIR; never shown',
  uploaded_by       BIGINT UNSIGNED NOT NULL,
  uploaded_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_updated_by   BIGINT UNSIGNED NOT NULL,
  last_updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'details edited or file replaced (set by the app)',
  file_replaced_at  DATETIME        NULL,
  deleted_by        BIGINT UNSIGNED NULL,
  deleted_at        DATETIME        NULL,
  active_name       VARCHAR(150)    GENERATED ALWAYS AS (IF(deleted_at IS NULL, name, NULL)) STORED,
  CONSTRAINT uq_department_templates_active_name UNIQUE (department_id, active_name),
  CONSTRAINT uq_department_templates_storage UNIQUE (storage_key),
  CONSTRAINT fk_dt_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_dt_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users(id),
  CONSTRAINT fk_dt_updated_by FOREIGN KEY (last_updated_by) REFERENCES users(id),
  CONSTRAINT fk_dt_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id),
  INDEX idx_dt_department_list (department_id, deleted_at, last_updated_at),
  INDEX idx_dt_list (deleted_at, last_updated_at),
  INDEX idx_dt_department_uploaded (department_id, deleted_at, uploaded_at),
  INDEX idx_dt_category (department_id, category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE department_template_archive (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  template_id    BIGINT UNSIGNED NOT NULL COMMENT 'department_templates.id (no foreign key: removed together)',
  department_id  BIGINT UNSIGNED NOT NULL,
  file_name      VARCHAR(200)    NOT NULL,
  file_ext       ENUM('pdf', 'docx', 'doc') NOT NULL,
  size_bytes     BIGINT UNSIGNED NOT NULL,
  sha256         CHAR(64)        NOT NULL,
  storage_key    VARCHAR(120)    NOT NULL,
  archived_by    BIGINT UNSIGNED NOT NULL,
  archived_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_department_template_archive_storage UNIQUE (storage_key),
  INDEX idx_dta_template (template_id),
  INDEX idx_dta_archived (archived_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE department_template_activity (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  template_id    BIGINT UNSIGNED NULL COMMENT 'department_templates.id (no foreign key: kept after a permanent deletion)',
  department_id  BIGINT UNSIGNED NOT NULL,
  template_name  VARCHAR(150)    NOT NULL COMMENT 'the name at the time',
  action         ENUM('UPLOAD', 'REPLACE', 'DELETE', 'RESTORE', 'PERMANENT_DELETE', 'DOWNLOAD', 'UPDATE_DETAILS') NOT NULL,
  actor_id       BIGINT UNSIGNED NULL COMMENT 'NULL = the job runner (retention clean-up)',
  details        VARCHAR(500)    NULL,
  created_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_dtact_actor FOREIGN KEY (actor_id) REFERENCES users(id),
  INDEX idx_dtact_department (department_id, created_at),
  INDEX idx_dtact_template (template_id, created_at),
  INDEX idx_dtact_created (created_at),
  INDEX idx_dtact_action (action, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
