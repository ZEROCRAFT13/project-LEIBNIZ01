-- ---------- SB のコレクション・ストアスポットライト（0065_ad_drafts_sb_more） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
SELECT 'sb', 'manual', 'スキーマ SBコレクション', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"pc","matchType":"EXACT","bid":null}]',
       'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002","B0TEST0003"]', 'ASIN_LIST', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SBコレクション'), 'SB コレクションの下書きを作れる（動画なし）');
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, logo_asset_id, logo_asset_version, headline, landing_url, sb_cards, created_by)
SELECT 'sb', 'manual', 'スキーマ SBスポットライト', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"pc","matchType":"EXACT","bid":null}]',
       'spotlight', 'E1', 'B', 'l1', 'v1', '見出し', 'https://www.amazon.co.jp/stores/page/A',
       '[{"asin":"B0TEST0001","headline":"a","url":"https://www.amazon.co.jp/stores/page/B"},{"asin":"B0TEST0002","headline":"b","url":"https://www.amazon.co.jp/stores/page/C"},{"asin":"B0TEST0003","headline":"c","url":"https://www.amazon.co.jp/stores/page/D"}]',
       (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SBスポットライト'), 'SB ストアスポットライトの下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002"]', 'ASIN_LIST', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ASIN が3件未満のコレクション');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002","B0TEST0003"]', 'STORE', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ストア行きなのに URL のないコレクション');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, logo_asset_id, logo_asset_version, headline, landing_url, sb_cards, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'spotlight', 'E1', 'B', 'l1', 'v1', 'h', 'https://www.amazon.co.jp/stores/page/A', '[{"asin":"B0TEST0001","headline":"a","url":"u"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'カードが3つないストアスポットライト');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_auto', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'コレクションに動画');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sb_asins, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '["B0TEST0001"]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SB の ASIN');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '3' WHERE name = 'スキーマ SBコレクション';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sb_asins = '["B0TEST0001","B0TEST0002","B0TEST0009"]' WHERE name = 'スキーマ SBコレクション'$$, '作り始めた SB の ASIN を変える');
RESET app.actor_kind;
RESET ROLE;

