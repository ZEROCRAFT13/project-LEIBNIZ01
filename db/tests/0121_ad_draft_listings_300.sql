-- ---------- 1つの広告に入れられる出品を300件に（0121_ad_draft_listings_300） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
SELECT 'sp', 'auto', 'スキーマ 300件', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1);
INSERT INTO core.ad_draft_listings (draft_id, listing_id, position)
SELECT d.id, d.listing_id, 299 FROM core.ad_campaign_drafts d WHERE d.name = 'スキーマ 300件';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_draft_listings x JOIN core.ad_campaign_drafts d ON d.id = x.draft_id WHERE d.name = 'スキーマ 300件'), '300件目の出品を入れられる');
SELECT pg_temp.expect_error($$UPDATE core.ad_draft_listings SET position = 300 WHERE draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 300件')$$, '301件目の出品');
RESET app.actor_kind;
RESET ROLE;
