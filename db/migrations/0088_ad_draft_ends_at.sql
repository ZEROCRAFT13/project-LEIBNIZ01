-- =====================================================================
-- 機種を選ぶセール：専用のキャンペーンを終了日つきで作る（広告運用 追加設計書 7章）
--   ・SP の下書きに「終わる日時」（ends_at）を持てるようにする。作るときに Amazon のキャンペーンの終了日時にする（承認して作る）
--   ・予算は広告の1日の上限（PC・小物の内訳）の中から出す。上乗せはしない
--   ・終わる日時を過ぎたキャンペーンは、上限の「配信中の合計」に数えない（cap.ts）
--   ・作り始めた下書きの終わる日時は変えられない（下書きの守りに足す）
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN ends_at timestamptz,
  ADD CONSTRAINT ad_campaign_drafts_ends_sp CHECK (ends_at IS NULL OR ad_product = 'sp');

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
                                NEW.sb_asins, NEW.sb_cards, NEW.landing_type, NEW.sp_targets, NEW.extra_groups, NEW.ends_at)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets,
                         OLD.sb_format, OLD.brand_entity_id, OLD.brand_name, OLD.headline, OLD.landing_url,
                         OLD.video_asset_id, OLD.video_asset_version, OLD.logo_asset_id, OLD.logo_asset_version,
                         OLD.sb_asins, OLD.sb_cards, OLD.landing_type, OLD.sp_targets, OLD.extra_groups, OLD.ends_at) THEN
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
