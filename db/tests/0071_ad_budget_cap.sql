-- ---------- 広告の1日の上限（0071_ad_budget_cap） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_cap (daily_cap, set_by) SELECT 3000, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が広告の上限を決める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_budget_cap (daily_cap, set_by) SELECT 3000, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT daily_cap = 3000 FROM core.ad_budget_cap), '人が広告の上限を決められる');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_cap$$, '広告の上限を消す');
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_cap SET daily_cap = 50$$, '広告の上限を100円未満にする');
SET app.actor_kind = 'ai';
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_cap SET daily_cap = 5000$$, 'AI が広告の上限を上げる');
RESET app.actor_kind;
RESET ROLE;
-- 消すのは、アプリ本体でなくても（トリガーで）止まる
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_cap$$, '管理者でも広告の上限を消す');
-- テストのあと、上限はない状態に戻す（アプリのテストに残さない）
ALTER TABLE core.ad_budget_cap DISABLE TRIGGER ad_budget_cap_guard;
DELETE FROM core.ad_budget_cap;
ALTER TABLE core.ad_budget_cap ENABLE TRIGGER ad_budget_cap_guard;

