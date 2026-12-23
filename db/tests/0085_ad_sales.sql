-- ---------- セール（0085_ad_sales） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '1 day', 130, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理がセールを登録する');
SET app.actor_kind = 'user';
INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, budget_add, created_by) SELECT 'スキーマ セール', '{1}', now() + interval '1 day', now() + interval '3 days', 130, 500, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '40 days', 130, id FROM core.users ORDER BY id LIMIT 1$$, 'セールの期間が31日を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '1 day', 250, id FROM core.users ORDER BY id LIMIT 1$$, '入札の倍率が200%を超える');
SELECT pg_temp.expect_error($$UPDATE core.ad_sales SET bid_pct = 150 WHERE name = 'スキーマ セール'$$, 'セールの中身を変える');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$UPDATE core.ad_sales SET status = 'approved', approved_at = now(), approved_by = created_by WHERE name = 'スキーマ セール'$$, '自動の処理がセールを承認する');
SET app.actor_kind = 'user';
UPDATE core.ad_sales SET status = 'approved', approved_at = now(), approved_by = created_by WHERE name = 'スキーマ セール';
SET app.actor_kind = 'system';
UPDATE core.ad_sales SET status = 'active', started_at = now() WHERE name = 'スキーマ セール';
SELECT pg_temp.check((SELECT status = 'active' FROM core.ad_sales WHERE name = 'スキーマ セール'), 'システムはセールの始まりを記録できる');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_sales WHERE name = 'スキーマ セール'$$, 'セールを消す');
RESET app.actor_kind;
RESET ROLE;

