-- =====================================================================
-- 出品台帳（F15）：出品用の部品に、組立で使ってよい型番（部品マスタ）をひもづける
--   ・例：出品用の部品「RTX 5060」→ MSI の型番・ASUS の型番…（メーカー違いを複数）
--   ・子の構成から機種を作るとき、この型番が機種の構成表の「使ってよい型番」になる
--   ・部品の種類と型番の種類が同じものだけ（DB が止める）
-- =====================================================================
BEGIN;

CREATE TABLE core.listing_part_models (
  listing_part_id bigint NOT NULL REFERENCES core.listing_parts(id) ON DELETE CASCADE,
  part_model_id   bigint NOT NULL REFERENCES core.part_models(id),
  PRIMARY KEY (listing_part_id, part_model_id)
);
CREATE INDEX ON core.listing_part_models (part_model_id);

CREATE FUNCTION core.listing_part_models_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_part_category  text;
  v_model_category text;
BEGIN
  SELECT k.part_category INTO v_part_category
    FROM core.listing_parts p JOIN core.listing_categories k ON k.key = p.category_key WHERE p.id = NEW.listing_part_id;
  SELECT category INTO v_model_category FROM core.part_models WHERE id = NEW.part_model_id;
  IF v_part_category IS DISTINCT FROM v_model_category THEN
    RAISE EXCEPTION 'この出品用の部品（%）には、種類のちがう型番（%）はひもづけられません', v_part_category, v_model_category;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER listing_part_models_check BEFORE INSERT OR UPDATE ON core.listing_part_models
  FOR EACH ROW EXECUTE FUNCTION core.listing_part_models_check();

CREATE TRIGGER audit_listing_part_models AFTER INSERT OR UPDATE OR DELETE ON core.listing_part_models
  FOR EACH ROW EXECUTE FUNCTION audit.record('listing_part_id');

GRANT SELECT, INSERT, DELETE ON core.listing_part_models TO zb_app;
GRANT SELECT ON core.listing_part_models TO zb_auditor;

COMMIT;
