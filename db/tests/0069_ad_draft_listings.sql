-- ---------- 1つのキャンペーンに複数の出品（0069_ad_draft_listings） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
SELECT 'sp', 'auto', 'スキーマ 複数SKU', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1);
INSERT INTO core.ad_draft_listings (draft_id, listing_id, position)
SELECT d.id, l.id, row_number() OVER (ORDER BY l.id) - 1 FROM core.ad_campaign_drafts d, (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 2) l WHERE d.name = 'スキーマ 複数SKU';
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.ad_draft_listings x JOIN core.ad_campaign_drafts d ON d.id = x.draft_id WHERE d.name = 'スキーマ 複数SKU'), '下書きに出品を複数入れられる');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '4' WHERE name = 'スキーマ 複数SKU';
UPDATE core.ad_draft_listings SET ad_id = '41' WHERE position = 0 AND draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_draft_listings WHERE draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU') AND position = 1$$, '作り始めた広告の出品を外す');
SELECT pg_temp.expect_error($$UPDATE core.ad_draft_listings SET ad_id = '42' WHERE position = 0 AND draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU')$$, '作れた広告の ID を変える');
RESET app.actor_kind;
RESET ROLE;

