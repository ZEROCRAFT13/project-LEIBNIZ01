-- =====================================================================
-- 広告の変更案に、商品（ASIN）を狙う先に足す案・除外する案を足す（仕様書 F14）
--   ・ASIN は keyword の列に入れる。追加には入札（proposed_value）が要り、除外には付けない
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_change_proposals
  DROP CONSTRAINT ad_change_proposals_kind_check,
  ADD CONSTRAINT ad_change_proposals_kind_check CHECK (kind IN ('budget', 'pause', 'resume', 'bid', 'keyword_add', 'keyword_negative', 'product_add', 'product_negative', 'rename', 'archive')),
  ADD CONSTRAINT ad_change_proposals_product CHECK (
    kind NOT IN ('product_add', 'product_negative')
    OR (ad_product = 'sp' AND ad_group_id IS NOT NULL AND keyword IS NOT NULL AND keyword ~ '^B0[0-9A-Z]{8}$' AND (kind = 'product_add') = (proposed_value IS NOT NULL)));

COMMIT;
