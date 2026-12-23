-- ---------- 明細と仕入れの照合（0032_statement_matching） ----------
SET ROLE zb_app;
INSERT INTO core.supplier_statement_names (supplier_id, pattern) VALUES (1, 'テストショップ');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.supplier_statement_names (supplier_id, pattern) VALUES (1, 'テストショップ')$$, '同じ名前を二重に登録');
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-MATCH', '2026-11-19', 13960, 1269, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 1, 'Ryzen 7 9700X', 1, 13960, 1269 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
UPDATE core.purchases SET paid_on = ordered_on, paid_source = 'at_order' WHERE supplier_order_no = 'SO-MATCH';
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5101, '2026-11-20'::date, 'expense', 6980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202
UNION ALL
SELECT id, 'credit_card', 5102, '2026-11-24', 'expense', 6980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202
UNION ALL
SELECT id, 'credit_card', 5103, '2026-11-24', 'expense', 9999, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202;
CREATE TEMP VIEW mp AS SELECT id, paid_on, paid_source FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5101$$,
  '仕入れを決めずに照合済みにする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
     WHERE freee_txn_id = 5002$$,
  'カードの返金（入金）を仕入れの支払いとして結ぶ');
UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
 WHERE freee_txn_id = 5101;
SELECT pg_temp.check((SELECT paid_source = 'at_order' FROM mp), '合計に届くまでは、明細と照合した支払いにならない（発送ごとの請求の1つ目）');
UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'system', matched_at = now()
 WHERE freee_txn_id = 5102;
SELECT pg_temp.check((SELECT paid_source = 'statement' AND paid_on = '2026-11-24' FROM mp), '明細の合計が仕入れの合計になると、最後の明細の日に支払い済み');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
     WHERE freee_txn_id = 5103$$,
  '仕入れの合計を超えて明細を結ぶ');
UPDATE core.statement_lines SET match_status = 'unmatched', purchase_id = NULL, matched_by = NULL, matched_at = NULL WHERE freee_txn_id = 5102;
SELECT pg_temp.check((SELECT paid_source = 'at_order' AND paid_on = '2026-11-19' FROM mp), '照合を取り消すと、カード払いは注文日の支払いに戻る');
UPDATE core.statement_lines SET match_status = 'ignored', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5103;
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM audit.log WHERE table_name = 'core.statement_lines' AND row_id = (SELECT id::text FROM core.statement_lines WHERE freee_txn_id = 5103)),
  '対象外にしたことが監査ログに残る');
