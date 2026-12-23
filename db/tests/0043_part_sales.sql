-- ---------- 部品の販売（0043_part_sales） ----------
SET ROLE zb_app;
INSERT INTO core.suppliers (name, kind) VALUES ('テスト別ブランド', 'partner');
INSERT INTO core.part_items (part_model_id, cost_excl_tax, notes) VALUES
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 10000, 'SALE-TEST-1'),
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 10000, 'SALE-TEST-2');
INSERT INTO core.part_sales (partner_id, sold_on, fee_amount, created_by)
SELECT id, '2026-12-10', 440, (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.suppliers WHERE name = 'テスト別ブランド';
INSERT INTO core.part_sale_items (sale_id, part_item_id)
SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1';
SELECT pg_temp.check((SELECT status = 'sold' FROM core.part_items WHERE notes = 'SALE-TEST-1'), '販売に入れた部品は在庫から外れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_sale_items (sale_id, part_item_id)
    SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1'$$,
  '同じ部品を二度売る');
DELETE FROM core.part_sale_items WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'SALE-TEST-1');
SELECT pg_temp.check((SELECT status = 'in_stock' FROM core.part_items WHERE notes = 'SALE-TEST-1'), '下書きから外すと在庫に戻る');
INSERT INTO core.part_sale_items (sale_id, part_item_id)
SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-2';
UPDATE core.part_sale_items SET price = 10000, cost = 10000 WHERE sale_id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.expect_error(
  $$UPDATE core.part_sales SET status = 'confirmed', confirmed_at = now(), subtotal = 10000, tax = 1000, total = 11000
     WHERE id = (SELECT max(id) FROM core.part_sales)$$,
  '請求額が小計＋税＋振込手数料と合わない');
UPDATE core.part_sales SET status = 'confirmed', confirmed_at = now(), subtotal = 10000, tax = 1000, total = 11440
 WHERE id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.expect_error(
  $$DELETE FROM core.part_sale_items WHERE sale_id = (SELECT max(id) FROM core.part_sales)$$,
  '確定した販売の部品を外す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_sale_items (sale_id, part_item_id)
    SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1'$$,
  '確定した販売に部品を足す');
UPDATE core.part_sale_items SET returned_at = now() WHERE sale_id = (SELECT max(id) FROM core.part_sales);
UPDATE core.part_sales SET status = 'cancelled', cancelled_at = now() WHERE id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.check((SELECT status = 'in_stock' FROM core.part_items WHERE notes = 'SALE-TEST-2'), '取り消すと在庫に戻る');
SELECT pg_temp.expect_error(
  $$UPDATE core.part_sales SET paid_on = '2026-12-11' WHERE id = (SELECT max(id) FROM core.part_sales)$$,
  '取り消した販売に入金日を入れる');
RESET ROLE;

