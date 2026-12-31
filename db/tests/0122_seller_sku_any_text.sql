-- ---------- セラー SKU に空白・日本語を許す（0122_seller_sku_any_text） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES ('テスト 小物 A 1', 'fba');
INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin, active) VALUES (2, 'fba', 'テスト 小物 A 1', 'B0TEST0122', false);
INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000122', 'テスト 小物 A 1', now(), 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.amazon_listings WHERE seller_sku = 'テスト 小物 A 1'), '空白と日本語のセラー SKU を入れられる');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES (' ZB-0122', 'fba')$$, '前に空白のあるセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES (E'ZB\t0122', 'fba')$$, 'タブの入ったセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES (repeat('あ', 41), 'fba')$$, '41文字のセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin, active) VALUES (2, 'fba', '', 'B0TEST0122', false)$$, '空のセラー SKU');
RESET app.actor_kind;
RESET ROLE;
