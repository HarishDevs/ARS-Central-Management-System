-- v1.124.0 (D-736, owner 24 Dec 2026: Super Admin "Add a step" on one request).
-- A request whose route Super Admin changed runs on its own copy of the route:
-- a workflow_versions row that belongs to that one request
-- (instance_request_id) and records the version it was copied from
-- (based_on_version_id). It keeps the approval type's version number, so the
-- request still reads "version N"; the approval type's own versions are never
-- changed. Every change makes a new copy (versions stay immutable) and the
-- request points at the newest. Lists of an approval type's versions, the next
-- version number and version migration leave the copies out.
--
-- The unique version number per approval type now applies to the type's own
-- versions only (template_version_no is NULL for a copy). The new unique key
-- starts with workflow_id, so the foreign key on workflow_id keeps its index;
-- one ALTER, so it applies whole or not at all.
--
-- Backward compatible: two NULL columns and a generated column; existing rows
-- are type versions (instance_request_id NULL), so nothing changes for them and
-- the v1.123 code never reads the new columns. No trigger. Detection: the
-- runner records the file in schema_migrations and never runs it twice.
--
-- Recovery (forward fix preferred). Only if it must be undone, after rolling the
-- code back to v1.123.x and while no request runs on a copy
-- (SELECT COUNT(*) FROM workflow_versions WHERE instance_request_id IS NOT NULL = 0):
--   ALTER TABLE workflow_versions ADD CONSTRAINT uq_workflow_versions_no UNIQUE (workflow_id, version_no),
--     DROP INDEX uq_workflow_versions_template_no, DROP INDEX idx_workflow_versions_instance,
--     DROP COLUMN template_version_no, DROP COLUMN based_on_version_id, DROP COLUMN instance_request_id;
--   DELETE FROM schema_migrations WHERE filename = '202612241000_request_route_copies.sql';

ALTER TABLE workflow_versions
  ADD COLUMN instance_request_id BIGINT UNSIGNED NULL COMMENT 'set: this version is one request''s own route copy (D-736)',
  ADD COLUMN based_on_version_id BIGINT UNSIGNED NULL COMMENT 'the version a route copy was made from (D-736)',
  ADD COLUMN template_version_no INT UNSIGNED GENERATED ALWAYS AS (IF(instance_request_id IS NULL, version_no, NULL)) STORED,
  ADD CONSTRAINT uq_workflow_versions_template_no UNIQUE (workflow_id, template_version_no),
  ADD INDEX idx_workflow_versions_instance (instance_request_id),
  DROP INDEX uq_workflow_versions_no;
