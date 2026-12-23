-- ---------- 広告の方針表と週1回の診断（0082_ad_policy_diagnosis） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_series_policies (series_key, ratio_pct, updated_by) SELECT 'sku:1', 80, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が方針表を書く');
SET app.actor_kind = 'user';
INSERT INTO core.ad_series_policies (series_key, tacos_target_pct, ratio_pct, updated_by) SELECT 'sku:9001', 5.5, 80, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_series_policies WHERE series_key = 'sku:9001'), '人は方針表を書ける');
SELECT pg_temp.expect_error($$UPDATE core.ad_series_policies SET ratio_pct = 120 WHERE series_key = 'sku:9001'$$, '決めた割合が100%を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_series_policies (series_key, updated_by) SELECT 'abc', id FROM core.users ORDER BY id LIMIT 1$$, 'シリーズのキーの形がおかしい');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_series_policies WHERE series_key = 'sku:9001'$$, '方針表を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sku_roles (sku_id, role, updated_by) SELECT (SELECT id FROM core.skus ORDER BY id LIMIT 1), 'boss', id FROM core.users ORDER BY id LIMIT 1$$, '決まっていない役割');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_SALES_AND_TRAFFIC_REPORT', 'r1', 'pending')$$, 'ビジネスレポートに日付がない');
INSERT INTO core.asin_traffic_daily (metric_date, asin, sessions, page_views, units, sales) VALUES ('2026-12-01', 'B0SCHEMA01', 10, 12, 1, 1000);
SELECT pg_temp.expect_error($$INSERT INTO core.asin_traffic_daily (metric_date, asin, sessions, page_views, units, sales) VALUES ('2026-12-02', 'B0SCHEMA01', -1, 0, 0, 0)$$, 'セッションがマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_diagnoses (week_start, series_key, series_name, metrics, ad_fixes) VALUES ('2026-12-21', 'sku:1', 'x', '{}', '["1","2","3","4"]')$$, '直すことが4つ以上');
DELETE FROM core.asin_traffic_daily WHERE asin = 'B0SCHEMA01';
RESET app.actor_kind;
RESET ROLE;

