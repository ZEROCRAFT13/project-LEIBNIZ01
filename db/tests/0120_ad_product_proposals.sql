-- ---------- 商品を足す・除外する案（0120_ad_product_proposals） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ('1201201200', 'sp', 'スキーマ 商品の案', 'ENABLED', 1000) ON CONFLICT DO NOTHING;
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, keyword, match_type, proposed_value, reason) VALUES
  ('product_add', 'sp', '1201201200', '12012', 'B0ZZRIVAL1', 'PRODUCT_EXACT', 40, 'x'), ('product_negative', 'sp', '1201201200', '12012', 'B0ZZRIVAL1', 'PRODUCT_EXACT', NULL, 'x');
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.ad_change_proposals WHERE campaign_id = '1201201200'), '商品を足す案・除外する案を残せる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, keyword, proposed_value, reason) VALUES ('product_add', 'sp', '1201201200', '12012', 'テスト競合社', 40, 'x')$$, 'ASIN でない商品を足す案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, keyword, reason) VALUES ('product_add', 'sp', '1201201200', '12012', 'B0ZZRIVAL2', 'x')$$, '入札のない、商品を足す案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, keyword, reason) VALUES ('product_negative', 'sp', '1201201200', 'B0ZZRIVAL2', 'x')$$, '広告グループのない除外の案');
RESET app.actor_kind;
RESET ROLE;
