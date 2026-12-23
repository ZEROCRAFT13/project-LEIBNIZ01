-- ---------- SD の下書き（0063_ad_drafts_sd） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, created_by)
SELECT 'sd', 'manual', 'スキーマ SD', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00030', '[{"kind":"views_exact","lookback":30}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SD'), 'SD の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sd_targets, created_by)
  SELECT 'sd', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"kind":"views_exact"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '狙い方のない SD');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, created_by)
  SELECT 'sd', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ターゲットのない SD');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SD の狙い方');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '1' WHERE name = 'スキーマ SD';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sd_targets = '[{"kind":"views_similar","lookback":30}]' WHERE name = 'スキーマ SD'$$, '作り始めた SD のターゲットを変える');
RESET app.actor_kind;
RESET ROLE;

