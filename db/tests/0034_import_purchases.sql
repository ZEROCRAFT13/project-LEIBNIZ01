-- ---------- 輸入の買い付けと前払い（0034_import_purchases） ----------
SET ROLE zb_app;
INSERT INTO core.suppliers (name, kind) VALUES ('テスト輸入代行', 'import_agent');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, created_by) VALUES (1, '2026-11-01', 1000000, 1)$$,
  '輸入代行でない仕入先に前払いを記録');
INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, created_by)
SELECT id, '2026-11-01', 1000000, 1 FROM core.suppliers WHERE name = 'テスト輸入代行';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchases (supplier_id, ordered_on, total_amount, payment_method) VALUES (1, '2026-11-02', 1, 'prepaid')$$,
  '国内の仕入れを前払いで払う');
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method, kind)
SELECT id, 'IMP-1', '2026-11-02', 300000, 0, 'prepaid', 'import' FROM core.suppliers WHERE name = 'テスト輸入代行';
CREATE TEMP VIEW imp AS SELECT id, cost_confirmed_at FROM core.purchases WHERE supplier_order_no = 'IMP-1';
-- ケース 2台（20万円）とファン 10個（10万円）。国際送料 3万円、輸入消費税 3万円
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 2, 'ケース', 2, 100000, 0 FROM imp UNION ALL SELECT id, 3, 'ファン', 10, 10000, 0 FROM imp;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
      SELECT id, NULL, '国際送料', 1, 30000, 0 FROM imp$$,
  '輸入の諸費用に種類を付けない');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
SELECT id, NULL::bigint, '国際送料', 1, 30000, 0, 'intl_shipping' FROM imp UNION ALL SELECT id, NULL, '輸入消費税', 1, 30000, 0, 'import_vat' FROM imp;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax)
SELECT 2, l.id, 100000 FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース';
SELECT pg_temp.check(
  (SELECT alloc_cost = 0 FROM core.part_items WHERE purchase_line_id = (SELECT l.id FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース')),
  '原価を確定する前に入荷した部品の振り分けは 0');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.purchase_lines SET alloc_excl_tax = 30000 WHERE description = 'ケース' AND purchase_id = (SELECT id FROM imp);
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '確定する前に振り分ける');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.purchases SET cost_confirmed_at = now() WHERE id = (SELECT id FROM imp);
    UPDATE core.purchase_lines SET alloc_excl_tax = 60000 WHERE description = 'ケース' AND purchase_id = (SELECT id FROM imp);
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '輸入消費税まで原価に振り分ける（諸費用は3万円なのに6万円）');
-- 確定：国際送料 3万円を ケース 24,000・ファン 6,000（容積で分けた想定）
DO $$ BEGIN
  UPDATE core.purchases SET cost_confirmed_at = now() WHERE id = (SELECT id FROM imp);
  UPDATE core.purchase_lines SET alloc_excl_tax = CASE description WHEN 'ケース' THEN 24000 ELSE 6000 END
   WHERE purchase_id = (SELECT id FROM imp) AND part_model_id IS NOT NULL;
END $$;
SELECT pg_temp.check(
  (SELECT alloc_cost = 12000 FROM core.part_items WHERE purchase_line_id = (SELECT l.id FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース')),
  '確定すると、先に入荷した部品にも振り分けを当て直す（24,000円を2台で）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
      SELECT id, NULL, '通関手数料', 1, 5000, 0, 'customs_fee' FROM imp$$,
  '確定したあとに諸費用を足す');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET unit_price = 1 WHERE purchase_id = (SELECT id FROM imp) AND description = 'ファン'$$,
  '確定したあとに商品の単価を変える');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
      SELECT id, NULL, '送料', 1, 1000, 0, 'other' FROM core.purchases WHERE supplier_order_no = 'SO-MATCH'$$,
  '国内の仕入れに諸費用の種類を付ける');
RESET ROLE;

