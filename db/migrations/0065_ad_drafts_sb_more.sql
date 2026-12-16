-- =====================================================================
-- 新しい広告の作成：SB のコレクションとストアスポットライト（仕様書 F14）
--   ・collection_manual ＝コレクション（商品を選ぶ）：自社ブランドの ASIN を3〜10件。見出しは Amazon が作る。
--                         行き先は Amazon が作るページ（ASIN_LIST）かストア（STORE、URL が要る）。ロゴはなくてよい
--   ・collection_auto   ＝コレクション（Amazon が選ぶ）：商品は Amazon が選ぶ。ロゴはなくてよい
--   ・spotlight         ＝ストアスポットライト：ロゴ・見出し・ストアの URL と、ストアのページ（カード）3つ
--                         （カード：[{"asin": "B0…", "headline": "…", "url": "https://www.amazon.co.jp/stores/…"}]）
--   ・旧「商品コレクション」は Amazon が終わらせる予定なので、後継の「コレクション」で作る
--   ・動画は動画の形（video・brand_video）だけに要る
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  DROP CONSTRAINT ad_campaign_drafts_sb_format_check,
  ADD CONSTRAINT ad_campaign_drafts_sb_format_check
    CHECK (sb_format IN ('video', 'brand_video', 'collection_manual', 'collection_auto', 'spotlight')),
  ADD COLUMN sb_asins     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sb_asins) = 'array' AND jsonb_array_length(sb_asins) <= 10),
  ADD COLUMN sb_cards     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sb_cards) = 'array' AND jsonb_array_length(sb_cards) <= 3),
  ADD COLUMN landing_type text CHECK (landing_type IN ('STORE', 'ASIN_LIST')),
  -- SB に要るもの（動画は動画の形だけ）
  DROP CONSTRAINT ad_campaign_drafts_sb_needs,
  ADD CONSTRAINT ad_campaign_drafts_sb_needs CHECK (
    ad_product <> 'sb'
    OR (brand_entity_id IS NOT NULL AND brand_name IS NOT NULL AND targeting = 'manual' AND jsonb_array_length(keywords) >= 1)),
  ADD CONSTRAINT ad_campaign_drafts_sb_video CHECK (
    CASE WHEN sb_format IN ('video', 'brand_video') THEN video_asset_id IS NOT NULL AND video_asset_version IS NOT NULL
         ELSE video_asset_id IS NULL AND video_asset_version IS NULL END),
  ADD CONSTRAINT ad_campaign_drafts_sb_collection CHECK (
    CASE WHEN sb_format = 'collection_manual'
           THEN jsonb_array_length(sb_asins) BETWEEN 3 AND 10 AND landing_type IS NOT NULL
                AND (landing_type = 'STORE') = (landing_url IS NOT NULL)
         ELSE jsonb_array_length(sb_asins) = 0 AND landing_type IS NULL END),
  ADD CONSTRAINT ad_campaign_drafts_sb_spotlight CHECK (
    CASE WHEN sb_format = 'spotlight'
           THEN jsonb_array_length(sb_cards) = 3 AND logo_asset_id IS NOT NULL AND headline IS NOT NULL AND landing_url IS NOT NULL
         ELSE jsonb_array_length(sb_cards) = 0 END),
  -- Amazon が選ぶコレクションには、行き先・見出しを付けない
  ADD CONSTRAINT ad_campaign_drafts_sb_auto CHECK (
    sb_format IS DISTINCT FROM 'collection_auto' OR (landing_url IS NULL AND headline IS NULL));

-- 作り始めたら、増えた項目も変えない（0064 の決まりに足す）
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
                                NEW.sb_asins, NEW.sb_cards, NEW.landing_type)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets,
                         OLD.sb_format, OLD.brand_entity_id, OLD.brand_name, OLD.headline, OLD.landing_url,
                         OLD.video_asset_id, OLD.video_asset_version, OLD.logo_asset_id, OLD.logo_asset_version,
                         OLD.sb_asins, OLD.sb_cards, OLD.landing_type) THEN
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
