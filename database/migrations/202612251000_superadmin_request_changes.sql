-- v1.125.0 (D-751, owner 24 Dec 2026: "any kind of Modifications that can be
-- done in the Approvals should be Done from Super Admin"). Two additive changes
-- for the Super Admin's request changes:
-- 1. request_comments: a comment Super Admin hid (never deleted). Others see
--    "Hidden by Super Admin"; Super Admin sees the text and the reason; the
--    audit log keeps the change. The existing identity trigger
--    (trg_request_comments_keep_identity) allows these columns to change.
-- 2. request_attachments: why a file was removed (Super Admin gives a reason;
--    the file stays in storage and its row stays, hidden as before).
--
-- Additive and backward compatible: new nullable columns, no trigger, no data
-- change; the v1.124 code never reads them. Detection: the runner records the
-- file in schema_migrations and never runs it twice.
-- Recovery (forward fix preferred). Only if the schema must go, after rolling
-- the code back:
--   ALTER TABLE request_comments DROP COLUMN hidden_at, DROP COLUMN hidden_by, DROP COLUMN hidden_reason;
--   ALTER TABLE request_attachments DROP COLUMN delete_reason;
--   DELETE FROM schema_migrations WHERE filename = '202612251000_superadmin_request_changes.sql';
ALTER TABLE request_comments
  ADD COLUMN hidden_at     DATETIME        NULL COMMENT 'D-751: hidden by Super Admin (never deleted)',
  ADD COLUMN hidden_by     BIGINT UNSIGNED NULL,
  ADD COLUMN hidden_reason VARCHAR(500)    NULL;

ALTER TABLE request_attachments
  ADD COLUMN delete_reason VARCHAR(500) NULL COMMENT 'D-751: why Super Admin removed it' AFTER deleted_by;
