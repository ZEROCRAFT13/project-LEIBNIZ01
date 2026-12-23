-- ---------- 広告の実績を日ごとの行で残す（0081_ad_daily_stats） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ('rep-schema-daily-01', '2026-12-01', '2026-12-14', 'sp', 'purchased_product');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_report_requests WHERE report_id = 'rep-schema-daily-01'), '日ごとのレポートの種類を頼める');
INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
VALUES ('2026-12-10', 'sp', '99000002', 'close-match', 'ゲーミングpc 白', 10, 1, 60, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
  VALUES ('2026-12-10', 'sd', '99000002', 'x', 'y', 0, 0, 0, 0, 0, 0)$$, 'SD の検索語句（日ごと）');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('2026-12-10', 'sp', '99000002', 'x', 0, 0, -1, 0, 0, 0)$$, '日ごとの広告費がマイナス');
INSERT INTO core.ad_product_daily (metric_date, campaign_id, asin, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
VALUES ('2026-12-10', '99000002', 'B0SCHEMA01', 100, 2, 160, 0, 0, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_product_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
  VALUES ('2026-12-10', '99000002', 0, 0, 0, 0, 0, 0, 0, 0)$$, 'ASIN も SKU もない広告した商品');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_purchased_daily (metric_date, campaign_id, purchased_asin, orders, units, sales)
  VALUES ('2026-12-10', '99000002', 'あいうえお', 1, 1, 100)$$, '買われた ASIN の形がおかしい');
SELECT pg_temp.expect_error($$UPDATE core.ad_product_daily SET cost = 0 WHERE campaign_id = '99000002'$$, '日ごとの実績を書き換える（入れ替えは消して入れ直す）');
DELETE FROM core.ad_search_term_daily WHERE campaign_id = '99000002';
DELETE FROM core.ad_product_daily WHERE campaign_id = '99000002';
RESET app.actor_kind;
RESET ROLE;

