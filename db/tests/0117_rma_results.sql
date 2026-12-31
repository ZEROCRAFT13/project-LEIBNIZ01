
-- ---------- メーカー保証（RMA）の結果（0117_rma_results） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
WITH s AS (INSERT INTO core.suppliers (name) VALUES ('RMA テスト店') RETURNING id),
     p AS (INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, status) SELECT min(id), 'T117-A', 100, 'in_rma' FROM core.part_models RETURNING id)
INSERT INTO core.rma_cases (part_item_id, supplier_id, reason, status) SELECT p.id, s.id, 'テスト117', 'sent' FROM p, s;
SELECT pg_temp.expect_error($$INSERT INTO core.rma_cases (part_item_id, supplier_id, reason) SELECT part_item_id, supplier_id, '2件目' FROM core.rma_cases WHERE reason = 'テスト117'$$, '同じ部品の申請を同時に2件');
SELECT pg_temp.expect_error($$UPDATE core.rma_cases SET status = 'replaced' WHERE reason = 'テスト117'$$, '交換品のない「受領」');
SELECT pg_temp.expect_error($$UPDATE core.rma_cases SET status = 'refunded' WHERE reason = 'テスト117'$$, '金額のない返金');
UPDATE core.rma_cases SET status = 'refunded', refund_amount = 100 WHERE reason = 'テスト117';
SELECT pg_temp.expect_error($$UPDATE core.rma_cases SET rma_no = 'X' WHERE reason = 'テスト117'$$, '結果の出た記録を書き換える');
RESET app.actor_kind;
RESET ROLE;
