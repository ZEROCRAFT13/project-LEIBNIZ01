-- ---------- 出品詳細レポートの取り込み（0073_amazon_report_listings） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price, quantity) VALUES ('SCHEMA-RPT-1', 'B0SCHEMA01', 'テスト商品', 'fba', 'Active', 129800, 3);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.amazon_report_listings WHERE seller_sku = 'SCHEMA-RPT-1'), '出品詳細レポートの行を残せる');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES ('空白 あり', 'fba')$$, '形のちがうセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, asin, fulfillment) VALUES ('SCHEMA-RPT-2', 'b0lower001', 'fba')$$, '形のちがう ASIN');
INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_MERCHANT_LISTINGS_ALL_DATA', '12345', 'pending');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_MERCHANT_LISTINGS_ALL_DATA', '12346', 'done')$$, '終わった時刻のない済みのレポート');
RESET app.actor_kind;
RESET ROLE;

