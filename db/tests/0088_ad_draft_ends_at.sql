-- ---------- セール専用のキャンペーンの終わる日時（0088_ad_draft_ends_at） ----------
SELECT pg_temp.check((SELECT count(*) = 1 FROM pg_constraint WHERE conname = 'ad_campaign_drafts_ends_sp'), '終わる日時は SP の下書きだけ（制約がある）');
SET ROLE zb_app;
SET app.actor_kind = 'user';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by, ends_at)
  SELECT 'sp', 'auto', 'スキーマ セール専用', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 30, '[]', u.id, now() + interval '3 days' FROM core.users u ORDER BY u.id LIMIT 1;
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), decided_at = now() WHERE name = 'スキーマ セール専用';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET ends_at = now() + interval '9 days' WHERE name = 'スキーマ セール専用'$$, '作り始めた下書きの終わる日時を変える');
UPDATE core.ad_campaign_drafts SET status = 'discarded' WHERE name = 'スキーマ セール専用';
RESET app.actor_kind;
RESET ROLE;

