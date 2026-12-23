-- ---------- 入荷（0005_receiving） ----------
SET ROLE zb_app;
SELECT pg_temp.check((SELECT status = 'received' FROM core.purchases WHERE id = 1),
  '全部の明細を入荷した仕入れは「入荷済み」になる');

INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-RCV', '2026-10-20', 106160, 9650, 'card');
-- 送料（税抜 510円）は部品の行に振り分ける（0028）。合計を合わせるため、2行を1つの文で入れる
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 1, 'Ryzen 7 9700X', 2, 52800, 4800, 510 FROM core.purchases WHERE supplier_order_no = 'SO-RCV'
UNION ALL
SELECT id, NULL, '送料', 1, 560, 50, 0 FROM core.purchases WHERE supplier_order_no = 'SO-RCV';
CREATE TEMP VIEW rcv AS
  SELECT p.id AS purchase_id, p.status, l.id AS line_id
    FROM core.purchases p JOIN core.purchase_lines l ON l.purchase_id = p.id AND l.part_model_id IS NOT NULL
   WHERE p.supplier_order_no = 'SO-RCV';
SELECT pg_temp.check((SELECT status = 'ordered' FROM rcv), '入荷前は「注文済み」');

INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, line_id, 'RCV-001', 48000, 4800 FROM rcv;
SELECT pg_temp.check((SELECT status = 'partially_received' FROM rcv), '一部だけ入荷すると「一部入荷」');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 2, line_id, 'RCV-GPU', 89800, 8980 FROM rcv$$,
  '明細と違う型番の部品を入荷');
INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, line_id, 'RCV-002', 48000, 4800 FROM rcv;
SELECT pg_temp.check((SELECT status = 'received' FROM rcv), '数がそろうと「入荷済み」（送料の明細は待たない）');
SELECT pg_temp.check(
  (SELECT array_agg(alloc_cost ORDER BY id) = '{255,255}' FROM core.part_items WHERE serial_no IN ('RCV-001', 'RCV-002')),
  '入荷した部品に送料を1個ずつ振り分ける（510円を2個で255円ずつ）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 1, line_id, 'RCV-003', 48000, 4800 FROM rcv$$,
  '仕入れの数より多く入荷');

DELETE FROM core.part_items WHERE serial_no = 'RCV-002';
SELECT pg_temp.check((SELECT status = 'partially_received' FROM rcv), '入荷を取り消すと「一部入荷」に戻る');

UPDATE core.purchases SET status = 'cancelled' WHERE supplier_order_no = 'SO-RCV';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 1, line_id, 'RCV-004', 48000, 4800 FROM rcv$$,
  '取り消した仕入れに入荷');
DELETE FROM core.part_items WHERE serial_no = 'RCV-001';
SELECT pg_temp.check((SELECT status = 'cancelled' FROM rcv), '取り消した仕入れの状態は自動で変わらない');
RESET ROLE;

