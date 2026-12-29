-- ---------- シリーズごとの、登録で延びる長さ（0100_warranty_extension_by_series） ----------
BEGIN;
SET LOCAL app.actor_kind = 'system';
INSERT INTO core.skus (code, name) VALUES ('T100-A', 'シリーズあり'), ('T100-B', 'シリーズの値が空'), ('T100-C', 'シリーズなし');
INSERT INTO core.listing_series (key, name, warranty_extension) VALUES ('t100a', '確認用A', '12 months'), ('t100b', '確認用B', NULL);
INSERT INTO core.listing_children (series_id, key, sku_id)
SELECT s.id, 'c', k.id FROM core.listing_series s JOIN core.skus k ON (s.key, k.code) IN (('t100a', 'T100-A'), ('t100b', 'T100-B'));
CREATE FUNCTION pg_temp.ext(p text) RETURNS text LANGUAGE sql AS $$ SELECT core.warranty_extension_for(id) FROM core.skus WHERE code = p $$;
SELECT pg_temp.check(pg_temp.ext('T100-A') = '12 months', 'シリーズに値があれば、それを使う');
SELECT pg_temp.check(pg_temp.ext('T100-B') = '180 days' AND pg_temp.ext('T100-C') = '180 days', 'シリーズの値が空・シリーズがない機種は、標準を使う');

INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination)
SELECT 'ZB-9902-0001', id, 'shipped', '2027-01-31 10:00+09', 'customer' FROM core.skus WHERE code = 'T100-A';
INSERT INTO core.customers (is_corporate) VALUES (false);
INSERT INTO core.product_registrations (unit_id, customer_id, verification)
SELECT u.id, (SELECT max(id) FROM core.customers), 'verified' FROM core.units u WHERE u.mgmt_no = 'ZB-9902-0001';
UPDATE core.listing_series SET warranty_extension = '10 days' WHERE key = 't100a';
SELECT pg_temp.check((SELECT warranty_end = '2029-01-31' FROM core.v_unit_warranty WHERE mgmt_no = 'ZB-9902-0001'), '登録したときのシリーズの値で延び、あとで変えても変わらない');
SELECT pg_temp.expect_error($$UPDATE core.listing_series SET warranty_extension = '1年' WHERE key = 't100a'$$, '延びる長さの形がちがうシリーズ');
ROLLBACK;
