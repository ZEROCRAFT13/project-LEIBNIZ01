-- =====================================================================
-- 国内の仕入れの「明細と合計を直す」の記録と守り（docs/purchase-fix-design.md。仕様書 F3）
--   ・purchase_corrections：だれが・いつ・理由・前の値・後の値。追記だけで、変更も削除もできない
--     kind：fix（直した）／keep（合計がちがうが、このままでよい）
--   ・登録したあとに合計・消費税・部品以外の行・単価・振り分けを変えられるのは、次の3つがそろったときだけ
--       1. 人の操作（app.actor_kind = 'user'）。自動の処理（system）と AI（ai）は変えられない
--       2. freee に送っていない（送信中・送ったか分からないものも含む）
--       3. 同じトランザクションの中で purchase_corrections に記録した（記録なしでは変えられない）
--     登録と同じトランザクションの中（明細を入れている途中）は、これまでどおり
--     輸入の買い付けは対象外（諸費用を足していき、原価の確定で固める。0034）
--   ・freee に送る記録の額は、そのときの仕入れの合計と同じでなければならない（直している最中の古い額を送らない）
-- =====================================================================

BEGIN;

CREATE TABLE core.purchase_corrections (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_id bigint NOT NULL REFERENCES core.purchases(id),
  kind        text NOT NULL CHECK (kind IN ('fix', 'keep')),
  reason      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
  before      jsonb NOT NULL CHECK (jsonb_typeof(before) = 'object'),   -- {total, tax, lines: [{id, part, kind, description, qty, unitPrice, unitTax, alloc}]}
  after       jsonb NOT NULL CHECK (jsonb_typeof(after) = 'object'),
  created_by  bigint NOT NULL REFERENCES core.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  txid        bigint NOT NULL DEFAULT txid_current(),
  CHECK (kind <> 'keep' OR before = after)
);
CREATE INDEX ON core.purchase_corrections (purchase_id, id);
CREATE TRIGGER purchase_corrections_append_only BEFORE UPDATE OR DELETE ON core.purchase_corrections
  FOR EACH ROW EXECUTE FUNCTION core.forbid_change();
CREATE TRIGGER audit_purchase_corrections AFTER INSERT ON core.purchase_corrections
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE FUNCTION core.purchase_corrections_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_p record;
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user'
     OR NEW.created_by IS DISTINCT FROM nullif(current_setting('app.actor_user_id', true), '')::bigint THEN
    RAISE EXCEPTION '仕入れの金額を直せるのは人だけです（操作した本人の名前で残します）';
  END IF;
  NEW.created_at := now();
  NEW.txid := txid_current();
  SELECT kind, status INTO v_p FROM core.purchases WHERE id = NEW.purchase_id FOR UPDATE;
  IF v_p.kind <> 'domestic' OR v_p.status = 'cancelled' THEN
    RAISE EXCEPTION '直せるのは、取消でない国内の仕入れだけです（仕入れ %）', NEW.purchase_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_corrections_guard BEFORE INSERT ON core.purchase_corrections
  FOR EACH ROW EXECUTE FUNCTION core.purchase_corrections_guard();

-- 登録したあとの金額の変更を確かめる（仕入れと明細の両方から使う）
CREATE FUNCTION core.assert_purchase_correctable(p_purchase_id bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_p record;
BEGIN
  SELECT kind, created_at INTO v_p FROM core.purchases WHERE id = p_purchase_id;
  IF NOT FOUND OR v_p.kind <> 'domestic' OR v_p.created_at = now() THEN
    RETURN;  -- 仕入れごと消えた・輸入・登録と同じトランザクションの中
  END IF;
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '登録した仕入れの金額を直せるのは人だけです（仕入れ %）', p_purchase_id;
  END IF;
  IF EXISTS (SELECT 1 FROM core.freee_deals WHERE source_type = 'purchase' AND source_id = p_purchase_id) THEN
    RAISE EXCEPTION 'freee に送った仕入れの金額は直せません。freee で直してください（仕入れ %）', p_purchase_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.purchase_corrections WHERE purchase_id = p_purchase_id AND kind = 'fix' AND txid = txid_current()) THEN
    RAISE EXCEPTION '直した記録がないので、仕入れの金額は変えられません（仕入れ %）', p_purchase_id;
  END IF;
END $$;

CREATE FUNCTION core.purchases_amount_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM core.assert_purchase_correctable(NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER purchases_amount_guard BEFORE UPDATE OF total_amount, tax_amount ON core.purchases
  FOR EACH ROW WHEN ((NEW.total_amount, NEW.tax_amount) IS DISTINCT FROM (OLD.total_amount, OLD.tax_amount))
  EXECUTE FUNCTION core.purchases_amount_guard();

CREATE FUNCTION core.purchase_lines_amount_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM core.assert_purchase_correctable(OLD.purchase_id);
    RETURN OLD;
  END IF;
  PERFORM core.assert_purchase_correctable(NEW.purchase_id);
  IF TG_OP = 'UPDATE' AND NEW.purchase_id <> OLD.purchase_id THEN
    PERFORM core.assert_purchase_correctable(OLD.purchase_id);
  END IF;
  RETURN NEW;
END $$;
-- 種類のある行（値引き・ポイントなど）は、登録したあとに直すときだけ足す
CREATE TRIGGER purchase_lines_amount_guard_insert BEFORE INSERT ON core.purchase_lines
  FOR EACH ROW WHEN (NEW.extra_kind IS NOT NULL) EXECUTE FUNCTION core.purchase_lines_amount_guard();
CREATE TRIGGER purchase_lines_amount_guard_update BEFORE UPDATE ON core.purchase_lines
  FOR EACH ROW WHEN ((NEW.purchase_id, NEW.part_model_id, NEW.qty, NEW.unit_price, NEW.unit_tax, NEW.alloc_excl_tax, NEW.extra_kind)
     IS DISTINCT FROM (OLD.purchase_id, OLD.part_model_id, OLD.qty, OLD.unit_price, OLD.unit_tax, OLD.alloc_excl_tax, OLD.extra_kind))
  EXECUTE FUNCTION core.purchase_lines_amount_guard();
CREATE TRIGGER purchase_lines_amount_guard_delete BEFORE DELETE ON core.purchase_lines
  FOR EACH ROW EXECUTE FUNCTION core.purchase_lines_amount_guard();

-- freee に送る直前に金額が変わっていたら止める。仕入れの行を押さえて、直す操作と順番に動かす
CREATE FUNCTION core.freee_deals_check_purchase() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_total bigint;
BEGIN
  SELECT total_amount INTO v_total FROM core.purchases WHERE id = NEW.source_id FOR SHARE;
  IF v_total IS DISTINCT FROM NEW.amount THEN
    RAISE EXCEPTION '仕入れの合計（%円）と、送ろうとした額（%円）がちがいます', v_total, NEW.amount;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freee_deals_check_purchase BEFORE INSERT ON core.freee_deals
  FOR EACH ROW WHEN (NEW.source_type = 'purchase') EXECUTE FUNCTION core.freee_deals_check_purchase();

GRANT SELECT, INSERT ON core.purchase_corrections TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.purchase_corrections_id_seq TO zb_app;
GRANT SELECT ON core.purchase_corrections TO zb_auditor;

COMMIT;
