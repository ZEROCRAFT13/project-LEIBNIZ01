-- ---------- 仕入れの明細の「自社用」の印（0051_purchase_line_internal） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_line_internal (purchase_line_id, purpose, expense_category_id, asset_id, location, created_by)
    SELECT (SELECT min(id) FROM core.purchase_lines), '用途', (SELECT min(id) FROM core.expense_categories), NULL, NULL,
           (SELECT id FROM core.users WHERE email = 'owner@example.jp')$$,
  '自社用の印に行き先（機器か置き場所）がない');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_line_internal (purchase_line_id, purpose, expense_category_id, location, created_by)
    SELECT (SELECT min(id) FROM core.purchase_lines), '', (SELECT min(id) FROM core.expense_categories), '棚A',
           (SELECT id FROM core.users WHERE email = 'owner@example.jp')$$,
  '自社用の印に用途がない');
RESET ROLE;

