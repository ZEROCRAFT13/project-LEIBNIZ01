-- ---------- Amazon の入金と取引の取り込み（0024_amazon_finance） ----------
SET ROLE zb_app;
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_finance', 'incremental');
INSERT INTO core.amazon_settlements (settlement_id, period_start, total_amount)
  VALUES ('TEST-GROUP-OPEN', '2026-11-01T00:00:00Z', 5000);
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET processing_status = 'Closed' WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まったのに期間の終わりがない');
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET transactions_complete = true WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締め前なのに取り込み終えたことにする');
-- 内訳の合計が合う取引は入る（取引と内訳を1つのトランザクションで入れる）
BEGIN;
INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, order_no, seller_sku, quantity, total_amount)
  SELECT id, 'TX-1', 'Shipment', '2026-11-02T00:00:00Z', '503-0000000-0000901', 'ZB-G5070-R7-FBA', 1, 5000
    FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN';
INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
  SELECT id, n, label, cat, amt FROM core.amazon_transactions,
    (VALUES (1, 'Sales / ProductCharges / Principal', 'sales', 6000), (2, 'Expenses / AmazonFees / Commission', 'amazon_fees', -1000))
      AS v(n, label, cat, amt)
   WHERE transaction_key = 'TX-1';
COMMIT;
RESET ROLE;
SELECT pg_temp.check(
  (SELECT sum(l.amount) = 5000 FROM core.amazon_transaction_lines l JOIN core.amazon_transactions t ON t.id = l.transaction_id
    WHERE t.transaction_key = 'TX-1'),
  '取引の内訳を入れられる');
SET ROLE zb_app;
-- 内訳の合計が合わない取引は、コミットのときに止まる
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, total_amount)
      SELECT id, 'TX-BAD', 'Shipment', now(), 100 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN';
    INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
      SELECT id, 1, 'Sales', 'sales', 90 FROM core.amazon_transactions WHERE transaction_key = 'TX-BAD';
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '取引の内訳の合計が金額と合わない');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.amazon_transaction_lines SET amount = 1 WHERE line_no = 2
       AND transaction_id = (SELECT id FROM core.amazon_transactions WHERE transaction_key = 'TX-1');
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, 'あとから内訳だけを変えて合計を崩す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
      SELECT id, 9, 'x', 'gift', 0 FROM core.amazon_transactions WHERE transaction_key = 'TX-1'$$,
  '決まっていない区分');
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_transactions SET order_no = 'NOT-AN-ORDER' WHERE transaction_key = 'TX-1'$$,
  '注文番号の形がちがう');
-- 締めて、取り込み終えたら変えられない
UPDATE core.amazon_settlements
   SET processing_status = 'Closed', period_end = '2026-11-14T00:00:00Z', deposit_date = '2026-11-16', transactions_complete = true
 WHERE settlement_id = 'TEST-GROUP-OPEN';
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET total_amount = 1 WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まって取り込み終えた入金の金額を変える');
SELECT pg_temp.expect_error(
  $$DELETE FROM core.amazon_transactions WHERE transaction_key = 'TX-1'$$,
  '締まって取り込み終えた入金の取引を消す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, total_amount)
      SELECT id, 'TX-LATE', 'Shipment', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まって取り込み終えた入金に取引を足す');
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$, 'アプリが入金の記録を消す');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$, '管理者でも入金の記録は消せない');
SELECT pg_temp.check(
  (SELECT count(*) >= 2 FROM audit.log WHERE table_name = 'core.amazon_settlements'),
  '入金の記録は監査ログにも残る');
SET ROLE zb_backup;
SELECT pg_temp.check((SELECT count(*) >= 1 FROM core.amazon_transaction_lines), 'バックアップのロールは取引の内訳も読める');
RESET ROLE;

