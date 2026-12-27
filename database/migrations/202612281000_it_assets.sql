-- v1.128.0 (owner, 27 Dec 2026): the IT Assets module (D-772..). Spec:
-- docs/specs/it-assets-v1128.md; design: docs/specs/it-assets-v1128-design.md.
-- Additive only: new asset_* tables, the seven asset roles (seed 004), two
-- ENUMs widened (record_files.entity_type + 'ASSET', notifications.category +
-- 'ASSET'). No trigger, no change to existing rows. Money is DECIMAL(15,2),
-- rates DECIMAL(9,4); every timestamp is UTC.
--
-- Rollback (after rolling the code back; the asset tables hold only asset data):
--   DROP TABLE asset_alert_sends, asset_scan_log, asset_audit_items, asset_audit_auditors, asset_audits,
--     asset_dep_entries, asset_dep_periods, asset_approval_links, asset_disposals, asset_retirements,
--     asset_license_assignments, asset_licenses, asset_contract_items, asset_contracts, asset_maintenance,
--     asset_exit_clearances, asset_returns, asset_transfers, asset_allocations, asset_handovers,
--     asset_events, assets, asset_import_batches, asset_sequences, asset_models, asset_brands,
--     asset_categories, asset_vendors, asset_locations, asset_settings;
--   DELETE FROM record_files WHERE entity_type = 'ASSET';  (and their stored files)
--   ALTER TABLE record_files MODIFY entity_type ENUM('TASK', 'INFO', 'TICKET', 'PROJECT_MESSAGE') NOT NULL;
--   UPDATE notifications SET category = 'SYSTEM' WHERE category = 'ASSET';
--   ALTER TABLE notifications MODIFY category ENUM('APPROVAL', 'TASK', 'INFORMATION', 'SYSTEM', 'MEETING', 'TICKET') NULL;
--   DELETE ur FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code LIKE 'ASSET\_%';
--   DELETE FROM roles WHERE code LIKE 'ASSET\_%';

ALTER TABLE record_files
  MODIFY entity_type ENUM('TASK', 'INFO', 'TICKET', 'PROJECT_MESSAGE', 'ASSET') NOT NULL;

ALTER TABLE notifications
  MODIFY category ENUM('APPROVAL', 'TASK', 'INFORMATION', 'SYSTEM', 'MEETING', 'TICKET', 'ASSET') NULL;

