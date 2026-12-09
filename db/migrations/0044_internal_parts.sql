-- =====================================================================
-- 自社用の部品の払い出しと、自社の機器（仕様書 F7「社内利用」）
--   ・仕入れ・入荷は販売用と同じ。自社で使うと決めたら、在庫から「払い出す」
--     （部品の状態 status = 'transferred'、asset_class = 'internal_use'。在庫の評価から外れる）
--   ・払い出した部品は、自社の機器（例：GPUサーバー1号機）に付けるか、置き場所つきの「予備」にする
--   ・用途は必ず入れる。払い出したときの原価を固めて持つ
--   ・管理会計では、払い出した月に経費（区分を選ぶ。既定は消耗品費）として数える。原価は税抜なので、そのまま足す
--     （何年かに分けて数えるのは、あとから足す）
--   ・まちがえたときは在庫に戻せる（戻した記録は残し、経費からも外れる）
-- =====================================================================

BEGIN;

CREATE TABLE core.internal_assets (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  purpose     text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 200),
  location    text NOT NULL CHECK (length(location) BETWEEN 1 AND 60),
  retired_at  timestamptz,
  created_by  bigint NOT NULL REFERENCES core.users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_internal_assets AFTER INSERT OR UPDATE OR DELETE ON core.internal_assets
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE core.internal_parts (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  part_item_id        bigint NOT NULL REFERENCES core.part_items(id),
  issued_on           date NOT NULL,
  cost                bigint NOT NULL CHECK (cost >= 0),          -- 払い出したときの原価（税抜の本体＋振り分けた諸費用）
  purpose             text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 200),
  expense_category_id bigint NOT NULL REFERENCES core.expense_categories(id),
  asset_id            bigint REFERENCES core.internal_assets(id),  -- 付けている機器（なければ予備）
  location            text CHECK (length(location) BETWEEN 1 AND 60),  -- 予備の置き場所
  condition           text NOT NULL DEFAULT 'ok' CHECK (condition IN ('ok', 'broken')),
  disposed_on         date,
  disposal_kind       text CHECK (disposal_kind IN ('scrapped', 'sold')),
  disposal_reason     text CHECK (length(disposal_reason) BETWEEN 1 AND 200),
  returned_at         timestamptz,                                -- まちがえて払い出したので在庫に戻した
  moved_at            timestamptz NOT NULL DEFAULT now(),         -- 最後に付け替えた・置き場所を変えた
  checked_at          timestamptz,                                -- 棚卸でバーコードを読んだ
  created_by          bigint NOT NULL REFERENCES core.users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- 使っている間は、機器に付いているか、置き場所のある予備
  CHECK (disposed_on IS NOT NULL OR returned_at IS NOT NULL OR asset_id IS NOT NULL OR location IS NOT NULL),
  CHECK ((disposed_on IS NULL) = (disposal_kind IS NULL) AND (disposed_on IS NULL) = (disposal_reason IS NULL)),
  CHECK (NOT (disposed_on IS NOT NULL AND returned_at IS NOT NULL))
);
-- 同じ部品は、戻していない払い出しに1回だけ
CREATE UNIQUE INDEX internal_parts_active_uq ON core.internal_parts (part_item_id) WHERE returned_at IS NULL;
CREATE INDEX ON core.internal_parts (asset_id) WHERE returned_at IS NULL AND disposed_on IS NULL;
CREATE INDEX ON core.internal_parts (issued_on);
CREATE TRIGGER audit_internal_parts AFTER INSERT OR UPDATE OR DELETE ON core.internal_parts
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 払い出す・戻す・廃棄するときに、部品の状態を合わせる
CREATE FUNCTION core.internal_parts_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE core.part_items SET status = 'transferred', asset_class = 'internal_use'
     WHERE id = NEW.part_item_id AND status = 'in_stock' AND asset_class = 'parts_inventory';
    IF NOT FOUND THEN
      RAISE EXCEPTION '在庫にない部品は払い出せません（部品 %）', NEW.part_item_id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.part_item_id <> OLD.part_item_id OR NEW.cost <> OLD.cost OR NEW.issued_on <> OLD.issued_on THEN
    RAISE EXCEPTION '払い出した部品・原価・日付は変えられません';
  END IF;
  IF OLD.returned_at IS NOT NULL OR OLD.disposed_on IS NOT NULL THEN
    RAISE EXCEPTION '在庫に戻した・廃棄した部品は変えられません';
  END IF;
  IF NEW.returned_at IS NOT NULL THEN
    UPDATE core.part_items SET status = 'in_stock', asset_class = 'parts_inventory'
     WHERE id = NEW.part_item_id AND status = 'transferred';
  ELSIF NEW.disposed_on IS NOT NULL THEN
    UPDATE core.part_items SET status = CASE NEW.disposal_kind WHEN 'scrapped' THEN 'scrapped' ELSE 'sold' END,
                               asset_class = CASE NEW.disposal_kind WHEN 'scrapped' THEN 'scrapped' ELSE asset_class END
     WHERE id = NEW.part_item_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER internal_parts_sync BEFORE INSERT OR UPDATE ON core.internal_parts
  FOR EACH ROW EXECUTE FUNCTION core.internal_parts_sync();

-- 機器は、付いている部品があるうちは引退にできない
CREATE FUNCTION core.internal_assets_check_retire() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.retired_at IS NOT NULL AND OLD.retired_at IS NULL AND EXISTS (
       SELECT 1 FROM core.internal_parts WHERE asset_id = NEW.id AND returned_at IS NULL AND disposed_on IS NULL) THEN
    RAISE EXCEPTION '部品が付いている機器は引退にできません（先に部品を予備にするか廃棄してください）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER internal_assets_check_retire BEFORE UPDATE OF retired_at ON core.internal_assets
  FOR EACH ROW EXECUTE FUNCTION core.internal_assets_check_retire();

GRANT SELECT, INSERT, UPDATE ON core.internal_assets, core.internal_parts TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.internal_assets_id_seq, core.internal_parts_id_seq TO zb_app;
GRANT SELECT ON core.internal_assets, core.internal_parts TO zb_auditor;

COMMIT;
