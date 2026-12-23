-- ---------- Amazon 広告 API（0054_amazon_ads） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ads_connections (profile_id, connected_by) SELECT '1234567890', id FROM core.users WHERE email = 'owner@example.jp';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ads_connections (connected_by) SELECT id FROM core.users WHERE email = 'owner@example.jp'$$,
  '広告 API の接続を2つ作る');
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.ads_tokens (connection_id, refresh_token_enc) SELECT id, 'Atzr|plain' FROM core.ads_connections$$,
  '広告 API のトークンを暗号化せずに入れる');
INSERT INTO core.ad_campaigns (campaign_id, name) VALUES ('9001', 'テスト');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-12-01', '9001', 1, 0, -5, 0, 0, 0)$$,
  '広告費がマイナス');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ad_report_requests (report_id, start_date, end_date) VALUES ('rep-0000-0001', '2026-10-01', '2026-12-01')$$,
  'レポートの範囲が31日を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_ads_x', 'manual')$$, '決まっていない読み込みの種類');
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_ads', 'manual');
RESET app.actor_kind;
RESET ROLE;

