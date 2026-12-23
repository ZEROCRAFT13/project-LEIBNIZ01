-- ---------- 広告の実績の種類（0058_ad_report_product） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date) VALUES ('rep-schema-sp-01', '2026-12-01', '2026-12-14');
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product) VALUES ('rep-schema-sd-01', '2026-12-01', '2026-12-14', 'sd');
SELECT pg_temp.check((SELECT ad_product = 'sp' FROM core.ad_report_requests WHERE report_id = 'rep-schema-sp-01'), '前からのレポートは SP');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product) VALUES ('rep-schema-xx-01', '2026-12-01', '2026-12-14', 'dsp')$$,
  '広告の種類に SP・SB・SD 以外');
RESET app.actor_kind;
RESET ROLE;

