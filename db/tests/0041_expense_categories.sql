-- ---------- 経費の区分とルール（0041_expense_categories） ----------
SET ROLE zb_app;
SELECT pg_temp.check((SELECT count(*) = 10 FROM core.expense_categories WHERE active), '経費の区分が10個入っている');
INSERT INTO core.expense_rules (pattern, category_id) SELECT 'GOOGLE*W', id FROM core.expense_categories WHERE name = '通信費';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.expense_rules (pattern, category_id) SELECT 'GOOGLE*W', id FROM core.expense_categories WHERE name = '雑費'$$,
  '同じ名前のルールを二重に作る');
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'bank_account', 7001, '2026-11-25', 'expense', 1360, 'デビット1 000001 GOOGLE*W' FROM core.freee_walletables WHERE freee_id = 101;
UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'system', matched_at = now(),
       expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '通信費')
 WHERE freee_txn_id = 7001;
SELECT pg_temp.check((SELECT match_status = 'expense' FROM core.statement_lines WHERE freee_txn_id = 7001), 'デビットの出金に経費の区分を付ける');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5001$$,
  '区分なしで経費にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'user', matched_at = now(),
           expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '雑費') WHERE freee_txn_id = 5002$$,
  '入金（返金）の明細を経費にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '雑費') WHERE freee_txn_id = 5001$$,
  '未照合のまま区分だけ付ける');
SELECT pg_temp.expect_error($$DELETE FROM core.expense_categories WHERE name = '雑費'$$, '区分を消す（使わなくするだけ）');
RESET ROLE;

