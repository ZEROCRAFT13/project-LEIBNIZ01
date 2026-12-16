-- =====================================================================
-- 新しい広告の作成：SB（スポンサーブランド）の動画も下書きから作る（仕様書 F14）
--   ・SB は Ads API v1 で作る。キャンペーン（ブランドを指定）→ 広告グループ → 広告（動画）→ キーワード
--   ・動画・ロゴは Amazon の「クリエイティブアセット」に登録済みのものを選ぶ（ID と版を残す）。このシステムからは上げない
--   ・形（sb_format）：
--       video       ＝動画（見た人は商品ページへ）。動画と機種の ASIN だけ
--       brand_video ＝ブランド動画（見た人はストアへ）。ロゴ・見出し・ストアの URL も要る
--   ・SB はキーワードが1つ以上要る。商品コレクション・ストアスポットライトはあとで足す
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN sb_format           text CHECK (sb_format IN ('video', 'brand_video')),
  ADD COLUMN brand_entity_id     text CHECK (brand_entity_id ~ '^[A-Za-z0-9._:-]{1,100}$'),
  ADD COLUMN brand_name          text CHECK (length(brand_name) BETWEEN 1 AND 100),
  ADD COLUMN headline            text CHECK (length(headline) BETWEEN 1 AND 50),
  ADD COLUMN landing_url         text CHECK (landing_url ~ '^https://www\.amazon\.co\.jp/stores/' AND length(landing_url) <= 500),
  ADD COLUMN video_asset_id      text CHECK (video_asset_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  ADD COLUMN video_asset_version text CHECK (video_asset_version ~ '^[A-Za-z0-9._:-]{1,60}$'),
  ADD COLUMN logo_asset_id       text CHECK (logo_asset_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  ADD COLUMN logo_asset_version  text CHECK (logo_asset_version ~ '^[A-Za-z0-9._:-]{1,60}$'),
  ADD CONSTRAINT ad_campaign_drafts_sb CHECK ((ad_product = 'sb') = (sb_format IS NOT NULL)),
  ADD CONSTRAINT ad_campaign_drafts_sb_needs CHECK (
    ad_product <> 'sb'
    OR (brand_entity_id IS NOT NULL AND brand_name IS NOT NULL AND video_asset_id IS NOT NULL AND video_asset_version IS NOT NULL
        AND targeting = 'manual' AND jsonb_array_length(keywords) >= 1)),
  ADD CONSTRAINT ad_campaign_drafts_sb_brand_video CHECK (
    sb_format IS DISTINCT FROM 'brand_video'
    OR (logo_asset_id IS NOT NULL AND headline IS NOT NULL AND landing_url IS NOT NULL)),
  ADD CONSTRAINT ad_campaign_drafts_sb_logo_pair CHECK ((logo_asset_id IS NULL) = (logo_asset_version IS NULL)),
  ADD CONSTRAINT ad_campaign_drafts_not_sb CHECK (
    ad_product = 'sb'
    OR (brand_entity_id IS NULL AND brand_name IS NULL AND headline IS NULL AND landing_url IS NULL
        AND video_asset_id IS NULL AND video_asset_version IS NULL AND logo_asset_id IS NULL));

-- 作り始めたら SB の中身も変えない（0063 の決まりに、SB の項目を足す）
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
                                NEW.video_asset_id, NEW.video_asset_version, NEW.logo_asset_id, NEW.logo_asset_version)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets,
                         OLD.sb_format, OLD.brand_entity_id, OLD.brand_name, OLD.headline, OLD.landing_url,
                         OLD.video_asset_id, OLD.video_asset_version, OLD.logo_asset_id, OLD.logo_asset_version) THEN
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
