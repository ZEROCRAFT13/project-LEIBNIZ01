-- ---------- 保証はお客様への発送日から（0099_warranty_from_customer_shipment） ----------
BEGIN;
SET LOCAL app.actor_kind = 'system';
SET LOCAL TIME ZONE 'UTC';  -- DB の時刻設定が UTC でも、日本の日付で数える
INSERT INTO core.skus (code, name) VALUES ('T99-A', '保証の確認用A'), ('T99-B', '保証の確認用B');
INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin)
SELECT id, 'fba', code || '-FBA', 'B0ZBDUMM99' FROM core.skus WHERE code IN ('T99-A', 'T99-B');
INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination)
SELECT v.no, k.id, v.st, v.at::timestamptz, v.dest
  FROM (VALUES ('ZB-9901-0001', 'shipped', '2027-03-01 01:00+09', 'customer'),
               ('ZB-9901-0002', 'at_fba',  '2026-10-05 10:00+09', 'fba'),
               ('ZB-9901-0003', 'planned', NULL, NULL)) AS v(no, st, at, dest), core.skus k WHERE k.code = 'T99-A';

CREATE FUNCTION pg_temp.w(p text) RETURNS core.v_unit_warranty LANGUAGE sql AS $$ SELECT w FROM core.v_unit_warranty w WHERE mgmt_no = p $$;

SELECT pg_temp.check((SELECT warranty_start = '2027-03-01' AND warranty_end = '2028-03-01' FROM pg_temp.w('ZB-9901-0001')), '直送は自社の出荷日から1年（うるう年の前の3月1日の深夜でもずれない）');
SELECT pg_temp.check((SELECT warranty_start IS NULL AND warranty_end IS NULL FROM pg_temp.w('ZB-9901-0003')), '出荷前は保証の日付が空');
SELECT pg_temp.check((SELECT warranty_start IS NULL AND warranty_end IS NULL FROM pg_temp.w('ZB-9901-0002')), 'FBA で注文が分からない個体は、倉庫に送った日で数えない');

INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount) VALUES ('amazon', '503-0000000-0000991', true, '2026-11-20 10:00+09', 1);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price)
SELECT o.id, k.id, k.code, 1, 1 FROM core.orders o, core.skus k WHERE o.external_order_no = '503-0000000-0000991' AND k.code = 'T99-A';
INSERT INTO core.order_units (order_id, unit_id, link_method)
SELECT o.id, u.id, 'support' FROM core.orders o, core.units u WHERE o.external_order_no = '503-0000000-0000991' AND u.mgmt_no = 'ZB-9901-0002';
SELECT pg_temp.check((SELECT warranty_start IS NULL FROM pg_temp.w('ZB-9901-0002')), 'FBA の発送の記録がなければ、注文日で代わりにしない');

INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES
  ('503-0000000-0000991', 'T99-A-FBA', '2026-11-22 01:00+09', 1),
  ('503-0000000-0000991', 'T99-B-FBA', '2026-11-30 10:00+09', 1);
SELECT pg_temp.check((SELECT warranty_start = '2026-11-22' AND warranty_end = '2027-11-22' FROM pg_temp.w('ZB-9901-0002')), 'FBA は Amazon の発送日（日本時間）から。同じ注文の別の機種の発送は見ない');
INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ('503-0000000-0000991', 'T99-A-FBA', '2026-11-24 10:00+09', 1);
SELECT pg_temp.check((SELECT warranty_start = '2026-11-24' FROM pg_temp.w('ZB-9901-0002')), '発送が分かれたら、遅いほうから数える');

INSERT INTO core.customers (is_corporate) VALUES (false);
INSERT INTO core.product_registrations (unit_id, customer_id, verification)
SELECT u.id, (SELECT max(id) FROM core.customers), 'pending' FROM core.units u WHERE u.mgmt_no = 'ZB-9901-0002';
SELECT pg_temp.check((SELECT registered AND warranty_extension IS NULL AND warranty_end = '2027-11-24' FROM pg_temp.w('ZB-9901-0002')), '確認が済んでいない登録では、保証は延びない');
UPDATE core.product_registrations SET verification = 'verified' WHERE unit_id = (SELECT id FROM core.units WHERE mgmt_no = 'ZB-9901-0002');
SELECT pg_temp.check((SELECT warranty_extension = '180 days' AND warranty_end = '2028-05-22' FROM pg_temp.w('ZB-9901-0002')), '登録すると、1年に180日が足される');

UPDATE core.settings SET value = '"12 months"' WHERE key = 'warranty_extension';
SELECT pg_temp.check((SELECT warranty_end = '2028-05-22' FROM pg_temp.w('ZB-9901-0002')), '標準を変えても、登録済みの保証は変わらない');
INSERT INTO core.product_registrations (unit_id, customer_id, verification)
SELECT u.id, (SELECT max(id) FROM core.customers), 'not_required' FROM core.units u WHERE u.mgmt_no = 'ZB-9901-0001';
SELECT pg_temp.check((SELECT warranty_extension = '12 months' AND warranty_end = '2029-03-01' FROM pg_temp.w('ZB-9901-0001')), '標準が12か月なら、登録で1年足される');
SELECT pg_temp.expect_error($$UPDATE core.product_registrations SET warranty_extension = 'たくさん'$$, '延びる長さの形がちがう登録');
ROLLBACK;
