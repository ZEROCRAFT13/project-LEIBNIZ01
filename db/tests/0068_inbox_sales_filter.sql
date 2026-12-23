-- ---------- 営業メールの除外（0068_inbox_sales_filter） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id, status, spam_reason, spam_source)
VALUES ('gmail', 'info@example.jp', 'schematest-sales', 'spam', 'ルール：配信停止の案内があるメール', 'rule');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.conversations WHERE external_thread_id = 'schematest-sales'), 'ルールで除外した会話を作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, status, spam_reason) VALUES ('gmail', 'schematest-sales2', 'spam', '理由')$$, 'だれが決めたかのない迷惑メール');
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, spam_source) VALUES ('gmail', 'schematest-sales3', 'ai')$$, '受信箱の会話に除外の出どころ');
SELECT pg_temp.expect_error($$UPDATE core.conversations SET spam_reason = repeat('あ', 61) WHERE external_thread_id = 'schematest-sales'$$, '長すぎる除外の理由（文面を入れない）');
INSERT INTO pii.inbox_senders (counterpart_hash, verdict) VALUES (decode(repeat('ab', 32), 'hex'), 'allow');
SELECT pg_temp.check((SELECT count(*) = 1 FROM pii.inbox_senders WHERE verdict = 'allow'), '送り主を覚えられる');
SELECT pg_temp.expect_error($$INSERT INTO pii.inbox_senders (counterpart_hash, verdict) VALUES (decode('ab', 'hex'), 'block')$$, '形のちがう送り主のハッシュ');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT count(*) FROM pii.inbox_senders$$, 'アプリ本体が送り主の記録を読む');
RESET ROLE;

