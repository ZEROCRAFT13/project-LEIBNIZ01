-- =====================================================================
-- 部品の販売（別法人の取引先へ、部品を原価＋振込手数料で売る）
--   ・取引先は仕入先の表に「他社（取引先）」として持つ（相手から買うときは、ふつうの仕入れ）
--   ・下書きに部品を入れると、その部品は在庫から外れる（status = 'sold'）。下書きから外すと在庫に戻る
--   ・確定で部品1個ずつの値段（その時の原価：税抜の本体＋振り分けた諸費用）と合計が固まる
--   ・確定したあとも、入金前なら取り消せる（部品は在庫に戻り、明細の行は「戻した」として残る）
--   ・金額は円の整数。消費税は小計×10%（円未満切り捨て）。振込手数料は税なしでのせる
-- =====================================================================

BEGIN;

ALTER TABLE core.suppliers DROP CONSTRAINT suppliers_kind_check;
ALTER TABLE core.suppliers ADD CONSTRAINT suppliers_kind_check
  CHECK (kind IN ('shop', 'distributor', 'import_agent', 'partner', 'other'));

CREATE TABLE core.part_sales (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id    bigint NOT NULL REFERENCES core.suppliers(id),
  sold_on       date NOT NULL,
  fee_amount    bigint NOT NULL DEFAULT 0 CHECK (fee_amount BETWEEN 0 AND 100000),  -- 振込手数料（税なし）
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'cancelled')),
  subtotal      bigint CHECK (subtotal >= 0),   -- 部品の値段の合計（税抜）。確定で入る
  tax           bigint CHECK (tax >= 0),
  total         bigint CHECK (total >= 0),      -- 請求額 = 小計 ＋ 消費税 ＋ 振込手数料
  memo          text NOT NULL DEFAULT '' CHECK (length(memo) <= 200),
  confirmed_at  timestamptz,
  paid_on       date,
  cancelled_at  timestamptz,
  created_by    bigint NOT NULL REFERENCES core.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'draft') = (confirmed_at IS NULL)),
  CHECK ((status = 'draft') = (subtotal IS NULL AND tax IS NULL AND total IS NULL)),
  CHECK (subtotal IS NULL OR total = subtotal + tax + fee_amount),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (paid_on IS NULL OR status = 'confirmed')
);
CREATE INDEX ON core.part_sales (sold_on DESC, id DESC);
CREATE TRIGGER audit_part_sales AFTER INSERT OR UPDATE OR DELETE ON core.part_sales
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE core.part_sale_items (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id       bigint NOT NULL REFERENCES core.part_sales(id),
  part_item_id  bigint NOT NULL REFERENCES core.part_items(id),
  price         bigint CHECK (price >= 0),      -- 1個の値段（税抜）。確定で入る
  cost          bigint CHECK (cost >= 0),       -- 確定したときの原価（税抜の本体＋振り分けた諸費用）
  returned_at   timestamptz,                    -- 取り消しで在庫に戻した
  added_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((price IS NULL) = (cost IS NULL))
);
-- 同じ部品は、戻していない販売に1回だけ
CREATE UNIQUE INDEX part_sale_items_active_uq ON core.part_sale_items (part_item_id) WHERE returned_at IS NULL;
CREATE INDEX ON core.part_sale_items (sale_id);
CREATE TRIGGER audit_part_sale_items AFTER INSERT OR UPDATE OR DELETE ON core.part_sale_items
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 部品を入れる・外す・戻すときに、部品の状態を合わせる
CREATE FUNCTION core.part_sale_items_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_status FROM core.part_sales WHERE id = NEW.sale_id FOR UPDATE;
    IF v_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION '下書きの販売にだけ部品を入れられます';
    END IF;
    UPDATE core.part_items SET status = 'sold'
     WHERE id = NEW.part_item_id AND status = 'in_stock' AND asset_class = 'parts_inventory';
    IF NOT FOUND THEN
      RAISE EXCEPTION '在庫にない部品は売れません（部品 %）', NEW.part_item_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT status INTO v_status FROM core.part_sales WHERE id = OLD.sale_id;
    IF v_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION '確定した販売の部品は外せません（取り消してください）';
    END IF;
    UPDATE core.part_items SET status = 'in_stock' WHERE id = OLD.part_item_id AND status = 'sold';
    RETURN OLD;
  ELSE
    IF NEW.part_item_id <> OLD.part_item_id OR NEW.sale_id <> OLD.sale_id THEN
      RAISE EXCEPTION '販売の部品は付け替えられません';
    END IF;
    IF OLD.returned_at IS NOT NULL AND NEW.returned_at IS DISTINCT FROM OLD.returned_at THEN
      RAISE EXCEPTION '在庫に戻した部品は、もう一度は戻せません';
    END IF;
    IF OLD.returned_at IS NULL AND NEW.returned_at IS NOT NULL THEN
      UPDATE core.part_items SET status = 'in_stock' WHERE id = NEW.part_item_id AND status = 'sold';
    END IF;
    RETURN NEW;
  END IF;
END $$;
CREATE TRIGGER part_sale_items_sync BEFORE INSERT OR UPDATE OR DELETE ON core.part_sale_items
  FOR EACH ROW EXECUTE FUNCTION core.part_sale_items_sync();

GRANT SELECT, INSERT, UPDATE, DELETE ON core.part_sales, core.part_sale_items TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.part_sales_id_seq, core.part_sale_items_id_seq TO zb_app;
GRANT SELECT ON core.part_sales, core.part_sale_items TO zb_auditor;

COMMIT;
