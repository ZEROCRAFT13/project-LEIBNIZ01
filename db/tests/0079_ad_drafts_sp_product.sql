-- ---------- SP の商品ターゲティングの下書き（0079_ad_drafts_sp_product） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sp_targets, created_by)
SELECT 'sp', 'product', 'スキーマ SP商品', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40,
  '[{"type":"asin","id":"B0ZZSCHEMA","matchType":"PRODUCT_EXACT","source":"manual","bid":null}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SP商品'), 'SP 商品ターゲティングの下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'product', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '狙う先のない SP 商品ターゲティング');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sp_targets, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"type":"category","id":"1"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートに商品ターゲティングの狙う先');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, sp_targets, created_by)
  SELECT 'sd', 'product', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', '[{"kind":"similar_product"}]', '[{"type":"category","id":"1"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SD に SP の商品ターゲティング');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '2' WHERE name = 'スキーマ SP商品';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sp_targets = '[{"type":"category","id":"9"}]' WHERE name = 'スキーマ SP商品'$$, '作り始めた SP 商品ターゲティングの狙う先を変える');
RESET app.actor_kind;
RESET ROLE;

