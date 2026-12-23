-- ---------- freee への記帳（0035_freee_purchase_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
SELECT 'purchase', id, 9000001, 'sending', ordered_on, total_amount, true, '{}', 1 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
      SELECT 'purchase', id, 9000001, 'sending', ordered_on, total_amount, true, '{}', 1 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH'$$,
  '同じ仕入れから取引を2つ作る');
SELECT pg_temp.expect_error(
  $$UPDATE core.freee_deals SET status = 'registered' WHERE source_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MATCH')$$,
  'freee の取引の番号なしで登録済みにする');
UPDATE core.freee_deals SET status = 'registered', freee_deal_id = 777001, registered_at = now()
 WHERE source_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MATCH');
SELECT pg_temp.expect_error($$DELETE FROM core.freee_deals WHERE freee_deal_id = 777001$$, '登録した取引の記録を消す');
SELECT pg_temp.expect_error($$UPDATE core.freee_deals SET amount = 1 WHERE freee_deal_id = 777001$$, '登録した取引の記録を変える');
INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'purchase_account_item', 101, '仕入高');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'favorite', 1, 'x')$$, '決めていない設定');
RESET ROLE;

