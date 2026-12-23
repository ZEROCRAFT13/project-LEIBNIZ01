-- ---------- Gmail から仕入れの下書き（0039_gmail_purchase_import） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_connections (email, connected_by) VALUES ('shiire@example.jp', 1);
SELECT pg_temp.expect_error($$INSERT INTO core.gmail_connections (email, connected_by) VALUES ('other@example.jp', 1)$$, 'Gmail を2つつなぐ');
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.gmail_tokens (connection_id, refresh_token_enc) SELECT id, '1//plain-token' FROM core.gmail_connections$$,
  'リフレッシュトークンを暗号化せずに入れる');
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail) SELECT '18c2f0a1b2c3d4e5', id, 'not_order', '注文確認メールではない' FROM core.gmail_connections;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.gmail_messages (message_id, connection_id, result) SELECT '18c2f0a1b2c3d4e5', id, 'not_order' FROM core.gmail_connections$$,
  '同じメールを二度記録する');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.gmail_messages (message_id, connection_id, result) SELECT '18c2f0a1b2c3d4e6', id, 'draft' FROM core.gmail_connections$$,
  '下書きを作ったのに下書きの番号がない');
RESET ROLE;

