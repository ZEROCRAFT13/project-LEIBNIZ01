-- ---------- freee との接続（0027_freee_connection） ----------
SET ROLE zb_app;
BEGIN;
SET LOCAL app.actor_kind = 'user';
INSERT INTO core.freee_connections (company_id, company_name, connected_by)
  SELECT 1234567, 'テスト事業所', id FROM core.users WHERE email = 'owner@example.jp';
INSERT INTO auth.freee_tokens (connection_id, refresh_token_enc)
  SELECT id, 'v1:AAAA_bb-cc' FROM core.freee_connections WHERE company_id = 1234567;
COMMIT;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_connections (company_id, company_name, connected_by)
      SELECT 7654321, '二つめ', id FROM core.users WHERE email = 'owner@example.jp'$$,
  'freee の接続を2つ同時に持つ');
SELECT pg_temp.expect_error(
  $$UPDATE auth.freee_tokens SET refresh_token_enc = 'plain-token'$$, '暗号化していないトークンを入れる');
SELECT pg_temp.expect_error(
  $$UPDATE core.freee_connections SET status = 'disconnected' WHERE company_id = 1234567$$, '解除した時刻なしで解除にする');
UPDATE core.freee_connections SET status = 'disconnected', disconnected_at = now() WHERE company_id = 1234567;
INSERT INTO core.freee_connections (company_id, company_name, connected_by)
  SELECT 7654321, 'つなぎ直し', id FROM core.users WHERE email = 'owner@example.jp';
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.freee_connections WHERE status <> 'disconnected'), '解除したあとは新しくつなげる');
SELECT pg_temp.check(
  (SELECT bool_and(before IS NULL AND after IS NULL) FROM audit.log WHERE table_name = 'auth.freee_tokens'),
  'freee のトークンは監査ログに値を残さない');

