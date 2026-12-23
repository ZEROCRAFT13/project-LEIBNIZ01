-- ---------- 広告の自動運用（0072_ad_pacing） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ('99100', 'sp', 'スキーマ 自動運用', 'ENABLED', 1000) ON CONFLICT DO NOTHING;
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'active', 17, 23, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が自動運用のルールを始める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
SELECT 'active', 17, 23, 50, 150, id FROM core.users ORDER BY id LIMIT 1;
INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT id, '99100' FROM core.ad_pacing_rules WHERE status = 'active';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_pacing_rules WHERE status = 'active'), '人が自動運用のルールを始められる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'active', 18, 22, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '動いている自動運用のルールを2つ');
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET max_pct = 300 WHERE status = 'active'$$, '動いている自動運用のルールの上げ幅を変える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'stopped', 23, 17, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '夜の時間帯の終わりが始まりより前');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT id, '99100' FROM core.ad_pacing_rules LIMIT 1$$, '自動の処理が自動運用の対象を足す');
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_at = now(), stopped_by = approved_by$$, '自動の処理が自動運用を止める');
INSERT INTO core.ad_auto_changes (rule_id, campaign_id, hour_jst, usage_pct, multiplier_pct, targets_changed, reason, ok)
SELECT id, '99100', 18, 40, 140, 3, 'スキーマ テスト', true FROM core.ad_pacing_rules WHERE status = 'active';
SELECT pg_temp.expect_error($$UPDATE core.ad_auto_changes SET multiplier_pct = 200$$, '自動の変更の記録を書き換える');
INSERT INTO core.ad_budget_usage (campaign_id, captured_at, usage_pct, budget) VALUES ('99100', now(), 35.5, 1000);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_budget_usage WHERE campaign_id = '99100'), '予算の使い具合を残せる');
SET app.actor_kind = 'user';
UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_at = now(), stopped_by = approved_by WHERE status = 'active';
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET status = 'active', stopped_at = NULL, stopped_by = NULL$$, '止めた自動運用のルールを動かす');
RESET app.actor_kind;
RESET ROLE;

