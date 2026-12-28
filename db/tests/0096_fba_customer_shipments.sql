-- ---------- FBA のお客様への出荷（0096_fba_customer_shipments） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000961', 'ZB-T-1', '2026-12-01T10:00:00+09:00', 1);
INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000961', 'ZB-T-1', '2026-12-02T10:00:00+09:00', 1);
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.fba_customer_shipments WHERE order_no = '503-0000000-0000961'), '1つの注文が、別の日に分けて発送されてもよい');
SELECT pg_temp.expect_error($$INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000961', 'ZB-T-1', '2026-12-01T10:00:00+09:00', 1)$$, '同じ発送を2回入れる');
SELECT pg_temp.expect_error($$INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-1', 'ZB-T-1', now(), 1)$$, '注文番号の形がちがう発送');
SELECT pg_temp.expect_error($$INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000962', 'ZB-T-1', now(), 0)$$, '0台の発送');
SELECT pg_temp.expect_error($$DELETE FROM core.fba_customer_shipments$$, 'アプリが発送の記録を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA', 'R1', 'pending')$$, '月を書かずに出荷レポートを頼む');
RESET app.actor_kind;
RESET ROLE;
DELETE FROM core.fba_customer_shipments WHERE order_no = '503-0000000-0000961';
