-- ---------- LINE の受信箱（0118_line_inbox） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
WITH cv AS (INSERT INTO core.conversations (channel, external_thread_id) VALUES ('line', 'line:test'), ('gmail', 'unsent-test') RETURNING id, channel),
     m AS (INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
           SELECT id, 'in', 'customer', 'received', channel || ':unsent-test' FROM cv RETURNING id)
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x01' FROM m;
SELECT pg_temp.expect_error($$DELETE FROM pii.message_bodies WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'line:unsent-test')$$, '取り消していない LINE の本文を消す');
SELECT pg_temp.expect_error($$UPDATE core.messages SET unsent_at = now() WHERE external_message_id = 'gmail:unsent-test'$$, 'LINE でないメッセージの取り消し');
UPDATE core.messages SET unsent_at = now() WHERE external_message_id = 'line:unsent-test';
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x02' WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'line:unsent-test')$$, '取り消したメッセージの本文を書き換える');
DELETE FROM pii.message_bodies WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'line:unsent-test');
SELECT pg_temp.check((SELECT count(*) = 0 FROM pii.message_bodies WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'line:unsent-test')), '取り消した LINE の本文は消せる');
SELECT pg_temp.expect_error($$UPDATE core.messages SET unsent_at = NULL WHERE external_message_id = 'line:unsent-test'$$, '取り消しを戻す');
RESET app.actor_kind;
RESET ROLE;
