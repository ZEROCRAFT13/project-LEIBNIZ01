-- ---------- 発送・配達のメール（0040_purchase_mail_events） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail) SELECT '18c2f0a1b2c3d4f0', id, 'shipping', '発送の知らせ' FROM core.gmail_connections;
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
  VALUES ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000001', 'shipped', 'yamato', '111122223333', now()),
         ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000001', 'shipped', 'yamato', '111122224444', now());
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
  VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000001', 'delivered', now());
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000002', 'shipped', now())$$,
  '追跡番号のない発送');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000002', 'delivered', 'yamato', '111122225555', now())$$,
  '配達済みに追跡番号を持たせる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000001', 'delivered', now())$$,
  '同じメールの同じ知らせを二度入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '山田太郎', 'delivered', now())$$,
  '注文番号の形でない文字を入れる');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_mail_events SET status = 'applied' WHERE order_no = '249-0000001-0000001'$$,
  '仕入れを決めずに反映済みにする');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4ff', 'amazon', 'Amazon', '249-0000001-0000003', 'delivered', now())$$,
  '読んだ記録のないメールの知らせ');
RESET ROLE;

