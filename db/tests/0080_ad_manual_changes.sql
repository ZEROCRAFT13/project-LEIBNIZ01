-- ---------- 代表の広告の変更（0080_ad_manual_changes） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ('8080808080', 'sp', 'スキーマ 代表の変更', 'ENABLED', 1000) ON CONFLICT DO NOTHING;
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, new_name, reason, origin, status, decided_by, decided_at, applied_at)
SELECT 'rename', 'sp', '8080808080', '新しい名前', '代表が画面で名前を変えた', 'manual', 'applied', id, now(), now() FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_change_proposals WHERE campaign_id = '8080808080' AND kind = 'rename'), '代表の名前の変更を残せる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status) VALUES ('archive', 'sp', '8080808080', 'x', 'manual', 'proposed')$$, '代表の変更を案のままにする');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason) VALUES ('archive', 'sp', '8080808080', 'x')$$, 'プログラムが削除の案を作る');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status, decided_by, decided_at, applied_at)
  SELECT 'rename', 'sp', '8080808080', 'x', 'manual', 'applied', id, now(), now() FROM core.users ORDER BY id LIMIT 1$$, '新しい名前のない名前の変更');
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status, decided_by, decided_at, error)
SELECT 'archive', 'sp', '8080808080', '代表が画面で削除した', 'manual', 'failed', id, now(), 'テスト' FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'applied', applied_at = now() WHERE campaign_id = '8080808080' AND kind = 'archive'$$, '代表の変更の記録を書き換える');
RESET app.actor_kind;
RESET ROLE;

