-- ---------- 出品台帳（0074_listing_ledger） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_settings), '出品台帳の設定は1行ある');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_settings (id) VALUES (2)$$, '出品台帳の設定を2行にする');
SELECT pg_temp.expect_error($$UPDATE core.listing_settings SET round_unit = 1000, round_ending = 1000$$, '売価の末尾が丸めの単位以上');
INSERT INTO core.listing_categories (key, name, part_category, max_qty) VALUES ('schema-ram', 'メモリ', 'memory', 4);
SELECT pg_temp.expect_error($$INSERT INTO core.listing_categories (key, name, part_category) VALUES ('schema-x', 'なにか', 'keyboard')$$, '部品マスタにない種類');
INSERT INTO core.listing_parts (key, category_key, name, est_cost) VALUES ('schema-p1', 'schema-ram', 'DDR4 16GB', 6500);
SELECT pg_temp.expect_error($$INSERT INTO core.listing_parts (key, category_key, name, est_cost) VALUES ('schema-p2', 'schema-ram', 'DDR4 8GB', -1)$$, '見込みの仕入単価がマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_parts (key, category_key, name) VALUES ('schema-p1', 'schema-ram', '同じキー')$$, '出品用の部品のキーが重なる');
INSERT INTO core.listing_series (key, name, parent_sku) VALUES ('schema-s1', 'テストシリーズ', 'SCHEMA-PARENT');
INSERT INTO core.listing_axes (series_id, key, name, category_key) SELECT id, 'schema-a1', 'メモリ', 'schema-ram' FROM core.listing_series WHERE key = 'schema-s1';
SELECT pg_temp.expect_error($$INSERT INTO core.listing_axes (series_id, key, name, category_key) SELECT id, 'schema-a2', 'メモリ', 'schema-ram' FROM core.listing_series WHERE key = 'schema-s1'$$, '同じシリーズに同じ名前のバリエーション項目');
INSERT INTO core.listing_children (series_id, key, sku, price) SELECT id, 'schema-c1', 'SCHEMA-C1', 159800 FROM core.listing_series WHERE key = 'schema-s1';
INSERT INTO core.listing_child_parts (child_id, axis_id, listing_part_id, qty)
SELECT c.id, a.id, p.id, 2 FROM core.listing_children c, core.listing_axes a, core.listing_parts p WHERE c.key = 'schema-c1' AND a.key = 'schema-a1' AND p.key = 'schema-p1';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_child_parts cp JOIN core.listing_children c ON c.id = cp.child_id WHERE c.key = 'schema-c1'), '子の構成にバリエーション項目の値を入れられる');
SELECT pg_temp.expect_error($$UPDATE core.listing_children SET price = 0 WHERE key = 'schema-c1'$$, '売価が0円');
SELECT pg_temp.expect_error($$UPDATE core.listing_children SET sku = 'スキーマ' WHERE key = 'schema-c1'$$, '全角のセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_series_fixed (series_id, slot_key, listing_part_id) SELECT s.id, 'fan~5', p.id FROM core.listing_series s, core.listing_parts p WHERE s.key = 'schema-s1' AND p.key = 'schema-p1'$$, '固定の部品の枠の番号が4より大きい');
SELECT pg_temp.expect_error($$DELETE FROM core.listing_imports$$, '取り込みの記録を消す');
RESET app.actor_kind;
RESET ROLE;

