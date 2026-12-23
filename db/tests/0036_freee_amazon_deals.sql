-- ---------- Amazon の入金の記帳（0036_freee_amazon_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'amazon_sales_account', 401, '売上高');
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
VALUES ('amazon_settlement', 1, 9000001, 'sending', '2026-11-03', 120000, false, '{}', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
      VALUES ('amazon_settlement', 1, 9000001, 'sending', '2026-11-03', 120000, false, '{}', 1)$$,
  '同じ入金のまとまりから取引を2つ作る');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.freee_settings WHERE key = 'amazon_sales_account'), 'Amazon の売上の科目を選べる');
RESET ROLE;

