-- ---------- FBA の在庫と販売ペースの取り込み（0022_fba_inventory_sync） ----------
SET ROLE zb_app;
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_fba', 'incremental');
SELECT pg_temp.check(
  (SELECT (value #>> '{}')::int = 10 FROM core.settings WHERE key = 'fba_lead_time_days')
   AND (SELECT (value #>> '{}')::int = 30 FROM core.settings WHERE key = 'fba_cover_days'),
  '組立から受領までは10日、補充は30日分を目安にする');
RESET ROLE;

