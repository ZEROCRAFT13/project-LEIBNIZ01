-- ---------- 個人情報の窓口（0056_pii_window） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id, reply_due_at)
VALUES ('gmail', 'support@', 'pii-window-thread', now() + interval '24 hours');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.conversations (channel, external_thread_id, subject) VALUES ('gmail', 'pii-window-2', '件名')$$,
  '会話の件名を core に平文で置く');
INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash)
SELECT id, '\x01'::bytea, '\x02'::bytea, '\x03'::bytea FROM core.conversations WHERE external_thread_id = 'pii-window-thread';
INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
SELECT id, 'in', 'customer', 'received', 'pii-window-msg' FROM core.conversations WHERE external_thread_id = 'pii-window-thread';
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x04'::bytea FROM core.messages WHERE external_message_id = 'pii-window-msg';
SELECT pg_temp.check((SELECT count(*) = 1 FROM pii.conversation_headers h JOIN core.conversations c ON c.id = h.conversation_id
  WHERE c.external_thread_id = 'pii-window-thread'), '個人情報の窓口は会話・件名・本文を入れられる');
SELECT pg_temp.expect_error($$DELETE FROM core.messages WHERE external_message_id = 'pii-window-msg'$$, '個人情報の窓口がメッセージを消す');
SELECT pg_temp.expect_error($$UPDATE core.units SET status = status$$, '個人情報の窓口が業務データ（個体）を書き換える');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT * FROM pii.conversation_headers$$, 'アプリ本体が会話の件名・相手を読む');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.conversations WHERE external_thread_id = 'pii-window-thread'),
  'アプリ本体は会話（件名なし）を読める');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(after IS NULL AND before IS NULL AND 'subject_enc' = ANY (changed_columns))
     FROM audit.log WHERE table_name = 'pii.conversation_headers'),
  '件名・相手は監査ログに列名だけ残す（値は残さない）');

