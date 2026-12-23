-- ---------- スマホへの知らせ（0087_push_subscriptions） ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth, label) SELECT id, 'https://push.example.test/schema', repeat('B', 87), repeat('a', 22), 'スキーマ' FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth) SELECT id, 'http://push.example.test/x', repeat('B', 87), repeat('a', 22) FROM core.users ORDER BY id LIMIT 1$$, 'https でない宛先を登録する');
SELECT pg_temp.expect_error($$INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth) SELECT id, 'https://push.example.test/y', 'x', repeat('a', 22) FROM core.users ORDER BY id LIMIT 1$$, '形のちがう鍵を登録する');
DELETE FROM core.push_subscriptions WHERE endpoint = 'https://push.example.test/schema';
SELECT pg_temp.expect_error($$DELETE FROM core.push_deliveries$$, 'アプリが知らせの記録を消す');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) = 2 FROM audit.log WHERE table_name = 'core.push_subscriptions' AND (coalesce(after, before) ->> 'label') = 'スキーマ'), '端末の登録・削除が監査ログに残る');
SELECT pg_temp.check((SELECT bool_and(coalesce(after, before) ?| ARRAY['endpoint', 'p256dh', 'auth'] = false) FROM audit.log WHERE table_name = 'core.push_subscriptions'), '監査ログに宛先と鍵の値を残さない');

