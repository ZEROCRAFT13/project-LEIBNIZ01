-- ---------- 仕入れの状態の2つの軸（0029_purchase_two_axis_status） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-AXIS', '2026-11-12', 11000, 1000, 'bank');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 1, 'Ryzen 7 9700X', 1, 11000, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-AXIS';
CREATE TEMP VIEW axis AS SELECT id, status, paid_on, paid_source FROM core.purchases WHERE supplier_order_no = 'SO-AXIS';
INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no) SELECT id, 'yamato', '777700001111' FROM axis;
SELECT pg_temp.check((SELECT status = 'in_transit' FROM axis), '発送を登録すると輸送中');
UPDATE core.purchase_shipments SET delivered_at = now() WHERE tracking_no = '777700001111';
SELECT pg_temp.check((SELECT status = 'arrived' FROM axis), '送り状を読むと到着済み');
UPDATE core.purchase_shipments SET delivered_at = NULL WHERE tracking_no = '777700001111';
SELECT pg_temp.check((SELECT status = 'in_transit' FROM axis), '届いたを取り消すと輸送中に戻る');
UPDATE core.purchases SET arrived_at = now() WHERE supplier_order_no = 'SO-AXIS';
SELECT pg_temp.check((SELECT status = 'arrived' FROM axis), '追跡番号がなくても「届いた」を押せば到着済み');
INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, l.id, 'AXIS-001', 10000, 1000 FROM core.purchase_lines l JOIN axis ON axis.id = l.purchase_id;
SELECT pg_temp.check((SELECT status = 'received' FROM axis), '数がそろうと在庫反映済み（到着済みより先に進む）');
SELECT pg_temp.check((SELECT paid_on IS NULL FROM axis), '振込は未払いで始まる');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchases SET paid_on = '2026-11-15' WHERE supplier_order_no = 'SO-AXIS'$$,
  '支払い済みの日付だけを入れて、どうやって分かったかを入れない');
UPDATE core.purchases SET paid_on = '2026-11-15', paid_source = 'manual' WHERE supplier_order_no = 'SO-AXIS';
SELECT pg_temp.check((SELECT paid_source = 'manual' AND status = 'received' FROM axis), '支払い済みにしてもモノの状態は変わらない');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchases SET status = 'arrived_soon' WHERE supplier_order_no = 'SO-AXIS'$$, '決まっていない状態');
RESET ROLE;

