-- =====================================================================
-- 新しい広告キャンペーンの作成（仕様書 F14）：画面で中身（下書き）を作り、代表が承認したら広告 API で作る
--   ・この PR では SP のオート・マニュアル（キーワード）。SD・SB はあとで足す
--   ・作るのは キャンペーン → 広告グループ → 広告（機種の出品 SKU）→ キーワード（マニュアル）の順。
--     作れたものの ID をそのつど残し、途中で失敗したら、やり直しは続きから（同じものを二重に作らない）
--   ・金額は円の整数。予算は100円以上、入札は2円以上
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_campaign_drafts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_product     text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  targeting      text NOT NULL CHECK (targeting IN ('auto', 'manual')),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  listing_id     bigint NOT NULL REFERENCES core.amazon_listings(id),
  daily_budget   integer NOT NULL CHECK (daily_budget BETWEEN 100 AND 1000000),
  default_bid    integer NOT NULL CHECK (default_bid BETWEEN 2 AND 10000),
  -- マニュアルのキーワード：[{"keyword": "…", "matchType": "EXACT|PHRASE|BROAD", "bid": 50 または null}]
  keywords       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(keywords) = 'array' AND jsonb_array_length(keywords) <= 200),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'created', 'failed', 'discarded')),
  campaign_id    text CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_group_id    text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  ad_id          text CHECK (ad_id ~ '^[0-9]{1,30}$'),
  keywords_done  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(keywords_done) = 'array'),  -- 作れたキーワード（やり直しで二重に作らない）
  error          text CHECK (length(error) <= 300),
  created_by     bigint NOT NULL REFERENCES core.users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     bigint REFERENCES core.users(id),
  decided_at     timestamptz,
  CHECK (status = 'draft' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'created' OR (campaign_id IS NOT NULL AND ad_group_id IS NOT NULL AND ad_id IS NOT NULL)),
  CHECK (targeting = 'manual' OR jsonb_array_length(keywords) = 0),
  CHECK (ad_product <> 'sp' OR targeting = 'auto' OR jsonb_array_length(keywords) >= 1)
);
CREATE INDEX ON core.ad_campaign_drafts (status, created_at DESC);
CREATE TRIGGER audit_ad_campaign_drafts AFTER INSERT OR UPDATE OR DELETE ON core.ad_campaign_drafts
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 作った・破棄したものは戻さない。中身は下書きのあいだだけ変えられる
CREATE FUNCTION core.ad_campaign_drafts_guard() RETURNS trigger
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
  IF OLD.status <> 'draft' AND (NEW.name, NEW.listing_id, NEW.daily_budget, NEW.default_bid, NEW.keywords, NEW.targeting)
       IS DISTINCT FROM (OLD.name, OLD.listing_id, OLD.daily_budget, OLD.default_bid, OLD.keywords, OLD.targeting) THEN
    RAISE EXCEPTION '作り始めた下書きの中身は変えられません';
  END IF;
  IF (OLD.campaign_id IS NOT NULL AND NEW.campaign_id IS DISTINCT FROM OLD.campaign_id)
     OR (OLD.ad_group_id IS NOT NULL AND NEW.ad_group_id IS DISTINCT FROM OLD.ad_group_id)
     OR (OLD.ad_id IS NOT NULL AND NEW.ad_id IS DISTINCT FROM OLD.ad_id) THEN
    RAISE EXCEPTION '作れたものの ID は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_campaign_drafts_guard BEFORE UPDATE OR DELETE ON core.ad_campaign_drafts
  FOR EACH ROW EXECUTE FUNCTION core.ad_campaign_drafts_guard();

GRANT SELECT, INSERT, UPDATE ON core.ad_campaign_drafts TO zb_app;
GRANT SELECT ON core.ad_campaign_drafts TO zb_auditor;

COMMIT;
