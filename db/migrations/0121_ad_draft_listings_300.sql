-- =====================================================================
-- 0121_ad_draft_listings_300.sql
-- 1つの広告（下書き）に入れられる出品を、50件から300件に増やす（代表の依頼）
--   ・位置は 0 から始まるので 0〜299。件数の確認は app/src/lib/amazon-ads/create-calc.ts の LIMITS.listingsMax
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_draft_listings DROP CONSTRAINT ad_draft_listings_position_check;
ALTER TABLE core.ad_draft_listings ADD CONSTRAINT ad_draft_listings_position_check CHECK (position BETWEEN 0 AND 299);

COMMIT;
