-- =====================================================================
-- 口座・カードの明細と仕入れの照合（仕様書 F8「照合」）
--   ・仕入先ごとに「明細の摘要に出る名前」を登録する（supplier_statement_names。そろえた形で持つ）
--   ・銀行の出金は、登録した名前に合うものだけを残す（外注費や私的な支払いを ZERO-BIT に入れない）。
--     これまでに読んだ銀行の明細は、名前を登録してから読み直すので、いったん消す
--   ・明細の照合の状態：unmatched（未照合）／matched（仕入れと結びついた）／ignored（対象外。freee で処理）
--     1つの明細は1つの仕入れまで。1つの仕入れには複数の明細を結べる（Amazon は発送ごとに請求される）
--   ・出金で結びついた明細の合計が仕入れの合計に届いたら、その仕入れは「支払い済み（明細と照合）」。
--     照合を取り消したら元に戻す（カード・現金などは注文日の支払い、振込・代引きは未払い）
--   ・だれがいつ結びつけたかは、監査ログに残る
-- =====================================================================

BEGIN;

CREATE TABLE core.supplier_statement_names (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  supplier_id bigint NOT NULL REFERENCES core.suppliers(id),
  pattern     text NOT NULL CHECK (length(pattern) BETWEEN 2 AND 100),  -- 全角半角・大小文字・空白をそろえた形
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pattern)
);
CREATE TRIGGER audit_supplier_statement_names AFTER INSERT OR UPDATE OR DELETE ON core.supplier_statement_names
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 名前を登録する前に読んだ銀行の出金は消す（次の読み込みで、名前に合うものだけが入る）
DELETE FROM core.statement_lines WHERE walletable_type = 'bank_account';

ALTER TABLE core.statement_lines
  ADD COLUMN match_status   text NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('unmatched', 'matched', 'ignored')),
  ADD COLUMN purchase_id    bigint REFERENCES core.purchases(id),
  ADD COLUMN matched_by     text CHECK (matched_by IN ('system', 'user')),
  ADD COLUMN matched_at     timestamptz,
  ADD CONSTRAINT statement_lines_match_pair CHECK (
    (match_status = 'matched') = (purchase_id IS NOT NULL)
    AND (match_status = 'unmatched') = (matched_at IS NULL)
    AND (match_status = 'unmatched') = (matched_by IS NULL)),
  ADD CONSTRAINT statement_lines_match_expense CHECK (match_status <> 'matched' OR entry_side = 'expense');
CREATE INDEX ON core.statement_lines (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX ON core.statement_lines (match_status, txn_date);
CREATE TRIGGER audit_statement_lines AFTER UPDATE OF match_status, purchase_id ON core.statement_lines
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 仕入れの支払いの状態を、結びついた明細から決め直す
CREATE FUNCTION core.refresh_purchase_payment(p_purchase_id bigint) RETURNS void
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
       SET paid_on     = CASE WHEN payment_method IN ('card', 'cash', 'other') THEN ordered_on END,
           paid_source = CASE WHEN payment_method IN ('card', 'cash', 'other') THEN 'at_order' END
     WHERE id = p_purchase_id;
  END IF;
END $$;

CREATE FUNCTION core.statement_lines_refresh_payment() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.purchase_id IS NOT NULL THEN
    PERFORM core.refresh_purchase_payment(OLD.purchase_id);
  END IF;
  IF NEW.purchase_id IS NOT NULL AND NEW.purchase_id IS DISTINCT FROM OLD.purchase_id THEN
    PERFORM core.refresh_purchase_payment(NEW.purchase_id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER statement_lines_refresh_payment AFTER UPDATE OF match_status, purchase_id, amount ON core.statement_lines
  FOR EACH ROW EXECUTE FUNCTION core.statement_lines_refresh_payment();

GRANT SELECT, INSERT, DELETE ON core.supplier_statement_names TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.supplier_statement_names_id_seq TO zb_app;
GRANT SELECT ON core.supplier_statement_names TO zb_auditor;
GRANT EXECUTE ON FUNCTION core.refresh_purchase_payment(bigint) TO zb_app;

COMMIT;
