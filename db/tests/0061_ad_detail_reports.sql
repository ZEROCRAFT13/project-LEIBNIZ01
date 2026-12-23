-- ---------- キーワード・検索語句の実績（0061_ad_detail_reports） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ('rep-schema-st-01', '2026-12-01', '2026-12-14', 'sp', 'search_terms');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_report_requests (report_id, start_date, end_date, report_kind) VALUES ('rep-schema-xx-02', '2026-12-01', '2026-12-14', 'keywords')$$,
  'レポートの種類が決まっていない言葉');
INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
VALUES ('sp', '2026-12-01', '2026-12-14', '99000001', 'ゲーミングpc', 'ゲーミングpc 安い', 10, 1, 60, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
  VALUES ('sd', '2026-12-01', '2026-12-14', '99000001', 'x', 'y', 0, 0, 0, 0, 0, 0)$$, 'SD の検索語句');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('sp', '2026-12-14', '2026-12-01', '99000001', 'x', 0, 0, 0, 0, 0, 0)$$, '期間の終わりが始まりより前');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('sp', '2026-12-01', '2026-12-14', '99000001', 'x', 0, 0, -1, 0, 0, 0)$$, '広告費がマイナス');
DELETE FROM core.ad_search_term_stats WHERE campaign_id = '99000001';
RESET app.actor_kind;
RESET ROLE;

