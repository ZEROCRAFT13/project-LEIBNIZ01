-- ---------- 新しい広告の下書き（0062_ad_campaign_drafts） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
SELECT 'sp', 'auto', 'スキーマ テスト', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ テスト'), '広告の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'キーワードのない SP マニュアル');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 99, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '予算が100円未満');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, '[{"keyword":"a","matchType":"EXACT","bid":null}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートにキーワード');
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET status = 'created', decided_by = created_by, decided_at = now() WHERE name = 'スキーマ テスト'$$,
  'キャンペーンなどの ID なしに作成済み');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_campaign_drafts WHERE name = 'スキーマ テスト'$$, '広告の下書きを消す');
UPDATE core.ad_campaign_drafts SET status = 'discarded', decided_by = created_by, decided_at = now() WHERE name = 'スキーマ テスト';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET name = '変える' WHERE name = 'スキーマ テスト'$$, '破棄した下書きを変える');
RESET app.actor_kind;
RESET ROLE;

