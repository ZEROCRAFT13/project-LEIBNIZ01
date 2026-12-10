-- 機種（SKU）の種類：PC と、部品の出品（Amazon で部品を単体・セットで売る）。
--   ・部品の出品も「機種」として持ち、枠（例：FAN を3個、CPU＋COOLER）で中身を決める。出品・注文・FBA の納品・自社出荷は PC と同じ流れ
--   ・部品の出品は「梱包」（組立の画面で部品を読む）で個体（管理番号）を作り、検品なしで出荷待ちになる。部品は在庫から引かれる
--   ・売上サマリーは PC と部品の出品を分けて出す（PC の平均単価に、安い部品が混ざらないように）
--   ・種類は、個体ができたあとは変えられない（数字がずれるため）
BEGIN;

ALTER TABLE core.skus ADD COLUMN kind text NOT NULL DEFAULT 'pc' CHECK (kind IN ('pc', 'parts'));

CREATE FUNCTION core.skus_kind_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind AND EXISTS (SELECT 1 FROM core.units WHERE sku_id = NEW.id) THEN
    RAISE EXCEPTION '個体のある機種は、PC と部品の出品を切り替えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER skus_kind_guard BEFORE UPDATE OF kind ON core.skus
  FOR EACH ROW EXECUTE FUNCTION core.skus_kind_guard();

COMMIT;
