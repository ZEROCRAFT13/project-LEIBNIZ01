-- =====================================================================
-- 新しい広告：1つのキャンペーン（広告グループ）に複数の出品（SKU）を入れる（SP・SD。仕様書 F14）
--   ・親 ASIN には広告を出せないので、バリエーション（子）の SKU をまとめて1つのキャンペーンにする
--   ・下書きの出品は core.ad_draft_listings に並べる。広告は SKU ごとに作り、作れた広告の ID をそのつど残す（続きから作れる）
--   ・ad_campaign_drafts.listing_id は最初の出品（名前・SB の動画の商品に使う）。ad_id は最初に作れた広告
--   ・SB は今までどおり出品1つ
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_draft_listings (
  draft_id    bigint NOT NULL REFERENCES core.ad_campaign_drafts(id),
  listing_id  bigint NOT NULL REFERENCES core.amazon_listings(id),
  position    smallint NOT NULL CHECK (position BETWEEN 0 AND 49),
  ad_id       text CHECK (ad_id ~ '^[0-9]{1,30}$'),
  PRIMARY KEY (draft_id, listing_id),
  UNIQUE (draft_id, position)
);
CREATE TRIGGER audit_ad_draft_listings AFTER INSERT OR UPDATE OR DELETE ON core.ad_draft_listings
  FOR EACH ROW EXECUTE FUNCTION audit.record('draft_id');

-- 今までの下書きは、その出品1つ
INSERT INTO core.ad_draft_listings (draft_id, listing_id, position, ad_id)
SELECT id, listing_id, 0, ad_id FROM core.ad_campaign_drafts;

-- 出品の並びは下書きのあいだだけ変えられる。作れた広告の ID は、空から入れるだけ
CREATE FUNCTION core.ad_draft_listings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM core.ad_campaign_drafts WHERE id = coalesce(NEW.draft_id, OLD.draft_id);
  IF TG_OP IN ('INSERT', 'DELETE') AND st <> 'draft' THEN
    RAISE EXCEPTION '作り始めた広告の出品は変えられません';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.draft_id, NEW.listing_id, NEW.position) IS DISTINCT FROM (OLD.draft_id, OLD.listing_id, OLD.position) AND st <> 'draft' THEN
      RAISE EXCEPTION '作り始めた広告の出品は変えられません';
    END IF;
    IF OLD.ad_id IS NOT NULL AND NEW.ad_id IS DISTINCT FROM OLD.ad_id THEN
      RAISE EXCEPTION '作れた広告の ID は変えられません';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_draft_listings_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_draft_listings
  FOR EACH ROW EXECUTE FUNCTION core.ad_draft_listings_guard();

GRANT SELECT, INSERT, UPDATE, DELETE ON core.ad_draft_listings TO zb_app;
GRANT SELECT ON core.ad_draft_listings TO zb_auditor;

COMMIT;
