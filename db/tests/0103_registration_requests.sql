-- ---------- 人が確かめる製品登録（0103_registration_requests） ----------
BEGIN;
SET LOCAL app.actor_kind = 'system';
INSERT INTO core.skus (code, name) VALUES ('T103-A', '申請の確認用');
INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination)
SELECT 'ZB-9903-0001', id, 'at_fba', '2026-10-05 10:00+09', 'fba' FROM core.skus WHERE code = 'T103-A';
INSERT INTO core.customers (is_corporate) VALUES (false);
CREATE FUNCTION pg_temp.u103() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM core.units WHERE mgmt_no = 'ZB-9903-0001' $$;
CREATE FUNCTION pg_temp.c103() RETURNS bigint LANGUAGE sql AS $$ SELECT max(id) FROM core.customers $$;
GRANT EXECUTE ON FUNCTION pg_temp.u103(), pg_temp.c103() TO zb_app;
SET LOCAL ROLE zb_app;
INSERT INTO core.registration_requests (unit_id, customer_id, reason) VALUES (pg_temp.u103(), pg_temp.c103(), 'gift');
SELECT pg_temp.check((SELECT status = 'open' FROM core.registration_requests WHERE unit_id = pg_temp.u103()), 'お客様の申請を受けられる');
SELECT pg_temp.expect_error($$INSERT INTO core.registration_requests (unit_id, customer_id, reason) VALUES (pg_temp.u103(), pg_temp.c103(), 'other')$$, '同じ人が同じ製品を、2つ同時に申請する');
SELECT pg_temp.expect_error($$UPDATE core.registration_requests SET status = 'approved', decided_at = now(), decision_note = 'x' WHERE unit_id = pg_temp.u103()$$, '認めた人の記録がない承認');
SELECT pg_temp.expect_error($$DELETE FROM core.registration_requests$$, 'アプリが申請を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.product_registrations (unit_id, customer_id, verification, confirmed_ship_date) VALUES (pg_temp.u103(), pg_temp.c103(), 'pending', '2026-12-01')$$, '確認中の登録に、確かめた発送日を入れる');
INSERT INTO core.product_registrations (unit_id, customer_id, verification, confirmed_ship_date) VALUES (pg_temp.u103(), pg_temp.c103(), 'verified', '2026-12-01');
SELECT pg_temp.check((SELECT warranty_start = '2026-12-01' AND warranty_end = '2028-05-29' FROM core.v_unit_warranty WHERE unit_id = pg_temp.u103()), '注文が分からなければ、人が確かめた発送日から数える');
RESET ROLE;
INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) SELECT id, 'fba', 'T103-A-FBA', 'B0ZBDUM103' FROM core.skus WHERE code = 'T103-A';
INSERT INTO core.orders (channel, external_order_no, is_fba, status, source) VALUES ('amazon', '503-0000000-0001031', true, 'shipped', 'fba_shipment');
INSERT INTO core.order_lines (order_id, sku_id, description, qty) SELECT o.id, k.id, k.code, 1 FROM core.orders o, core.skus k WHERE o.external_order_no = '503-0000000-0001031' AND k.code = 'T103-A';
INSERT INTO core.order_units (order_id, unit_id, link_method) SELECT id, pg_temp.u103(), 'support' FROM core.orders WHERE external_order_no = '503-0000000-0001031';
INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0001031', 'T103-A-FBA', '2026-11-20 10:00+09', 1);
SELECT pg_temp.check((SELECT warranty_start = '2026-11-20' FROM core.v_unit_warranty WHERE unit_id = pg_temp.u103()), 'あとから注文が分かれば、Amazon の発送日を使う');
ROLLBACK;
