-- =====================================================================
-- 1つのキャンペーンに広告グループを複数（広告運用 追加設計書 6章・8章。仕様書 F14）
--   ・SP のマニュアルの下書きに、追加の広告グループ（GPU ごとのスペック指名など）を持つ。最初の広告グループは今までどおり（主力）
--     extra_groups：[{key, name, listingIds: [出品の id], keywords: [{keyword, matchType, bid}]}]（作り始めたら変えない）
--     extra_done：作れたところまで {key: {adGroupId, ads: true, keywordsDone: ["EXACT:…"]}}（やり直したとき続きから）
--   ・1日の予算はキャンペーンで共有されるので、広告グループで分けても予算は割れない
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN extra_groups jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(extra_groups) = 'array' AND jsonb_array_length(extra_groups) <= 10),
  ADD COLUMN extra_done jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(extra_done) = 'object'),
  ADD CONSTRAINT ad_campaign_drafts_extra_sp_manual CHECK (jsonb_array_length(extra_groups) = 0 OR (ad_product = 'sp' AND targeting = 'manual'));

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
                                NEW.sb_asins, NEW.sb_cards, NEW.landing_type, NEW.sp_targets, NEW.extra_groups)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets,
                         OLD.sb_format, OLD.brand_entity_id, OLD.brand_name, OLD.headline, OLD.landing_url,
                         OLD.video_asset_id, OLD.video_asset_version, OLD.logo_asset_id, OLD.logo_asset_version,
                         OLD.sb_asins, OLD.sb_cards, OLD.landing_type, OLD.sp_targets, OLD.extra_groups) THEN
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
