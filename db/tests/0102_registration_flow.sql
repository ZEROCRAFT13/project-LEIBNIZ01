-- ---------- 製品登録の注文番号の照合（0102_registration_flow） ----------
BEGIN;
SET LOCAL ROLE zb_app;
SET LOCAL app.actor_kind = 'system';
SELECT pg_temp.check((SELECT value #>> '{}' IS NULL FROM core.settings WHERE key = 'registration_open_date'), '製品登録の受付は、公開日を入れるまで始まらない');
INSERT INTO core.orders (channel, external_order_no, is_fba, status, source) VALUES ('amazon', '503-0000000-0001021', true, 'shipped', 'fba_shipment');
INSERT INTO core.order_lines (order_id, sku_id, description, qty)
SELECT o.id, (SELECT min(id) FROM core.skus), 'FBA の発送', 1 FROM core.orders o WHERE o.external_order_no = '503-0000000-0001021';
SELECT pg_temp.check((SELECT total_amount IS NULL AND ordered_at IS NULL FROM core.orders WHERE external_order_no = '503-0000000-0001021'), '発送の記録から作った注文は、注文日と金額が空でよい');
SELECT pg_temp.expect_error($$INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at) VALUES ('amazon', '503-0000000-0001022', true, now())$$, '手で入れた注文に金額がない');
SELECT pg_temp.expect_error($$INSERT INTO core.orders (channel, external_order_no, is_fba, total_amount) VALUES ('amazon', '503-0000000-0001022', true, 1)$$, '手で入れた注文に注文日がない');
SELECT pg_temp.expect_error($$INSERT INTO core.orders (channel, external_order_no, is_fba, source) VALUES ('amazon', '503-0000000-0001022', false, 'fba_shipment')$$, 'FBA でない注文を発送の記録から作る');
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('amazon', '503-0000000-0001023', now(), 100);
SELECT pg_temp.expect_error($$INSERT INTO core.order_lines (order_id, sku_id, description, qty) SELECT id, (SELECT min(id) FROM core.skus), 'x', 1 FROM core.orders WHERE external_order_no = '503-0000000-0001023'$$, 'ふつうの注文の明細に単価がない');
INSERT INTO core.registration_misses (unit_id, customer_id) SELECT (SELECT min(id) FROM core.units), (SELECT min(id) FROM core.customers) WHERE EXISTS (SELECT 1 FROM core.customers);
SELECT pg_temp.expect_error($$DELETE FROM core.registration_misses$$, 'アプリが、間違えた回数の記録を消す');
SELECT pg_temp.expect_error($$UPDATE core.product_registrations SET claimed_order_no = '123' WHERE id = (SELECT min(id) FROM core.product_registrations); SELECT 1/(SELECT count(*) FROM core.product_registrations)$$, '形のちがう注文番号の登録');
ROLLBACK;
