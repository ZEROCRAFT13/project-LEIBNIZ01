-- ---------- 仕入れの値引き・ポイントの行（0091_purchase_minus_lines） ----------
SELECT pg_temp.check(
  (SELECT array_agg(core.share_of(1000, 3, k) ORDER BY k) = '{334,333,333}' AND (SELECT array_agg(core.share_of(-1000, 3, j) ORDER BY j) FROM generate_series(1, 3) j) = '{-334,-333,-333}'
     FROM generate_series(1, 3) k), '1個ずつに分けた額は、マイナスでも合計がぴったり合う');
SET ROLE zb_app;
-- 登録したあとの金額の変更は 0092 が守るので、ここは登録と同じトランザクションの中で確かめる
BEGIN;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-MINUS', '2026-12-10', 32000, 2909, 'card');
CREATE TEMP VIEW mn AS SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MINUS';
CREATE TEMP VIEW mnl AS SELECT l.id FROM core.purchase_lines l JOIN mn ON mn.id = l.purchase_id WHERE l.part_model_id IS NOT NULL;
-- 部品 3個（税抜 10,000円）に、値引き 1,100円（税抜 1,000円）
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax, extra_kind)
SELECT id, 3, 'ケースファン', 3, 11000, 1000, -1000, NULL FROM mn
UNION ALL SELECT id, NULL, '値引き', 1, -1100, -100, 0, 'discount' FROM mn;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
SELECT pg_temp.check((SELECT array_agg(alloc_cost ORDER BY id) = '{-334,-333}' FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '入荷のとき、値引きを1個ずつに分けて引く');
-- 入荷したあとにポイントの行を足す（税抜 200円）→ 入荷済みの部品にも当て直す
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, 'ポイント', 1, -220, -20, 'points' FROM mn;
UPDATE core.purchase_lines SET alloc_excl_tax = -1200 WHERE id = (SELECT id FROM mnl);
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
SELECT pg_temp.check((SELECT sum(alloc_cost) = -1200 AND count(*) = 3 FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '入荷したあとに足したポイントも、入荷済みの部品に当て直し、全部入荷すると合計が合う');
SELECT pg_temp.check((SELECT count(*) = 2 AND count(DISTINCT extra_kind) = 2 FROM core.purchase_lines WHERE purchase_id = (SELECT id FROM mn) AND unit_price < 0),
  '値引きとポイントは、別の種類として残る');
-- 届かない分を閉じると、届く数で分け直す
DELETE FROM core.part_items WHERE id = (SELECT max(id) FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl));
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT id FROM mnl);
SELECT pg_temp.check((SELECT array_agg(alloc_cost ORDER BY id) = '{-600,-600}' FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '届かない分を閉じたら、値引きも届く数で分け直す');
SELECT pg_temp.expect_error($$UPDATE core.purchase_lines SET alloc_excl_tax = -20001 WHERE id = (SELECT id FROM mnl)$$, '部品の額より大きい値引き（原価がマイナス）');
SELECT pg_temp.expect_error($$UPDATE core.purchase_lines SET unit_price = -1 WHERE id = (SELECT id FROM mnl)$$, '部品の単価をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) SELECT id, NULL, '送料', 1, -500, -45 FROM mn$$, '種類のない行をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, '送料', 1, -500, -45, 'shipping' FROM mn$$, '送料をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, '値引き', 1, 500, 45, 'discount' FROM mn$$, '値引きをプラスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, 3, 'ファン', 1, 500, 45, 'shipping' FROM mn$$, '部品の行に部品以外の種類を付ける');
DROP VIEW mnl; DROP VIEW mn;
COMMIT;
RESET ROLE;

