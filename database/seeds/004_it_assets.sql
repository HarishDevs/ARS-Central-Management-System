-- v1.128.0 (D-774, D-778): IT Assets. Idempotent; never overwrites what an admin changed.
-- Only configurable masters are seeded: the seven asset roles, sample
-- categories with SAMPLE depreciation settings (edit them in IT Assets ->
-- Masters; they are not statutory rates), and the module settings defaults.
-- No asset, vendor, location or person is seeded.

INSERT INTO roles (code, name, description, is_system) VALUES
  ('ASSET_IT_ADMIN', 'IT Assets: IT Admin', 'IT Assets: everything in the module (masters, settings, register, approvals set-up, imports), including financial fields.', TRUE),
  ('ASSET_IT_EXEC', 'IT Assets: IT Executive', 'IT Assets: register, allocate, transfer, return, inspect, maintenance, QR labels, licences. No financial fields.', TRUE),
  ('ASSET_IT_AUDITOR', 'IT Assets: IT Auditor', 'IT Assets: create and run physical audits and scan; view the register. No financial fields.', TRUE),
  ('ASSET_FINANCE', 'IT Assets: Finance', 'IT Assets: financial fields, depreciation runs and period approval requests, disposal values.', TRUE),
  ('ASSET_MANAGEMENT', 'IT Assets: Management', 'IT Assets: view everything including financial fields, dashboards and reports.', TRUE),
  ('ASSET_HR', 'IT Assets: HR', 'IT Assets: employee asset register and exit clearance. No financial fields.', TRUE),
  ('ASSET_RO_AUDITOR', 'IT Assets: Read-only Auditor', 'IT Assets: read-only view of the register, history, audits and reports. No financial fields.', TRUE)
ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), is_system = TRUE;

-- Sample categories (editable). Depreciation values are placeholders for Finance to confirm (Q-060).
INSERT IGNORE INTO asset_categories (code, name, id_prefix, is_accessory, spec_fields_json, dep_method, useful_life_months, wdv_rate_percent, residual_percent, pro_rata) VALUES
  ('LAPTOP', 'Laptop', 'LAP', FALSE, JSON_ARRAY(JSON_OBJECT('key','cpu','label','Processor','type','TEXT','required',TRUE), JSON_OBJECT('key','ram_gb','label','RAM (GB)','type','NUMBER','required',TRUE), JSON_OBJECT('key','storage','label','Storage','type','TEXT','required',TRUE), JSON_OBJECT('key','screen','label','Screen size','type','TEXT','required',FALSE)), 'SLM', 36, NULL, 5.0000, 'MONTH'),
  ('DESKTOP', 'Desktop', 'DSK', FALSE, JSON_ARRAY(JSON_OBJECT('key','cpu','label','Processor','type','TEXT','required',TRUE), JSON_OBJECT('key','ram_gb','label','RAM (GB)','type','NUMBER','required',TRUE), JSON_OBJECT('key','storage','label','Storage','type','TEXT','required',TRUE)), 'SLM', 48, NULL, 5.0000, 'MONTH'),
  ('MONITOR', 'Monitor', 'MON', FALSE, JSON_ARRAY(JSON_OBJECT('key','screen','label','Screen size','type','TEXT','required',TRUE)), 'SLM', 60, NULL, 5.0000, 'MONTH'),
  ('PRINTER', 'Printer / Scanner', 'PRN', FALSE, JSON_ARRAY(JSON_OBJECT('key','type','label','Type','type','CHOICE','required',TRUE,'choices',JSON_ARRAY('Laser','Inkjet','Multifunction','Scanner'))), 'SLM', 60, NULL, 5.0000, 'MONTH'),
  ('NETWORK', 'Network device', 'NET', FALSE, JSON_ARRAY(JSON_OBJECT('key','ports','label','Ports','type','NUMBER','required',FALSE)), 'WDV', 60, 40.0000, 5.0000, 'MONTH'),
  ('SERVER', 'Server', 'SRV', FALSE, JSON_ARRAY(JSON_OBJECT('key','cpu','label','Processor','type','TEXT','required',TRUE), JSON_OBJECT('key','ram_gb','label','RAM (GB)','type','NUMBER','required',TRUE), JSON_OBJECT('key','storage','label','Storage','type','TEXT','required',TRUE)), 'WDV', 60, 40.0000, 5.0000, 'MONTH'),
  ('MOBILE', 'Mobile phone / Tablet', 'MOB', FALSE, JSON_ARRAY(JSON_OBJECT('key','imei','label','IMEI','type','TEXT','required',FALSE)), 'SLM', 24, NULL, 5.0000, 'MONTH'),
  ('UPS', 'UPS', 'UPS', FALSE, JSON_ARRAY(JSON_OBJECT('key','kva','label','Capacity (kVA)','type','NUMBER','required',FALSE)), 'SLM', 60, NULL, 5.0000, 'MONTH'),
  ('ACCESSORY', 'Accessory (keyboard, mouse, headset, dock)', 'ACC', TRUE, NULL, 'NONE', 12, NULL, 0.0000, 'MONTH');

INSERT IGNORE INTO asset_settings (setting_key, value) VALUES
  ('id_format', 'ARS-{PREFIX}-{SEQ5}'),
  ('fy_start_month', '4'),
  ('warranty_alert_days', '30'),
  ('amc_alert_days', '30'),
  ('license_alert_days', '30'),
  ('maintenance_overdue_days', '7'),
  ('maintenance_ticket_type_id', ''),
  ('offline_scanning', 'ON'),
  ('handover_terms', 'I have received the asset(s) listed above in good working condition. I will use them for company work only, keep them safe, and return them on request or when I leave.');
