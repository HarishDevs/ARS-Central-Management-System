-- v1.108.0 (D-625; owner's Analytics brief §9 P5, Stage 1 audit §7 migration M2,
-- Q5 default "add Quarterly and Yearly (FY, 1 April); drop custom"): scheduled
-- reports can run every financial quarter (day 1–28 of April, July, October and
-- January) or once each financial year (a chosen month and day; 1 April by
-- default).
--
-- report_schedules.frequency gains two values at the END of the ENUM
-- (QUARTERLY, YEARLY), so every stored value keeps its meaning and MySQL changes
-- only the table definition; month_of_year (1–12, YEARLY only) is a new NULL
-- column. Additive and backward compatible: the v1.107 code never writes the new
-- values, and rows it wrote stay valid. No trigger, no data change.
-- Detection: the runner records the file in schema_migrations and never runs it
-- twice.
--
-- Recovery (forward fix preferred). Rolling the code back is safe with the
-- columns in place, but the old code would read a QUARTERLY / YEARLY schedule as
-- monthly; pause those first:
--   UPDATE report_schedules SET active = FALSE WHERE frequency IN ('QUARTERLY', 'YEARLY');
-- Only if the change must be undone, after that:
--   DELETE FROM report_runs WHERE schedule_id IN (SELECT id FROM report_schedules WHERE frequency IN ('QUARTERLY', 'YEARLY'));
--   DELETE FROM report_schedules WHERE frequency IN ('QUARTERLY', 'YEARLY');
--   ALTER TABLE report_schedules DROP COLUMN month_of_year;
--   ALTER TABLE report_schedules MODIFY frequency ENUM('DAILY', 'WEEKLY', 'MONTHLY') NOT NULL;
--   DELETE FROM schema_migrations WHERE filename = '202612031000_report_schedule_frequencies.sql';
-- (Run these in phpMyAdmin's SQL tab one at a time; never through Database
-- Manager → Import.)

ALTER TABLE report_schedules
  MODIFY frequency ENUM('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY') NOT NULL,
  ADD COLUMN month_of_year TINYINT UNSIGNED NULL COMMENT '1-12 (YEARLY: the financial-year run month)' AFTER month_day;
