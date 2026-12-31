-- ---------- 自社商品と想定敵の広告（0119_ad_focus） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_rivals (scope, stance, kind, value, updated_by) SELECT 'all', 'target', 'brand', 'テスト社', id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が想定敵を登録する');
SET app.actor_kind = 'user';
SELECT set_config('app.actor_user_id', (SELECT id::text FROM core.users ORDER BY id LIMIT 1), false);
INSERT INTO core.ad_rivals (scope, stance, kind, value, updated_by) SELECT 'all', 'target', 'asin', 'B0ZZRIVAL1', id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$INSERT INTO core.ad_rivals (scope, stance, kind, value, updated_by) SELECT 'all', 'avoid', 'asin', 'B0ZZRIVAL1', id FROM core.users ORDER BY id LIMIT 1$$, '同じ相手を当てると当てないの両方にする');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_rivals (scope, stance, kind, value, updated_by) SELECT 'all', 'target', 'asin', 'テスト社', id FROM core.users ORDER BY id LIMIT 1$$, 'ASIN の形でない相手');
SELECT pg_temp.expect_error($$UPDATE core.ad_rivals SET stance = 'avoid' WHERE value = 'B0ZZRIVAL1'$$, '登録の中身を書き換える');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_rivals WHERE value = 'B0ZZRIVAL1'$$, '登録を消す');
UPDATE core.ad_rivals SET active = false WHERE value = 'B0ZZRIVAL1';
INSERT INTO core.ad_rivals (scope, stance, kind, value, updated_by) SELECT 'all', 'avoid', 'asin', 'B0ZZRIVAL1', id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_rivals WHERE value = 'B0ZZRIVAL1' AND active), '外したあとは入れ直せる');
RESET app.actor_user_id;
RESET app.actor_kind;
RESET ROLE;
