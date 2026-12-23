-- ---------- 前払いと輸入の記帳（0037_freee_import_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by, freee_kind, freee_deal_id, registered_at)
SELECT 'agent_prepayment', id, 9000001, 'registered', paid_on, amount, true, '{}', 1, 'transfer', 777001, now()
  FROM core.agent_prepayments ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.freee_deals WHERE freee_deal_id = 777001), '取引と振替は番号が別（同じ番号でもよい）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by, freee_kind)
      VALUES ('agent_prepayment', 999, 9000001, 'sending', '2026-11-01', 1, true, '{}', 1, 'deal')$$,
  '前払いを振替でなく取引として記録する');
SELECT pg_temp.expect_error(
  $$UPDATE core.agent_prepayments SET amount = 1 WHERE id = (SELECT min(id) FROM core.agent_prepayments)$$,
  'freee に登録した前払いの額を変える');
RESET ROLE;

