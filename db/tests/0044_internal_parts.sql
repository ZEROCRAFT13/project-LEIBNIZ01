-- ---------- 自社用の部品の払い出し（0044_internal_parts） ----------
SET ROLE zb_app;
INSERT INTO core.part_items (part_model_id, cost_excl_tax, notes) VALUES
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 30000, 'INTERNAL-TEST-1');
INSERT INTO core.internal_assets (name, purpose, location, created_by)
VALUES ('テストサーバー1号機', 'ローカルLLM', '事務所の棚A', (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, created_by)
    SELECT id, '2026-12-10', 30000, 'テスト', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'),
           (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'$$,
  '機器にも付けず、置き場所もない払い出し');
INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, asset_id, created_by)
SELECT id, '2026-12-10', 30000, 'ローカルLLM用', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'),
       (SELECT id FROM core.internal_assets WHERE name = 'テストサーバー1号機'), (SELECT id FROM core.users WHERE email = 'owner@example.jp')
  FROM core.part_items WHERE notes = 'INTERNAL-TEST-1';
SELECT pg_temp.check((SELECT status = 'transferred' AND asset_class = 'internal_use' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'),
  '払い出すと在庫から外れ、自社用になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_assets SET retired_at = now() WHERE name = 'テストサーバー1号機'$$,
  '部品が付いている機器を引退にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_parts SET cost = 1 WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1')$$,
  '払い出したときの原価を書き換える');
UPDATE core.internal_parts SET returned_at = now() WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1');
SELECT pg_temp.check((SELECT status = 'in_stock' AND asset_class = 'parts_inventory' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'),
  '在庫に戻すと販売用の在庫に戻る');
INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, location, created_by)
SELECT id, '2026-12-10', 30000, '予備', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'), '棚B',
       (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.part_items WHERE notes = 'INTERNAL-TEST-1';
UPDATE core.internal_parts SET disposed_on = '2026-12-11', disposal_kind = 'scrapped', disposal_reason = '故障'
 WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1') AND returned_at IS NULL;
SELECT pg_temp.check((SELECT status = 'scrapped' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'), '廃棄すると部品も廃棄になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_parts SET location = '棚C' WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1') AND returned_at IS NULL$$,
  '廃棄した部品を動かす');
RESET ROLE;

