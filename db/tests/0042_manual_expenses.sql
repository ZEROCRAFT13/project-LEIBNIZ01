-- ---------- 手入力の経費（0042_manual_expenses） ----------
SET ROLE zb_app;
INSERT INTO core.manual_expenses (spent_on, category_id, amount, memo, created_by)
SELECT '2026-12-05', id, 50000, '外注A', (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.expense_categories WHERE name = '外注費';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.manual_expenses), '手入力の経費を入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.manual_expenses (spent_on, category_id, amount, created_by)
    SELECT '2026-12-05', id, 0, (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.expense_categories WHERE name = '雑費'$$,
  '0円の経費');
SELECT pg_temp.expect_error(
  $$UPDATE core.manual_expenses SET amount = 1$$,
  '手入力の経費を書き換える（消して入れ直す）');
DELETE FROM core.manual_expenses WHERE memo = '外注A';
RESET ROLE;

