-- ---------- 広告の中身（0059_ad_structure） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state) VALUES ('99000001', 'sp', 'スキーマ テスト', 'ENABLED');
INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('99100001', '99000001', 'sp', 'グループ', 'ENABLED', 50);
INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('99200001', '99100001', '99000001', 'sp', 'ENABLED', '{B0TESTAAA1}');
INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, expression, state, bid)
VALUES ('99300001', '99000001', '99100001', 'sp', 'ad_group', 'keyword', 'ゲーミングpc', 'ENABLED', 60);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_targets (target_id, campaign_id, ad_product, level, target_type, expression, state) VALUES ('99300002', '99000001', 'sp', 'ad_group', 'keyword', 'x', 'ENABLED')$$,
  '広告グループのターゲットに広告グループがない');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_targets (target_id, campaign_id, ad_product, level, target_type, expression, state, bid) VALUES ('99300003', '99000001', 'sp', 'campaign', 'keyword', 'x', 'ENABLED', -1)$$,
  '入札額がマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state) VALUES ('99100002', '99000099', 'sp', 'x', 'ENABLED')$$,
  '写していないキャンペーンの広告グループ');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state) VALUES ('99200002', '99100001', '99000001', 'sp', 'enabled')$$,
  '状態が大文字でない');
RESET app.actor_kind;
RESET ROLE;

