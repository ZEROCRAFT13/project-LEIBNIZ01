-- ---------- SB の下書き（0064_ad_drafts_sb） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
SELECT 'sb', 'manual', 'スキーマ SB', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"ゲーミングpc","matchType":"EXACT","bid":null}]',
       'video', 'ENTITYTEST1', 'テストブランド', 'amzn1.assetlibrary.asset1.test', 'version_v1', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SB'), 'SB 動画の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'video', 'E1', 'B', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '動画のない SB');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, 'video', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'キーワードのない SB');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'brand_video', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ロゴ・見出し・ストアのないブランド動画');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, logo_asset_id, logo_asset_version, headline, landing_url, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'brand_video', 'E1', 'B', 'a1', 'v1', 'l1', 'v1', '見出し', 'https://example.com/stores/x', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ストアの URL が Amazon でない');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, brand_name, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, 'B', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SB のブランド');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '2' WHERE name = 'スキーマ SB';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET video_asset_id = 'other' WHERE name = 'スキーマ SB'$$, '作り始めた SB の動画を変える');
RESET app.actor_kind;
RESET ROLE;

