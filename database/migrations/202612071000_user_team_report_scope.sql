-- v1.113.0 (D-664, owner 7 Dec 2026: "I want 2 types for reports: define an
-- option in the user table to enable 'direct reports only' or 'whole team',
-- so that any reports sent over mail or WhatsApp are sent based on it").
-- users.team_report_scope: which people a TEAM report sent to this person (by
-- email or WhatsApp) covers. DIRECT = the people whose reporting manager is
-- them (one level); WHOLE_TEAM = everyone below them at every level (D-538).
-- Read by the daily overdue team report (WhatsApp + PDF) and by Report Centre
-- scheduled reports and alert rules whose scope is My team. Interactive Analytics
-- "My team" does not (it stays the whole line). Set on Admin → Users (form,
-- bulk change) and the users import file (column team_report_scope).
--
-- Backward compatible: a new column with a default (DIRECT for everyone, the
-- owner's choice); the v1.112 code never reads it. No data changes beyond the
-- default. No trigger. Detection: the runner records the file in
-- schema_migrations and never runs it twice.
--
-- Recovery (forward fix preferred). Only if the column must go, after rolling
-- the code back to v1.112.x:
--   ALTER TABLE users DROP COLUMN team_report_scope;
--   DELETE FROM schema_migrations WHERE filename = '202612071000_user_team_report_scope.sql';

ALTER TABLE users
  ADD COLUMN team_report_scope ENUM('DIRECT', 'WHOLE_TEAM') NOT NULL DEFAULT 'DIRECT'
  COMMENT 'Team reports (email / WhatsApp) to this person cover: DIRECT reports or the WHOLE_TEAM below (D-664)';
