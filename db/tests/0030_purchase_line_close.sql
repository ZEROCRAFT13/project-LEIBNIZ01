-- ---------- 届かなかった分を閉じる（0030_purchase_line_close） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-CLOSE', '2026-11-13', 34100, 3100, 'card');
-- ファン 3個（税抜 9,000）＋ケース 1個（税抜 20,000）に送料 1,000円（税抜）を振り分け済み
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 3, 'ファン', 3, 3300, 300, 310 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE'
UNION ALL
SELECT id, 2, 'ケース', 1, 22000, 2000, 690 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE'
UNION ALL
SELECT id, NULL, '送料', 1, 1100, 100, 0 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE';
CREATE TEMP VIEW cl AS
  SELECT p.id AS purchase_id, p.status,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = 'ファン') AS fan,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = 'ケース') AS box,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = '送料') AS ship
    FROM core.purchases p WHERE p.supplier_order_no = 'SO-CLOSE';
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl;
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 3, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT fan FROM cl)$$,
  '入荷済みの分まで閉じる（3個のうち1個は入荷済み）');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 1 WHERE id = (SELECT fan FROM cl)$$, '閉じる理由を入れない');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT ship FROM cl)$$,
  '送料の行を閉じる');
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT fan FROM cl);
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl$$,
  '閉じた分は入荷できない（3個のうち1個が欠品）');
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 310 FROM core.part_items WHERE purchase_line_id = (SELECT fan FROM cl)),
  '欠品があっても、行の送料は届いた2個に全部乗る');
SELECT pg_temp.check((SELECT status = 'partially_received' FROM cl), 'ケースが届くまでは一部在庫反映');
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'cancelled', closed_at = now() WHERE id = (SELECT box FROM cl);
SELECT pg_temp.check((SELECT status = 'received' FROM cl), '残りの行をキャンセルで閉じると在庫反映済み');
UPDATE core.purchase_lines SET closed_qty = 0, closed_reason = NULL, closed_at = NULL WHERE id = (SELECT box FROM cl);
SELECT pg_temp.check((SELECT status = 'partially_received' FROM cl), '閉じたのを戻すと一部在庫反映に戻る');
-- 1個も届かずに全部閉じたら取消
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-CLOSE-ALL', '2026-11-13', 22000, 2000, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 2, 'ケース', 1, 22000, 2000 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL';
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'cancelled', closed_at = now()
 WHERE purchase_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL');
SELECT pg_temp.check(
  (SELECT status = 'cancelled' FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL'), '1個も届かずに全部閉じたら取消');
RESET ROLE;

