-- ---------- 受信箱の取り込み（0057_gmail_inbox） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000001', 'skipped', 'shop');
INSERT INTO core.inbox_mails (gmail_id, result, message_id)
SELECT '1c00000000000002', 'imported', id FROM core.messages WHERE external_message_id = 'pii-window-msg';
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000003', 'skipped', '件名つき')$$,
  '取り込まなかった理由に決まっていない言葉');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result) VALUES ('1c00000000000004', 'imported')$$,
  '取り込んだのにメッセージがない');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('not-a-gmail-id', 'skipped', 'shop')$$,
  'Gmail の ID の形でない');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
    SELECT conversation_id, 'in', 'customer', 'received', external_message_id FROM core.messages WHERE external_message_id = 'pii-window-msg'$$,
  '同じメールを2回メッセージにする');
SELECT pg_temp.expect_error($$UPDATE core.inbox_mails SET result = 'skipped'$$, '個人情報の窓口が読んだ記録を書き換える');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.integration_runs (kind, mode) VALUES ('gmail_inbox', 'scheduled');
RESET app.actor_kind;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.inbox_mails WHERE gmail_id LIKE '1c%'), 'アプリ本体は読んだ記録を見られる');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000005', 'skipped', 'shop')$$,
  'アプリ本体が読んだ記録を作る');
RESET ROLE;

