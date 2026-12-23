-- ---------- 受信箱の返信（0066_inbox_reply_send） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id) VALUES ('gmail', 'support@example.jp', 'schematest-reply');
INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
SELECT id, 'in', 'customer', 'received', 'schemareplyin01' FROM core.conversations WHERE external_thread_id = 'schematest-reply';
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x00'::bytea FROM core.messages WHERE external_message_id = 'schemareplyin01';
INSERT INTO core.messages (conversation_id, direction, author_kind, status)
SELECT id, 'out', 'staff', 'draft' FROM core.conversations WHERE external_thread_id = 'schematest-reply';
INSERT INTO pii.message_bodies (message_id, body_enc)
SELECT m.id, '\x01'::bytea FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.direction = 'out';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.status = 'draft'), '返信の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.messages (conversation_id, direction, author_kind, status)
  SELECT id, 'out', 'staff', 'draft' FROM core.conversations WHERE external_thread_id = 'schematest-reply'$$, '1つの会話に書きかけの返信を2つ');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'approved'
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '承認した人なしに承認済み');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'sent', approved_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), approved_at = now()
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '送った時刻なしに送信済み');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'discarded' WHERE external_message_id = 'schemareplyin01'$$, '届いたメッセージを変える');
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x02' WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'schemareplyin01')$$, '届いたメッセージの本文を変える');
UPDATE core.messages SET status = 'sent', approved_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), approved_at = now(), sent_at = now(),
       rfc822_message_id = '<schema.test.1@example.jp>'
 WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply');
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x03'
  WHERE message_id = (SELECT m.id FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.direction = 'out')$$, '送った返信の本文を変える');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'discarded'
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '送った返信を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.messages WHERE external_message_id = 'schemareplyin01'$$, 'メッセージを消す');
RESET app.actor_kind;
RESET ROLE;

