-- =====================================================================
-- 輸入の買い付けと、代行業者への前払い（仕様書 F7「原価（管理会計）」）
--   ・仕入先の種類に「輸入代行」（import_agent）を足す
--   ・代行業者への前払い（agent_prepayments）。残高＝前払いの合計 − 前払いで払った買い付けの合計（アプリが出す）
--   ・買い付けは purchases.kind = 'import'、支払いは 'prepaid'（前払いから）。商品の行と諸費用の行を持つ
--     諸費用の行は cost_kind：中国国内の送料・代行手数料・国際送料・関税・通関手数料・輸入消費税・その他
--   ・請求がそろったら「原価を確定」（cost_confirmed_at）。確定するまで振り分けは 0、確定したら
--     輸入消費税以外の諸費用の合計を商品の行に振り分け、入荷済みの部品にも当て直す（監査ログに残る）
--   ・確定したあとは、商品と諸費用の行を変えられない
--   ・関税は、書類に品目ごとの額があれば商品の行に duty_amount として持つ
-- =====================================================================

BEGIN;

ALTER TABLE core.suppliers DROP CONSTRAINT suppliers_kind_check;
ALTER TABLE core.suppliers ADD CONSTRAINT suppliers_kind_check CHECK (kind IN ('shop', 'distributor', 'import_agent', 'other'));

ALTER TABLE core.purchases DROP CONSTRAINT purchases_payment_method_check;
ALTER TABLE core.purchases
  ADD CONSTRAINT purchases_payment_method_check CHECK (payment_method IN ('card','bank','cash','cod','other','prepaid')),
  ADD COLUMN kind text NOT NULL DEFAULT 'domestic' CHECK (kind IN ('domestic', 'import')),
  ADD COLUMN cost_confirmed_at timestamptz,
  ADD CONSTRAINT purchases_import_only CHECK (kind = 'import' OR (cost_confirmed_at IS NULL AND payment_method <> 'prepaid'));

ALTER TABLE core.purchase_lines
  ADD COLUMN cost_kind   text CHECK (cost_kind IN ('cn_shipping','agent_fee','intl_shipping','duty','customs_fee','import_vat','other')),
  ADD COLUMN duty_amount bigint CHECK (duty_amount >= 0),
  ADD CONSTRAINT purchase_lines_cost_kind_extras CHECK (cost_kind IS NULL OR part_model_id IS NULL),
  ADD CONSTRAINT purchase_lines_duty_parts CHECK (duty_amount IS NULL OR part_model_id IS NOT NULL);

-- 代行業者への前払い
CREATE TABLE core.agent_prepayments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  supplier_id bigint NOT NULL REFERENCES core.suppliers(id),
  paid_on     date NOT NULL,
  amount      bigint NOT NULL CHECK (amount > 0),
  note        text CHECK (length(note) <= 200),
  created_by  bigint NOT NULL REFERENCES core.users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.agent_prepayments (supplier_id, paid_on);
CREATE TRIGGER audit_agent_prepayments AFTER INSERT OR UPDATE OR DELETE ON core.agent_prepayments
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE FUNCTION core.agent_prepayments_check_agent() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM core.suppliers WHERE id = NEW.supplier_id AND kind = 'import_agent') THEN
    RAISE EXCEPTION '前払いは輸入代行の仕入先にだけ記録できます（仕入先 %）', NEW.supplier_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_prepayments_check_agent BEFORE INSERT OR UPDATE OF supplier_id ON core.agent_prepayments
  FOR EACH ROW EXECUTE FUNCTION core.agent_prepayments_check_agent();

-- 振り分けの検算（0028 を置き換え）：
--   国内：部品の行の振り分けの合計 ＝ 部品以外の行の税抜の合計
--   輸入：確定前は振り分けなし。確定後は ＝ 輸入消費税以外の諸費用の合計
CREATE OR REPLACE FUNCTION core.purchase_lines_check_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_purchase  bigint;
  v_kind      text;
  v_confirmed boolean;
  v_parts     bigint;
  v_extra     bigint;
  v_alloc     bigint;
BEGIN
  IF TG_TABLE_NAME = 'purchases' THEN
    v_purchase := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_purchase := OLD.purchase_id;
  ELSE
    v_purchase := NEW.purchase_id;
  END IF;
  SELECT kind, cost_confirmed_at IS NOT NULL INTO v_kind, v_confirmed FROM core.purchases WHERE id = v_purchase;
  IF NOT FOUND THEN
    RETURN NULL;  -- 仕入れごと消えた
  END IF;
  SELECT count(*) FILTER (WHERE part_model_id IS NOT NULL),
         coalesce(sum(qty * (unit_price - unit_tax)) FILTER (WHERE part_model_id IS NULL AND cost_kind IS DISTINCT FROM 'import_vat'), 0),
         coalesce(sum(alloc_excl_tax), 0)
    INTO v_parts, v_extra, v_alloc
    FROM core.purchase_lines WHERE purchase_id = v_purchase;
  IF v_kind = 'import' AND NOT v_confirmed THEN
    IF v_alloc <> 0 THEN
      RAISE EXCEPTION '原価を確定する前の買い付けには振り分けられません（仕入れ %）', v_purchase;
    END IF;
  ELSIF v_parts > 0 AND v_alloc <> v_extra THEN
    RAISE EXCEPTION '送料などの振り分けが合いません（仕入れ %：送料など %円、振り分け %円）', v_purchase, v_extra, v_alloc;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchases_check_alloc AFTER UPDATE OF cost_confirmed_at ON core.purchases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.purchase_lines_check_alloc();

