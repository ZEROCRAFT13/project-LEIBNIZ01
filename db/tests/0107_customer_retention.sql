
-- ---------- 個人情報の保管期間（0107_customer_retention） ----------
SELECT pg_temp.check((SELECT value = '12' FROM core.settings WHERE key = 'customer_retention_months'), '保管期間の初めの値');
SET ROLE zb_pii;
SET app.actor_kind = 'system';
WITH m AS (INSERT INTO core.messages (conversation_id, direction, author_kind, status) SELECT id, 'in', 'customer', 'received' FROM core.conversations WHERE external_thread_id = 'page:test' RETURNING id)
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x01' FROM m;
SELECT pg_temp.expect_error($$DELETE FROM pii.message_bodies WHERE message_id IN (SELECT m.id FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'page:test')$$, '個人情報を消していないお客様の本文を消す');
UPDATE core.customers SET erased_at = now() WHERE id = (SELECT customer_id FROM core.conversations WHERE external_thread_id = 'page:test');
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x02' WHERE message_id IN (SELECT m.id FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'page:test')$$, '消したお客様でも、本文を書き換える');
DELETE FROM pii.message_bodies WHERE message_id IN (SELECT m.id FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'page:test');
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM pii.message_bodies b JOIN core.messages m ON m.id = b.message_id JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'page:test'), '個人情報を消したお客様の本文は消せる');
SELECT pg_temp.expect_error($$UPDATE core.customers SET erased_at = NULL WHERE erased_at IS NOT NULL$$, '個人情報を消した記録を取り消す');
SELECT pg_temp.expect_error($$DELETE FROM pii.message_bodies WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'schemareplyin01')$$, 'メールの本文を消す');
RESET app.actor_kind;
RESET ROLE;
