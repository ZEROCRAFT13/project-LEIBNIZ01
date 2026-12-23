-- ---------- 送料などの振り分け（0028_purchase_cost_allocation） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-ALLOC', '2026-11-10', 64900, 5900, 'cod');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
    SELECT id, 1, 'Ryzen 7 9700X', 1, 52800, 4800 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'
    UNION ALL
    SELECT id, NULL, '代引き手数料', 1, 330, 30 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC';
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '送料などを部品に振り分けずに登録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
      SELECT id, NULL, '送料', 1, 1100, 100, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'$$,
  '送料の行そのものに振り分け額を持たせる');
-- 部品 3個（税抜 10,000円）に 送料 1,000円（税抜）。3個で割ると 334・333・333
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 3, 'ケースファン', 3, 11000, 1000, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'
UNION ALL
SELECT id, NULL, '送料', 1, 1100, 100, 0 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC';
CREATE TEMP VIEW alc AS
  SELECT l.id AS line_id FROM core.purchases p JOIN core.purchase_lines l ON l.purchase_id = p.id AND l.part_model_id IS NOT NULL
   WHERE p.supplier_order_no = 'SO-ALLOC';
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax, alloc_cost)
SELECT 3, line_id, 10000, 1000, 99999 FROM alc;
SELECT pg_temp.check(
  (SELECT alloc_cost = 334 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '1個目は余りの1円を足して 334円（アプリが渡した額は使わない）');
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax)
SELECT 3, line_id, 10000, 1000 FROM alc, generate_series(1, 2);
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 AND min(alloc_cost) = 333 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  'まとめて入荷しても、全部入荷すると振り分けの合計が行の額と合う');
DELETE FROM core.part_items
 WHERE id = (SELECT max(id) FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc));
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax)
SELECT 3, line_id, 10000, 1000 FROM alc;
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '入荷を取り消して入れ直しても、合計は行の額のまま');
UPDATE core.part_items SET box_location = 'A-01' WHERE purchase_line_id = (SELECT line_id FROM alc);
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '棚番などを変えても振り分けた額は変わらない');
INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, alloc_cost) VALUES (3, 'NO-LINE-ALLOC', 1, 50);
SELECT pg_temp.check(
  (SELECT alloc_cost = 0 FROM core.part_items WHERE serial_no = 'NO-LINE-ALLOC'), '仕入れのない部品には振り分けない');
RESET ROLE;

