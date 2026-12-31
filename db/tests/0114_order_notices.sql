-- ---------- 注文のお知らせ（0114_order_notices） ----------
SET ROLE zb_app;
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('direct', 'LX-1141', now(), 1);
CREATE TEMP VIEW nt AS SELECT id FROM core.orders WHERE external_order_no = 'LX-1141';
SELECT pg_temp.expect_error($$INSERT INTO core.order_notices (order_id, body, posted_by) SELECT id, '  ', 1 FROM nt$$, '空のお知らせ');
INSERT INTO core.order_notices (order_id, body, posted_by) SELECT id, '部品の入荷が遅れています', 1 FROM nt;
SELECT pg_temp.expect_error($$INSERT INTO core.order_notices (order_id, body, posted_by) SELECT id, 'もう1つ', 1 FROM nt$$, '終わっていないお知らせを2つ出す');
SELECT pg_temp.expect_error($$UPDATE core.order_notices SET body = '書き換え' WHERE order_id = (SELECT id FROM nt)$$, '出したお知らせの書き換え');
SELECT pg_temp.expect_error($$UPDATE core.order_notices SET resolved_at = now() WHERE order_id = (SELECT id FROM nt)$$, '終わりにした人のない記録');
UPDATE core.order_notices SET resolved_at = now(), resolved_by = 1 WHERE order_id = (SELECT id FROM nt);
INSERT INTO core.order_notices (order_id, body, posted_by) SELECT id, '出し直し', 1 FROM nt;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.order_notices WHERE order_id = (SELECT id FROM nt)), '終わりにしたら、次のお知らせを出せる');
RESET ROLE;
