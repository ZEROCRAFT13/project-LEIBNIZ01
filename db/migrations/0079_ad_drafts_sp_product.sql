-- =====================================================================
-- 新しい広告：SP の商品ターゲティング（ASIN・カテゴリを狙うマニュアル。仕様書 F14）
--   ・targeting に 'product' を足す（SP だけ）。キャンペーンはマニュアル（Amazon にターゲットを作らせない）
--   ・狙う先は sp_targets に並べる：
--       [{"type": "asin", "id": "B0…", "matchType": "PRODUCT_EXACT" | "PRODUCT_SIMILAR", "label": "…", "source": "amazon|own|competitor|manual", "bid": 50 または null}
--        {"type": "category", "id": "123…", "label": "カテゴリ名", "source": "…", "bid": null}]
--   ・作れたターゲットは targets_done に残し（0063 の列を使う）、やり直しで二重に作らない
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  DROP CONSTRAINT ad_campaign_drafts_targeting_check,
  ADD CONSTRAINT ad_campaign_drafts_targeting_check CHECK (targeting IN ('auto', 'manual', 'product')),
  ADD COLUMN sp_targets jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sp_targets) = 'array' AND jsonb_array_length(sp_targets) <= 200),
  -- SP マニュアルはキーワードが要る（商品ターゲティングは要らない）。0062 の決まりを置き換える
  DROP CONSTRAINT ad_campaign_drafts_check3,
  ADD CONSTRAINT ad_campaign_drafts_sp_keywords CHECK (ad_product <> 'sp' OR targeting IN ('auto', 'product') OR jsonb_array_length(keywords) >= 1),
  ADD CONSTRAINT ad_campaign_drafts_sp_product CHECK (targeting <> 'product' OR (ad_product = 'sp' AND jsonb_array_length(sp_targets) >= 1)),
  ADD CONSTRAINT ad_campaign_drafts_not_sp_product CHECK (targeting = 'product' OR jsonb_array_length(sp_targets) = 0);

-- 作り始めたら狙う先も変えない（0065 の決まりに sp_targets を足す）
CREATE OR REPLACE FUNCTION core.ad_campaign_drafts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '広告の下書きは消せません（破棄にします）';
  END IF;
  IF OLD.status IN ('created', 'discarded') THEN
    RAISE EXCEPTION '作った・破棄した広告の下書きは変えられません';
  END IF;
  IF OLD.status = 'failed' AND NEW.status NOT IN ('failed', 'created', 'discarded') THEN
    RAISE EXCEPTION '作るのに失敗した下書きは、やり直すか破棄するだけです';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.name, NEW.listing_id, NEW.daily_budget, NEW.default_bid, NEW.keywords, NEW.targeting, NEW.tactic, NEW.sd_targets,
                                NEW.sb_format, NEW.brand_entity_id, NEW.brand_name, NEW.headline, NEW.landing_url,
                                NEW.video_asset_id, NEW.video_asset_version, NEW.logo_asset_id, NEW.logo_asset_version,
                                NEW.sb_asins, NEW.sb_cards, NEW.landing_type, NEW.sp_targets)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets,
                         OLD.sb_format, OLD.brand_entity_id, OLD.brand_name, OLD.headline, OLD.landing_url,
                         OLD.video_asset_id, OLD.video_asset_version, OLD.logo_asset_id, OLD.logo_asset_version,
                         OLD.sb_asins, OLD.sb_cards, OLD.landing_type, OLD.sp_targets) THEN
    RAISE EXCEPTION '作り始めた下書きの中身は変えられません';
  END IF;
  IF (OLD.campaign_id IS NOT NULL AND NEW.campaign_id IS DISTINCT FROM OLD.campaign_id)
     OR (OLD.ad_group_id IS NOT NULL AND NEW.ad_group_id IS DISTINCT FROM OLD.ad_group_id)
     OR (OLD.ad_id IS NOT NULL AND NEW.ad_id IS DISTINCT FROM OLD.ad_id) THEN
    RAISE EXCEPTION '作れたものの ID は変えられません';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