-- Module settings edited by the IT Assets admins (system_settings stay Super Admin only, D-016).
CREATE TABLE asset_settings (
  setting_key  VARCHAR(80)     NOT NULL PRIMARY KEY,
  value        VARCHAR(500)    NOT NULL,
  updated_by   BIGINT UNSIGNED NULL,
  updated_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_asset_settings_by FOREIGN KEY (updated_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Plant / building / floor / room. No location master existed (D-773).
CREATE TABLE asset_locations (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(40)     NOT NULL,
  name        VARCHAR(150)    NOT NULL,
  kind        ENUM('PLANT', 'OFFICE', 'WAREHOUSE', 'BUILDING', 'FLOOR', 'ROOM', 'OTHER') NOT NULL DEFAULT 'OFFICE',
  parent_id   BIGINT UNSIGNED NULL,
  address     VARCHAR(300)    NULL,
  active      BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by  BIGINT UNSIGNED NULL,
  updated_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_locations_code UNIQUE (code),
  CONSTRAINT fk_asset_locations_parent FOREIGN KEY (parent_id) REFERENCES asset_locations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_vendors (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(40)     NOT NULL,
  name          VARCHAR(200)    NOT NULL,
  services      SET('SUPPLY', 'REPAIR', 'AMC', 'SOFTWARE', 'DISPOSAL') NOT NULL DEFAULT 'SUPPLY',
  contact_name  VARCHAR(150)    NULL,
  email         VARCHAR(255)    NULL,
  phone         VARCHAR(30)     NULL,
  gstin         VARCHAR(20)     NULL,
  address       VARCHAR(400)    NULL,
  notes         VARCHAR(1000)   NULL,
  active        BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by    BIGINT UNSIGNED NULL,
  updated_by    BIGINT UNSIGNED NULL,
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_vendors_code UNIQUE (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Category: the Asset ID prefix, the specification fields and the book
-- depreciation defaults (rates and lives are configurable, never statutory constants).
CREATE TABLE asset_categories (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code                 VARCHAR(40)     NOT NULL,
  name                 VARCHAR(150)    NOT NULL,
  id_prefix            VARCHAR(8)      NOT NULL COMMENT 'Asset ID prefix, e.g. LAP -> ARS-LAP-00001',
  is_accessory         BOOLEAN         NOT NULL DEFAULT FALSE,
  is_consumable        BOOLEAN         NOT NULL DEFAULT FALSE COMMENT 'stock items counted, not tagged one by one',
  spec_fields_json     JSON            NULL COMMENT '[{key,label,type:TEXT|NUMBER|CHOICE,required,choices?}]',
  dep_method           ENUM('SLM', 'WDV', 'NONE') NOT NULL DEFAULT 'SLM',
  useful_life_months   INT UNSIGNED    NOT NULL DEFAULT 36,
  wdv_rate_percent     DECIMAL(9,4)    NULL COMMENT 'annual WDV rate, e.g. 40.0000',
  residual_percent     DECIMAL(9,4)    NOT NULL DEFAULT 5.0000,
  pro_rata             ENUM('DAY', 'MONTH') NOT NULL DEFAULT 'MONTH',
  capitalise_min       DECIMAL(15,2)   NOT NULL DEFAULT 0.00 COMMENT 'below this cost the asset is expensed (no depreciation)',
  low_stock_level      INT UNSIGNED    NULL,
  active               BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by           BIGINT UNSIGNED NULL,
  updated_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_categories_code UNIQUE (code),
  CONSTRAINT uq_asset_categories_prefix UNIQUE (id_prefix)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_brands (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(120)    NOT NULL,
  active      BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_brands_name UNIQUE (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_models (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  brand_id            BIGINT UNSIGNED NOT NULL,
  category_id         BIGINT UNSIGNED NOT NULL,
  name                VARCHAR(150)    NOT NULL,
  spec_defaults_json  JSON            NULL,
  active              BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by          BIGINT UNSIGNED NULL,
  created_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_models UNIQUE (brand_id, name),
  CONSTRAINT fk_asset_models_brand FOREIGN KEY (brand_id) REFERENCES asset_brands(id),
  CONSTRAINT fk_asset_models_category FOREIGN KEY (category_id) REFERENCES asset_categories(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Number series (Asset IDs, transfer / maintenance / audit / disposal numbers), claimed under a row lock.
CREATE TABLE asset_sequences (
  series      VARCHAR(40)     NOT NULL PRIMARY KEY,
  next_value  BIGINT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_import_batches (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_no         VARCHAR(30)     NOT NULL,
  file_name        VARCHAR(255)    NOT NULL,
  file_sha256      CHAR(64)        NOT NULL,
  status           ENUM('IMPORTED', 'REVERSED', 'PARTLY_REVERSED') NOT NULL DEFAULT 'IMPORTED',
  rows_total       INT UNSIGNED    NOT NULL DEFAULT 0,
  rows_imported    INT UNSIGNED    NOT NULL DEFAULT 0,
  rows_flagged     INT UNSIGNED    NOT NULL DEFAULT 0,
  summary_json     JSON            NULL,
  created_by       BIGINT UNSIGNED NOT NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reversed_by      BIGINT UNSIGNED NULL,
  reversed_at      DATETIME        NULL,
  reverse_reason   VARCHAR(500)    NULL,
  CONSTRAINT uq_asset_import_batches_no UNIQUE (batch_no),
  CONSTRAINT fk_asset_import_by FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The register. asset_tag (Asset ID) and qr_token never change once given.
CREATE TABLE assets (
  id                        BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  asset_tag                 VARCHAR(40)     NULL COMMENT 'Asset ID; NULL only while a draft',
  qr_token                  CHAR(22)        NOT NULL COMMENT 'random, stable; the QR encodes /users/it-assets/q/<token>',
  is_draft                  BOOLEAN         NOT NULL DEFAULT TRUE,
  category_id               BIGINT UNSIGNED NOT NULL,
  brand_id                  BIGINT UNSIGNED NULL,
  model_id                  BIGINT UNSIGNED NULL,
  name                      VARCHAR(200)    NOT NULL,
  description               VARCHAR(1000)   NULL,
  serial_no                 VARCHAR(100)    NULL,
  serial_key                VARCHAR(100)    GENERATED ALWAYS AS (NULLIF(UPPER(REPLACE(REPLACE(TRIM(serial_no), ' ', ''), '-', '')), '')) STORED,
  part_no                   VARCHAR(100)    NULL,
  parent_asset_id           BIGINT UNSIGNED NULL COMMENT 'an accessory fitted to / issued with a main asset',
  status                    ENUM('REQUESTED', 'APPROVED', 'ORDERED', 'RECEIVED', 'AVAILABLE', 'RESERVED', 'ALLOCATED', 'UNDER_REPAIR', 'DAMAGED', 'UNDER_INSPECTION', 'MISSING', 'RETIRED', 'DISPOSED') NOT NULL DEFAULT 'RECEIVED',
  asset_condition           ENUM('NEW', 'GOOD', 'FAIR', 'POOR', 'DAMAGED') NOT NULL DEFAULT 'NEW',
  specs_json                JSON            NULL,
  hostname                  VARCHAR(100)    NULL COMMENT 'infrastructure detail: IT roles only',
  mac_address               VARCHAR(40)     NULL COMMENT 'infrastructure detail: IT roles only',
  ip_address                VARCHAR(45)     NULL COMMENT 'infrastructure detail: IT roles only',
  operating_system          VARCHAR(100)    NULL,
  -- Purchase
  vendor_id                 BIGINT UNSIGNED NULL,
  po_number                 VARCHAR(60)     NULL,
  invoice_no                VARCHAR(60)     NULL,
  invoice_date              DATE            NULL,
  purchase_date             DATE            NULL,
  purchase_cost             DECIMAL(15,2)   NULL,
  capitalized_cost          DECIMAL(15,2)   NULL,
  currency                  CHAR(3)         NOT NULL DEFAULT 'INR',
  -- Warranty
  warranty_start            DATE            NULL,
  warranty_end              DATE            NULL,
  warranty_terms            VARCHAR(500)    NULL,
  -- Where and with whom (custodian follows the active allocation)
  location_id               BIGINT UNSIGNED NULL,
  department_id             BIGINT UNSIGNED NULL,
  custodian_user_id         BIGINT UNSIGNED NULL,
  location_verified         BOOLEAN         NOT NULL DEFAULT TRUE COMMENT 'FALSE: imported with an unverified location / employee',
  -- Book depreciation (copied from the category at registration; Finance may change until a period is approved)
  dep_method                ENUM('SLM', 'WDV', 'NONE') NOT NULL DEFAULT 'SLM',
  useful_life_months        INT UNSIGNED    NULL,
  wdv_rate_percent          DECIMAL(9,4)    NULL,
  residual_value            DECIMAL(15,2)   NULL,
  pro_rata                  ENUM('DAY', 'MONTH') NOT NULL DEFAULT 'MONTH',
  dep_start_date            DATE            NULL,
  opening_accumulated_dep   DECIMAL(15,2)   NOT NULL DEFAULT 0.00 COMMENT 'carried in from an earlier system',
  opening_as_of             DATE            NULL,
  disposal_value            DECIMAL(15,2)   NULL,
  -- Lifecycle dates
  retired_at                DATETIME        NULL,
  disposed_at               DATETIME        NULL,
  import_batch_id           BIGINT UNSIGNED NULL,
  notes                     VARCHAR(2000)   NULL,
  row_version               INT UNSIGNED    NOT NULL DEFAULT 1,
  archived_at               DATETIME        NULL,
  archived_by               BIGINT UNSIGNED NULL,
  deleted_at                DATETIME        NULL,
  deleted_by                BIGINT UNSIGNED NULL,
  created_by                BIGINT UNSIGNED NOT NULL,
  updated_by                BIGINT UNSIGNED NULL,
  created_at                DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_assets_tag UNIQUE (asset_tag),
  CONSTRAINT uq_assets_qr UNIQUE (qr_token),
  CONSTRAINT uq_assets_serial UNIQUE (category_id, serial_key),
  CONSTRAINT fk_assets_category FOREIGN KEY (category_id) REFERENCES asset_categories(id),
  CONSTRAINT fk_assets_brand FOREIGN KEY (brand_id) REFERENCES asset_brands(id),
  CONSTRAINT fk_assets_model FOREIGN KEY (model_id) REFERENCES asset_models(id),
  CONSTRAINT fk_assets_parent FOREIGN KEY (parent_asset_id) REFERENCES assets(id),
  CONSTRAINT fk_assets_vendor FOREIGN KEY (vendor_id) REFERENCES asset_vendors(id),
  CONSTRAINT fk_assets_location FOREIGN KEY (location_id) REFERENCES asset_locations(id),
  CONSTRAINT fk_assets_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_assets_custodian FOREIGN KEY (custodian_user_id) REFERENCES users(id),
  CONSTRAINT fk_assets_import FOREIGN KEY (import_batch_id) REFERENCES asset_import_batches(id),
  CONSTRAINT fk_assets_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_assets_status (status, deleted_at),
  INDEX idx_assets_custodian (custodian_user_id),
  INDEX idx_assets_department (department_id),
  INDEX idx_assets_location (location_id),
  INDEX idx_assets_warranty (warranty_end),
  INDEX idx_assets_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Immutable history: every registration, status change, allocation, transfer,
-- return, repair, audit finding, depreciation post and override. Never updated or deleted.
CREATE TABLE asset_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  asset_id     BIGINT UNSIGNED NOT NULL,
  event_type   VARCHAR(40)     NOT NULL,
  from_status  VARCHAR(20)     NULL,
  to_status    VARCHAR(20)     NULL,
  actor_id     BIGINT UNSIGNED NULL,
  summary      VARCHAR(500)    NOT NULL,
  payload_json JSON            NULL,
  created_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_asset_events_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_events_actor FOREIGN KEY (actor_id) REFERENCES users(id),
  INDEX idx_asset_events_asset (asset_id, id),
  INDEX idx_asset_events_type (event_type, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One handover document for one or more assets given to (or taken back from) one person.
CREATE TABLE asset_handovers (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  handover_no      VARCHAR(30)     NOT NULL,
  kind             ENUM('ISSUE', 'RETURN') NOT NULL DEFAULT 'ISSUE',
  user_id          BIGINT UNSIGNED NOT NULL,
  issued_by        BIGINT UNSIGNED NOT NULL,
  note             VARCHAR(1000)   NULL,
  acknowledged_at  DATETIME        NULL,
  ack_note         VARCHAR(500)    NULL,
  ack_ip           VARCHAR(45)     NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_handovers_no UNIQUE (handover_no),
  CONSTRAINT fk_asset_handovers_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_asset_handovers_by FOREIGN KEY (issued_by) REFERENCES users(id),
  INDEX idx_asset_handovers_user (user_id, acknowledged_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Allocations are never deleted; at most one open allocation per asset
-- (open_asset_id is the asset while end_at IS NULL, else NULL: a unique index
-- makes the database refuse a second open allocation, whoever wins the race).
CREATE TABLE asset_allocations (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  asset_id            BIGINT UNSIGNED NOT NULL,
  user_id             BIGINT UNSIGNED NOT NULL,
  department_id       BIGINT UNSIGNED NULL,
  location_id         BIGINT UNSIGNED NULL,
  handover_id         BIGINT UNSIGNED NULL,
  start_at            DATETIME        NOT NULL,
  expected_return_on  DATE            NULL,
  end_at              DATETIME        NULL,
  end_reason          ENUM('RETURNED', 'TRANSFERRED', 'EXIT', 'MISSING', 'WRITTEN_OFF', 'CORRECTION') NULL,
  open_asset_id       BIGINT UNSIGNED GENERATED ALWAYS AS (IF(end_at IS NULL, asset_id, NULL)) STORED,
  allocated_by        BIGINT UNSIGNED NOT NULL,
  closed_by           BIGINT UNSIGNED NULL,
  note                VARCHAR(500)    NULL,
  created_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_allocations_open UNIQUE (open_asset_id),
  CONSTRAINT fk_asset_alloc_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_alloc_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_asset_alloc_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_asset_alloc_loc FOREIGN KEY (location_id) REFERENCES asset_locations(id),
  CONSTRAINT fk_asset_alloc_handover FOREIGN KEY (handover_id) REFERENCES asset_handovers(id),
  CONSTRAINT fk_asset_alloc_by FOREIGN KEY (allocated_by) REFERENCES users(id),
  INDEX idx_asset_alloc_asset (asset_id, start_at),
  INDEX idx_asset_alloc_user (user_id, end_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A transfer to another person / department / location, approved through the
-- approval engine (workflow ASSET_TRANSFER), applied when the request is approved.
CREATE TABLE asset_transfers (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  transfer_no         VARCHAR(30)     NOT NULL,
  asset_id            BIGINT UNSIGNED NOT NULL,
  from_user_id        BIGINT UNSIGNED NULL,
  to_user_id          BIGINT UNSIGNED NULL,
  from_department_id  BIGINT UNSIGNED NULL,
  to_department_id    BIGINT UNSIGNED NULL,
  from_location_id    BIGINT UNSIGNED NULL,
  to_location_id      BIGINT UNSIGNED NULL,
  reason              VARCHAR(1000)   NOT NULL,
  status              ENUM('PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'FAILED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  request_id          BIGINT UNSIGNED NULL,
  open_asset_id       BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status IN ('PENDING_APPROVAL', 'APPROVED'), asset_id, NULL)) STORED,
  requested_by        BIGINT UNSIGNED NOT NULL,
  completed_at        DATETIME        NULL,
  failure_reason      VARCHAR(500)    NULL,
  created_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_transfers_no UNIQUE (transfer_no),
  CONSTRAINT uq_asset_transfers_open UNIQUE (open_asset_id),
  CONSTRAINT uq_asset_transfers_request UNIQUE (request_id),
  CONSTRAINT fk_asset_transfers_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_transfers_request FOREIGN KEY (request_id) REFERENCES approval_requests(id),
  CONSTRAINT fk_asset_transfers_by FOREIGN KEY (requested_by) REFERENCES users(id),
  INDEX idx_asset_transfers_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A return: the allocation closes and the asset waits for IT's inspection.
CREATE TABLE asset_returns (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  asset_id           BIGINT UNSIGNED NOT NULL,
  allocation_id      BIGINT UNSIGNED NULL,
  returned_by_user   BIGINT UNSIGNED NULL COMMENT 'the person who gave it back',
  received_by        BIGINT UNSIGNED NOT NULL,
  returned_at        DATETIME        NOT NULL,
  reported_condition ENUM('NEW', 'GOOD', 'FAIR', 'POOR', 'DAMAGED') NOT NULL,
  reason             ENUM('NOT_NEEDED', 'REPLACEMENT', 'EXIT', 'TRANSFER', 'REPAIR', 'OTHER') NOT NULL DEFAULT 'NOT_NEEDED',
  exit_clearance_id  BIGINT UNSIGNED NULL,
  inspection_result  ENUM('PASS', 'NEEDS_REPAIR', 'DAMAGED') NULL,
  inspected_by       BIGINT UNSIGNED NULL,
  inspected_at       DATETIME        NULL,
  inspection_note    VARCHAR(1000)   NULL,
  note               VARCHAR(1000)   NULL,
  created_at         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_asset_returns_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_returns_alloc FOREIGN KEY (allocation_id) REFERENCES asset_allocations(id),
  CONSTRAINT fk_asset_returns_recv FOREIGN KEY (received_by) REFERENCES users(id),
  INDEX idx_asset_returns_asset (asset_id, returned_at),
  INDEX idx_asset_returns_pending (inspection_result)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Employee exit clearance (HR starts it; cleared once nothing is held).
CREATE TABLE asset_exit_clearances (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id            BIGINT UNSIGNED NOT NULL,
  last_working_day   DATE            NULL,
  status             ENUM('OPEN', 'CLEARED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
  open_user_id       BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status = 'OPEN', user_id, NULL)) STORED,
  started_by         BIGINT UNSIGNED NOT NULL,
  cleared_by         BIGINT UNSIGNED NULL,
  cleared_at         DATETIME        NULL,
  note               VARCHAR(1000)   NULL,
  created_at         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_exit_open UNIQUE (open_user_id),
  CONSTRAINT fk_asset_exit_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_asset_exit_by FOREIGN KEY (started_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Maintenance / repair, each linked to an Asset ID and, optionally, a CMS ticket.
CREATE TABLE asset_maintenance (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  maint_no          VARCHAR(30)     NOT NULL,
  asset_id          BIGINT UNSIGNED NOT NULL,
  kind              ENUM('REPAIR', 'PREVENTIVE', 'INSPECTION', 'UPGRADE') NOT NULL DEFAULT 'REPAIR',
  complaint         VARCHAR(2000)   NOT NULL,
  reported_by       BIGINT UNSIGNED NULL,
  technician        VARCHAR(150)    NULL,
  vendor_id         BIGINT UNSIGNED NULL,
  ticket_id         BIGINT UNSIGNED NULL,
  status            ENUM('OPEN', 'IN_PROGRESS', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
  status_before     VARCHAR(20)     NULL COMMENT 'the asset status when it went for repair',
  under_warranty    BOOLEAN         NOT NULL DEFAULT FALSE,
  scheduled_on      DATE            NULL,
  due_on            DATE            NULL,
  started_at        DATETIME        NULL,
  closed_at         DATETIME        NULL,
  resolution        VARCHAR(2000)   NULL,
  parts             VARCHAR(1000)   NULL,
  cost              DECIMAL(15,2)   NOT NULL DEFAULT 0.00,
  downtime_hours    DECIMAL(9,2)    NULL,
  created_by        BIGINT UNSIGNED NOT NULL,
  closed_by         BIGINT UNSIGNED NULL,
  created_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_maint_no UNIQUE (maint_no),
  CONSTRAINT fk_asset_maint_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_maint_vendor FOREIGN KEY (vendor_id) REFERENCES asset_vendors(id),
  CONSTRAINT fk_asset_maint_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_asset_maint_by FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_asset_maint_asset (asset_id, created_at),
  INDEX idx_asset_maint_status (status, due_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Extended warranty and AMC contracts covering one or more assets.
CREATE TABLE asset_contracts (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_no   VARCHAR(60)     NOT NULL,
  kind          ENUM('AMC', 'EXTENDED_WARRANTY') NOT NULL DEFAULT 'AMC',
  vendor_id     BIGINT UNSIGNED NOT NULL,
  start_date    DATE            NOT NULL,
  end_date      DATE            NOT NULL,
  cost          DECIMAL(15,2)   NOT NULL DEFAULT 0.00,
  coverage      VARCHAR(1000)   NULL,
  visits_per_year INT UNSIGNED  NULL,
  active        BOOLEAN         NOT NULL DEFAULT TRUE,
  created_by    BIGINT UNSIGNED NOT NULL,
  updated_by    BIGINT UNSIGNED NULL,
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_contracts_no UNIQUE (vendor_id, contract_no),
  CONSTRAINT fk_asset_contracts_vendor FOREIGN KEY (vendor_id) REFERENCES asset_vendors(id),
  INDEX idx_asset_contracts_end (end_date, active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_contract_items (
  contract_id  BIGINT UNSIGNED NOT NULL,
  asset_id     BIGINT UNSIGNED NOT NULL,
  added_by     BIGINT UNSIGNED NULL,
  added_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (contract_id, asset_id),
  CONSTRAINT fk_asset_ci_contract FOREIGN KEY (contract_id) REFERENCES asset_contracts(id),
  CONSTRAINT fk_asset_ci_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  INDEX idx_asset_ci_asset (asset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Software licences and subscriptions (no licence keys are stored: Q-061).
CREATE TABLE asset_licenses (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  license_no      VARCHAR(30)     NOT NULL,
  kind            ENUM('LICENSE', 'SUBSCRIPTION') NOT NULL DEFAULT 'LICENSE',
  name            VARCHAR(200)    NOT NULL,
  publisher       VARCHAR(150)    NULL,
  vendor_id       BIGINT UNSIGNED NULL,
  license_type    ENUM('PERPETUAL', 'TERM', 'VOLUME', 'OEM', 'PER_USER', 'PER_DEVICE', 'SAAS') NOT NULL DEFAULT 'PER_USER',
  seats           INT UNSIGNED    NOT NULL DEFAULT 1,
  cost            DECIMAL(15,2)   NOT NULL DEFAULT 0.00,
  billing_cycle   ENUM('ONE_TIME', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'MULTI_YEAR') NOT NULL DEFAULT 'ANNUAL',
  start_date      DATE            NULL,
  renewal_date    DATE            NULL,
  auto_renew      BOOLEAN         NOT NULL DEFAULT FALSE,
  owner_user_id   BIGINT UNSIGNED NULL,
  department_id   BIGINT UNSIGNED NULL,
  notes           VARCHAR(1000)   NULL,
  status          ENUM('ACTIVE', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'ACTIVE',
  created_by      BIGINT UNSIGNED NOT NULL,
  updated_by      BIGINT UNSIGNED NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_licenses_no UNIQUE (license_no),
  CONSTRAINT fk_asset_licenses_vendor FOREIGN KEY (vendor_id) REFERENCES asset_vendors(id),
  CONSTRAINT fk_asset_licenses_owner FOREIGN KEY (owner_user_id) REFERENCES users(id),
  INDEX idx_asset_licenses_renewal (renewal_date, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_license_assignments (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  license_id    BIGINT UNSIGNED NOT NULL,
  user_id       BIGINT UNSIGNED NULL,
  asset_id      BIGINT UNSIGNED NULL,
  assigned_by   BIGINT UNSIGNED NOT NULL,
  assigned_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_at   DATETIME        NULL,
  released_by   BIGINT UNSIGNED NULL,
  open_key      VARCHAR(60)     GENERATED ALWAYS AS (IF(released_at IS NULL, CONCAT(license_id, ':', COALESCE(CONCAT('U', user_id), CONCAT('A', asset_id))), NULL)) STORED,
  CONSTRAINT uq_asset_lic_assign_open UNIQUE (open_key),
  CONSTRAINT fk_asset_lic_assign_license FOREIGN KEY (license_id) REFERENCES asset_licenses(id),
  CONSTRAINT fk_asset_lic_assign_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_asset_lic_assign_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  INDEX idx_asset_lic_assign_license (license_id, released_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Retirement (approval: ASSET_RETIRE, or ASSET_WRITE_OFF for a missing asset).
CREATE TABLE asset_retirements (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  retire_no     VARCHAR(30)     NOT NULL,
  asset_id      BIGINT UNSIGNED NOT NULL,
  kind          ENUM('RETIRE', 'WRITE_OFF') NOT NULL DEFAULT 'RETIRE',
  reason        VARCHAR(1000)   NOT NULL,
  status        ENUM('PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'FAILED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  open_asset_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status IN ('PENDING_APPROVAL', 'APPROVED'), asset_id, NULL)) STORED,
  request_id    BIGINT UNSIGNED NULL,
  requested_by  BIGINT UNSIGNED NOT NULL,
  completed_at  DATETIME        NULL,
  failure_reason VARCHAR(500)   NULL,
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_retire_no UNIQUE (retire_no),
  CONSTRAINT uq_asset_retire_open UNIQUE (open_asset_id),
  CONSTRAINT uq_asset_retire_request UNIQUE (request_id),
  CONSTRAINT fk_asset_retire_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_retire_request FOREIGN KEY (request_id) REFERENCES approval_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Disposal of a retired asset (approval: ASSET_DISPOSE); completed with the actual value.
CREATE TABLE asset_disposals (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  disposal_no      VARCHAR(30)     NOT NULL,
  asset_id         BIGINT UNSIGNED NOT NULL,
  method           ENUM('SALE', 'SCRAP', 'DONATION', 'BUYBACK', 'E_WASTE') NOT NULL,
  proposed_value   DECIMAL(15,2)   NOT NULL DEFAULT 0.00,
  final_value      DECIMAL(15,2)   NULL,
  buyer            VARCHAR(200)    NULL,
  vendor_id        BIGINT UNSIGNED NULL,
  reason           VARCHAR(1000)   NOT NULL,
  data_wiped       BOOLEAN         NOT NULL DEFAULT FALSE,
  status           ENUM('PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  open_asset_id    BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status IN ('PENDING_APPROVAL', 'APPROVED'), asset_id, NULL)) STORED,
  request_id       BIGINT UNSIGNED NULL,
  nbv_at_disposal  DECIMAL(15,2)   NULL,
  gain_loss        DECIMAL(15,2)   NULL,
  requested_by     BIGINT UNSIGNED NOT NULL,
  completed_by     BIGINT UNSIGNED NULL,
  completed_at     DATETIME        NULL,
  created_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_disposals_no UNIQUE (disposal_no),
  CONSTRAINT uq_asset_disposals_open UNIQUE (open_asset_id),
  CONSTRAINT uq_asset_disposals_request UNIQUE (request_id),
  CONSTRAINT fk_asset_disposals_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_asset_disposals_request FOREIGN KEY (request_id) REFERENCES approval_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Book depreciation by month. A period is computed (DRAFT), sent for approval
-- (ASSET_DEPRECIATION) and, once approved, LOCKED: its entries never change;
-- later corrections post as ADJUSTMENT entries in an open period.
CREATE TABLE asset_dep_periods (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  period_month   CHAR(7)         NOT NULL COMMENT 'YYYY-MM',
  fy_label       VARCHAR(12)     NOT NULL COMMENT 'e.g. FY2026-27',
  book           ENUM('BOOK') NOT NULL DEFAULT 'BOOK' COMMENT 'tax depreciation is separate and not built (Q-059)',
  status         ENUM('DRAFT', 'PENDING_APPROVAL', 'LOCKED', 'REJECTED') NOT NULL DEFAULT 'DRAFT',
  request_id     BIGINT UNSIGNED NULL,
  total_charge   DECIMAL(15,2)   NOT NULL DEFAULT 0.00,
  asset_count    INT UNSIGNED    NOT NULL DEFAULT 0,
  computed_by    BIGINT UNSIGNED NULL,
  computed_at    DATETIME        NULL,
  locked_at      DATETIME        NULL,
  row_version    INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_dep_periods UNIQUE (book, period_month),
  CONSTRAINT uq_asset_dep_periods_request UNIQUE (request_id),
  CONSTRAINT fk_asset_dep_periods_request FOREIGN KEY (request_id) REFERENCES approval_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_dep_entries (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  period_id            BIGINT UNSIGNED NOT NULL,
  asset_id             BIGINT UNSIGNED NOT NULL,
  kind                 ENUM('REGULAR', 'ADJUSTMENT', 'DISPOSAL') NOT NULL DEFAULT 'REGULAR',
  method               ENUM('SLM', 'WDV', 'NONE') NOT NULL,
  days_in_use          INT UNSIGNED    NOT NULL DEFAULT 0,
  opening_value        DECIMAL(15,2)   NOT NULL,
  charge               DECIMAL(15,2)   NOT NULL,
  closing_value        DECIMAL(15,2)   NOT NULL,
  accumulated          DECIMAL(15,2)   NOT NULL,
  note                 VARCHAR(500)    NULL,
  created_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_dep_entries UNIQUE (period_id, asset_id, kind),
  CONSTRAINT fk_asset_dep_entries_period FOREIGN KEY (period_id) REFERENCES asset_dep_periods(id),
  CONSTRAINT fk_asset_dep_entries_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  INDEX idx_asset_dep_entries_asset (asset_id, period_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The bridge to the approval engine: which request belongs to which asset
-- action. The engine's request is the approval; the asset side is applied
-- once, idempotently (applied_at), when the request is approved.
CREATE TABLE asset_approval_links (
  request_id   BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  kind         ENUM('TRANSFER', 'RETIRE', 'WRITE_OFF', 'DISPOSE', 'DEPRECIATION') NOT NULL,
  ref_id       BIGINT UNSIGNED NOT NULL,
  outcome      ENUM('APPROVED', 'REJECTED', 'CANCELLED') NULL,
  applied_at   DATETIME        NULL,
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_asset_links_request FOREIGN KEY (request_id) REFERENCES approval_requests(id),
  INDEX idx_asset_links_pending (applied_at, kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Physical verification.
CREATE TABLE asset_audits (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  audit_no        VARCHAR(30)     NOT NULL,
  title           VARCHAR(200)    NOT NULL,
  location_id     BIGINT UNSIGNED NULL,
  department_id   BIGINT UNSIGNED NULL,
  status          ENUM('PLANNED', 'IN_PROGRESS', 'SUBMITTED', 'RECONCILED', 'CANCELLED') NOT NULL DEFAULT 'PLANNED',
  starts_on       DATE            NULL,
  due_on          DATE            NULL,
  created_by      BIGINT UNSIGNED NOT NULL,
  submitted_by    BIGINT UNSIGNED NULL,
  submitted_at    DATETIME        NULL,
  reconciled_by   BIGINT UNSIGNED NULL,
  reconciled_at   DATETIME        NULL,
  reconcile_note  VARCHAR(1000)   NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_audits_no UNIQUE (audit_no),
  CONSTRAINT fk_asset_audits_location FOREIGN KEY (location_id) REFERENCES asset_locations(id),
  CONSTRAINT fk_asset_audits_department FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_asset_audits_by FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_audit_auditors (
  audit_id  BIGINT UNSIGNED NOT NULL,
  user_id   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (audit_id, user_id),
  CONSTRAINT fk_asset_aa_audit FOREIGN KEY (audit_id) REFERENCES asset_audits(id),
  CONSTRAINT fk_asset_aa_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_audit_items (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  audit_id              BIGINT UNSIGNED NOT NULL,
  asset_id              BIGINT UNSIGNED NOT NULL,
  expected              BOOLEAN         NOT NULL DEFAULT TRUE COMMENT 'FALSE: found during the audit, not on the expected list',
  expected_location_id  BIGINT UNSIGNED NULL,
  expected_user_id      BIGINT UNSIGNED NULL,
  result                ENUM('PENDING', 'VERIFIED', 'MISMATCH', 'MISSING', 'UNEXPECTED') NOT NULL DEFAULT 'PENDING',
  found_location_id     BIGINT UNSIGNED NULL,
  found_user_id         BIGINT UNSIGNED NULL,
  found_condition       ENUM('NEW', 'GOOD', 'FAIR', 'POOR', 'DAMAGED') NULL,
  note                  VARCHAR(1000)   NULL,
  photo_file_id         BIGINT UNSIGNED NULL,
  scanned_by            BIGINT UNSIGNED NULL,
  scanned_at            DATETIME        NULL,
  scan_key              VARCHAR(64)     NULL COMMENT 'idempotency key of the scan that set this result',
  resolution            ENUM('ACCEPT_FOUND', 'KEEP_RECORD', 'MARK_MISSING', 'NO_ACTION') NULL,
  resolved_by           BIGINT UNSIGNED NULL,
  resolved_at           DATETIME        NULL,
  CONSTRAINT uq_asset_audit_items UNIQUE (audit_id, asset_id),
  CONSTRAINT fk_asset_ai_audit FOREIGN KEY (audit_id) REFERENCES asset_audits(id),
  CONSTRAINT fk_asset_ai_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  INDEX idx_asset_ai_result (audit_id, result)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every scan (lookup or audit). scan_key is the device's idempotency key:
-- the same scan sent twice (a retry, an offline queue) is stored once.
CREATE TABLE asset_scan_log (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  scan_key    VARCHAR(64)     NOT NULL,
  asset_id    BIGINT UNSIGNED NULL,
  raw_value   VARCHAR(300)    NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  context     ENUM('LOOKUP', 'AUDIT') NOT NULL DEFAULT 'LOOKUP',
  audit_id    BIGINT UNSIGNED NULL,
  outcome     VARCHAR(30)     NOT NULL,
  scanned_at  DATETIME        NOT NULL COMMENT 'when the device scanned (may be earlier than created_at if queued offline)',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_asset_scan_key UNIQUE (user_id, scan_key),
  CONSTRAINT fk_asset_scan_user FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_asset_scan_asset (asset_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Reminder de-duplication: one row per (alert, subject, due date); a reminder
-- is sent only when its row is inserted (no duplicates across job runs).
CREATE TABLE asset_alert_sends (
  alert_key   VARCHAR(120)    NOT NULL PRIMARY KEY,
  alert_type  VARCHAR(30)     NOT NULL,
  sent_to     INT UNSIGNED    NOT NULL DEFAULT 0,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
