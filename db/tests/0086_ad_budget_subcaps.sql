-- ---------- 広告の1日の上限の内訳：PC・小物（0086_ad_budget_subcaps） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'pc', 3000, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が PC の上限を決める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'parts', 1000, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT daily_cap = 1000 FROM core.ad_budget_subcaps WHERE grp = 'parts'), '人が小物の上限を決められる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'other', 1000, id FROM core.users ORDER BY id LIMIT 1$$, 'PC・小物以外のまとまりを作る');
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_subcaps SET daily_cap = 50$$, '内訳の上限を100円未満にする');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_subcaps$$, '内訳の上限を消す');
SET app.actor_kind = 'ai';
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_subcaps SET daily_cap = 5000$$, 'AI が内訳の上限を上げる');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) > 0 FROM audit.log WHERE table_name = 'core.ad_budget_subcaps'), '内訳の上限の変更が監査ログに残る');
ALTER TABLE core.ad_budget_subcaps DISABLE TRIGGER ad_budget_subcaps_guard;
DELETE FROM core.ad_budget_subcaps;
ALTER TABLE core.ad_budget_subcaps ENABLE TRIGGER ad_budget_subcaps_guard;

