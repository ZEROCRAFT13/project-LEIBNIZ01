-- ---------- 製品シリアル（0095_product_serial） ----------
SELECT pg_temp.check(
  (SELECT count(*) > 1 AND bool_and(product_serial ~ '^[2-9A-HJ-NP-Z]{12}$') AND count(DISTINCT product_serial) = count(*) FROM core.units),
  'どの個体にも、ちがう製品シリアル（12文字）が付く');
SELECT pg_temp.check(
  (SELECT count(DISTINCT s) = 1000 AND bool_and(s ~ '^[2-9A-HJ-NP-Z]{12}$') FROM (SELECT core.new_product_serial() AS s FROM generate_series(1, 1000)) x),
  '製品シリアルを続けて作っても重ならず、読みまちがえやすい文字が入らない');
SET ROLE zb_app;
SELECT pg_temp.check((SELECT length(core.new_product_serial()) = 12), 'アプリの利用者でも、個体を作るときに番号を付けられる');
SELECT pg_temp.expect_error($$UPDATE core.units SET product_serial = 'ABCD0123WXYZ' WHERE id = 1$$, '0・1 の入った製品シリアル');
SELECT pg_temp.expect_error($$UPDATE core.units SET product_serial = (SELECT product_serial FROM core.units WHERE id = 2) WHERE id = 1$$, 'ほかの個体と同じ製品シリアル');
SELECT pg_temp.check((SELECT label_printed_serial IS NULL FROM core.units WHERE id = 1), '製品シリアル入りのシールは、まだ刷っていない');
RESET ROLE;
