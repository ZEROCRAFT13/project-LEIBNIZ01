-- =====================================================================
-- 新しい広告の作成：SD（スポンサーディスプレイ）も下書きから作る（仕様書 F14）
--   ・SD は従来の SD の API で作る。キャンペーンの「狙い方（tactic）」は1つ：
--       T00020＝商品ターゲティング（似ている商品・指定した ASIN の商品ページ）、T00030＝オーディエンス（見た人・買った人）
--   ・ターゲット：[{"kind": "similar_product" | "asin" | "views_exact" | "views_similar" | "purchases_exact", "value": "B0…"（asin だけ）, "lookback": 30（オーディエンスだけ）}]
--   ・作れたターゲットを残し、やり直しで二重に作らない
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN tactic       text CHECK (tactic IN ('T00020', 'T00030')),
  ADD COLUMN sd_targets   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sd_targets) = 'array' AND jsonb_array_length(sd_targets) <= 100),
  ADD COLUMN targets_done jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(targets_done) = 'array'),
  ADD CONSTRAINT ad_campaign_drafts_sd CHECK ((ad_product = 'sd') = (tactic IS NOT NULL)),
  ADD CONSTRAINT ad_campaign_drafts_sd_targets CHECK (ad_product <> 'sd' OR jsonb_array_length(sd_targets) >= 1),
  ADD CONSTRAINT ad_campaign_drafts_not_sd_targets CHECK (ad_product = 'sd' OR jsonb_array_length(sd_targets) = 0);

-- 作り始めたら SD の中身も変えない（0062 の決まりに、狙い方とターゲットを足す）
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
  IF OLD.status <> 'draft' AND (NEW.name, NEW.listing_id, NEW.daily_budget, NEW.default_bid, NEW.keywords, NEW.targeting, NEW.tactic, NEW.sd_targets)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting, OLD.tactic, OLD.sd_targets) THEN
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
