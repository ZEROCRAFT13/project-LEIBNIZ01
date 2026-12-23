-- ---------- 広告の変更案（0060_ad_change_proposals） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason)
VALUES ('budget', 'sp', '99000001', 1000, 1200, 'テストの案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sp', '99000001', 1000, 1300, '2つ目')$$,
  '同じキャンペーンの予算の案が2つ');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sd', '99000001', 1000, 1000, '同じ額')$$,
  '予算が変わらない案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason) VALUES ('keyword_add', 'sp', '99000001', 'キーワードなし')$$,
  'キーワードのないキーワード追加の案');
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'applied', applied_at = now() WHERE campaign_id = '99000001'$$,
  'だれが決めたかなしに反映済み');
UPDATE core.ad_change_proposals SET status = 'rejected', decided_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), decided_at = now() WHERE campaign_id = '99000001';
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'proposed', decided_by = NULL, decided_at = NULL WHERE campaign_id = '99000001'$$,
  '見送った案を戻す');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_change_proposals WHERE campaign_id = '99000001'$$, '変更案を消す');
SELECT pg_temp.check((SELECT value = '80'::jsonb FROM core.settings WHERE key = 'ads_target_acos_ratio_pct'), '目標 ACOS の割合は最初 80%');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) >= 2 FROM audit.log WHERE table_name = 'core.ad_change_proposals'), '変更案は監査ログに残る');

