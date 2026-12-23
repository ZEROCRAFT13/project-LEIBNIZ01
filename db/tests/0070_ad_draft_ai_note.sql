-- ---------- Claude が考えた下書き（0070_ad_draft_ai_note） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, ai_note, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, '説明', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '呼び出しの記録なしに Claude の説明');
RESET app.actor_kind;
RESET ROLE;

