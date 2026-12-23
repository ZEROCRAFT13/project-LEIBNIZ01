-- ---------- 読めなかったショップのメールの読み取り（0048_order_mail_ai_read） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail, shop)
SELECT '18c2f0a1b2c3d4f9', id, 'error', '読めない', 'ソフマップ' FROM core.gmail_connections;
SELECT pg_temp.check((SELECT id IS NOT NULL FROM core.gmail_messages WHERE message_id = '18c2f0a1b2c3d4f9'), 'メールの記録に番号が付く（アプリの役割でも入れられる）');
SELECT pg_temp.check((SELECT count(*) = count(id) FROM core.gmail_messages), '前からある記録にも番号が付いている');
-- 0090 から、決まったショップ以外のメールも AI が読むので、ショップの名前は空でなければよい
SELECT pg_temp.expect_error(
  $$UPDATE core.gmail_messages SET shop = '  ' WHERE message_id = '18c2f0a1b2c3d4f9'$$,
  'メールのショップを空白にする');
RESET ROLE;

