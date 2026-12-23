-- ---------- freee の口座・カードの明細（0031_freee_statements） ----------
SET ROLE zb_app;
INSERT INTO core.freee_walletables (company_id, freee_id, type, name, enabled)
VALUES (9000001, 101, 'bank_account', 'テスト銀行', true), (9000001, 202, 'credit_card', 'テストカード', true);
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5001, '2026-11-20', 'expense', 12980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202;
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5002, '2026-11-21', 'income', 980, 'テストショップ 返金' FROM core.freee_walletables WHERE freee_id = 202;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.statement_lines), 'カードは出金も入金（返金）も入る');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'bank_account', 6001, '2026-11-20', 'income', 5000 FROM core.freee_walletables WHERE freee_id = 101$$,
  '銀行の入金の明細を入れる（振込人の名前が入るので読まない）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'credit_card', 6002, '2026-11-20', 'income', 5000 FROM core.freee_walletables WHERE freee_id = 101$$,
  '口座の種類をごまかして、銀行の入金をカードとして入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'credit_card', 5001, '2026-11-20', 'expense', 1 FROM core.freee_walletables WHERE freee_id = 202$$,
  '同じ口座の同じ明細を二重に入れる');
SELECT pg_temp.expect_error(
  $$DELETE FROM core.statement_lines$$, 'アプリが明細を消す');
RESET ROLE;

