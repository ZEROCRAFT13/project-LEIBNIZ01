-- ---------- 保留された元の取引は入れない（0025_amazon_finance_skip_deferred） ----------
SET ROLE zb_app;
INSERT INTO core.amazon_settlements (settlement_id, period_start, total_amount)
  VALUES ('TEST-GROUP-DEFERRED', '2026-11-20T00:00:00Z', 0);
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, status, posted_at, total_amount)
      SELECT id, 'TX-DEF', 'Shipment', 'DEFERRED_RELEASED', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-DEFERRED';
  END $do$$q$, '保留された元の取引（DEFERRED_RELEASED）を入れる');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, status, posted_at, total_amount)
      SELECT id, 'TX-DEF2', 'Shipment', 'DEFERRED', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-DEFERRED';
  END $do$$q$, '保留中の取引（DEFERRED）を入れる');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.amazon_transactions WHERE transaction_key = 'TX-1'),
  '締まって取り込み終えた入金の取引は、0025 のあとも残っている');

