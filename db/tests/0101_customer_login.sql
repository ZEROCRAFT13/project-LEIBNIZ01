-- ---------- お客様の本人確認（0101_customer_login） ----------
BEGIN;
SET LOCAL ROLE zb_pii;
SET LOCAL app.actor_kind = 'system';
INSERT INTO core.customers (is_corporate) VALUES (false);
INSERT INTO pii.customer_codes (email_hash, unit_id, code_hash, expires_at)
VALUES (decode(repeat('a1', 32), 'hex'), (SELECT min(id) FROM core.units), decode(repeat('b2', 32), 'hex'), now() + interval '10 minutes');
INSERT INTO pii.customer_sessions (token_hash, customer_id, expires_at)
VALUES (decode(repeat('c3', 32), 'hex'), (SELECT max(id) FROM core.customers), now() + interval '30 days');
SELECT pg_temp.check((SELECT attempts = 0 AND used_at IS NULL FROM pii.customer_codes WHERE code_hash = decode(repeat('b2', 32), 'hex')), '個人情報の窓口は、確認コードとお客様のログインを作れる');
SELECT pg_temp.expect_error($$UPDATE pii.customer_codes SET attempts = 6$$, '確認コードの6回目の入力');
SELECT pg_temp.expect_error($$INSERT INTO pii.customer_codes (email_hash, unit_id, code_hash, expires_at) VALUES (decode('a1', 'hex'), 1, decode('b2', 'hex'), now() + interval '1 minute')$$, 'ハッシュでない確認コード');
SELECT pg_temp.expect_error($$INSERT INTO pii.customer_sessions (token_hash, customer_id, expires_at) VALUES (decode(repeat('c3', 32), 'hex'), (SELECT max(id) FROM core.customers), now() + interval '1 day')$$, '同じ鍵のログインを2つ作る');
SET LOCAL ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT 1 FROM pii.customer_codes$$, 'アプリ本体が確認コードを読む');
SELECT pg_temp.expect_error($$SELECT 1 FROM pii.customer_sessions$$, 'アプリ本体がお客様のログインを読む');
ROLLBACK;
