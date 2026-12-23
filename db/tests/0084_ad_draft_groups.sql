-- ---------- 1つのキャンペーンに広告グループを複数（0084_ad_draft_groups） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, extra_groups, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"key":"g1","name":"x","listingIds":[],"keywords":[]}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートに追加の広告グループ');
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, extra_groups, created_by)
  SELECT 'sp', 'manual', 'スキーマ 複数グループ', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"keyword":"x","matchType":"EXACT","bid":null}]', '[{"key":"g1","name":"x","listingIds":[],"keywords":[]}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '3' WHERE name = 'スキーマ 複数グループ';
UPDATE core.ad_campaign_drafts SET extra_done = '{"g1":{"adGroupId":"4"}}' WHERE name = 'スキーマ 複数グループ';
SELECT pg_temp.check((SELECT extra_done ? 'g1' FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数グループ'), '作り始めても、作れたところまでは残せる');
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET extra_groups = '[]' WHERE name = 'スキーマ 複数グループ'$$, '作り始めた下書きの追加の広告グループを変える');
RESET app.actor_kind;
RESET ROLE;