-- 原価を確定した買い付けの、商品と諸費用の行は変えない。諸費用の種類は輸入の買い付けにだけ（輸入では必ず）付ける
CREATE FUNCTION core.purchase_lines_lock_confirmed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_purchase bigint;
  v_kind     text;
  v_locked   boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_purchase := OLD.purchase_id;
  ELSE
    v_purchase := NEW.purchase_id;
  END IF;
  SELECT kind, cost_confirmed_at IS NOT NULL INTO v_kind, v_locked FROM core.purchases WHERE id = v_purchase;
  IF v_locked THEN
    RAISE EXCEPTION '原価を確定した買い付けの明細は変えられません（仕入れ %）', v_purchase;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW.part_model_id IS NULL AND (NEW.cost_kind IS NULL) = (v_kind = 'import') THEN
    RAISE EXCEPTION '諸費用の種類は、輸入の買い付けにだけ（輸入では必ず）付けます（仕入れ %）', v_purchase;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_lines_lock_confirmed
  BEFORE INSERT OR DELETE OR UPDATE OF purchase_id, part_model_id, qty, unit_price, unit_tax, cost_kind, duty_amount
  ON core.purchase_lines FOR EACH ROW EXECUTE FUNCTION core.purchase_lines_lock_confirmed();

-- 行の振り分け額が変わったら、入荷済みの部品に当て直す（届く数で割り、入荷した順に余りを1円ずつ）
CREATE FUNCTION core.purchase_lines_spread_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_n integer := NEW.qty - NEW.closed_qty;
BEGIN
  IF v_n > 0 THEN
    UPDATE core.part_items p
       SET alloc_cost = x.share
      FROM (SELECT id, NEW.alloc_excl_tax / v_n
                       + CASE WHEN row_number() OVER (ORDER BY id) <= NEW.alloc_excl_tax % v_n THEN 1 ELSE 0 END AS share
              FROM core.part_items WHERE purchase_line_id = NEW.id) x
     WHERE p.id = x.id AND p.alloc_cost <> x.share;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER purchase_lines_spread_alloc AFTER UPDATE OF alloc_excl_tax ON core.purchase_lines
  FOR EACH ROW WHEN (NEW.alloc_excl_tax IS DISTINCT FROM OLD.alloc_excl_tax)
  EXECUTE FUNCTION core.purchase_lines_spread_alloc();

-- 明細と照合して戻すときの「注文と同時に払った」に、前払いを足す（0032 を置き換え）
CREATE OR REPLACE FUNCTION core.refresh_purchase_payment(p_purchase_id bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_p      record;
  v_sum    bigint;
  v_last   date;
BEGIN
  SELECT id, total_amount, ordered_on, payment_method, paid_source INTO v_p
    FROM core.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(amount), 0), max(txn_date) INTO v_sum, v_last
    FROM core.statement_lines WHERE purchase_id = p_purchase_id AND match_status = 'matched';
  IF v_sum > v_p.total_amount THEN
    RAISE EXCEPTION '結びつけた明細の合計（%円）が、仕入れの合計（%円）を超えます', v_sum, v_p.total_amount;
  END IF;
  IF v_sum > 0 AND v_sum = v_p.total_amount THEN
    UPDATE core.purchases SET paid_on = v_last, paid_source = 'statement'
     WHERE id = p_purchase_id AND (paid_on IS DISTINCT FROM v_last OR paid_source IS DISTINCT FROM 'statement');
  ELSIF v_p.paid_source = 'statement' THEN
    UPDATE core.purchases
       SET paid_on     = CASE WHEN payment_method IN ('card', 'cash', 'other', 'prepaid') THEN ordered_on END,
           paid_source = CASE WHEN payment_method IN ('card', 'cash', 'other', 'prepaid') THEN 'at_order' END
     WHERE id = p_purchase_id;
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON core.agent_prepayments TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.agent_prepayments_id_seq TO zb_app;
GRANT SELECT ON core.agent_prepayments TO zb_auditor;
GRANT DELETE ON core.purchase_lines TO zb_app;

COMMIT;
