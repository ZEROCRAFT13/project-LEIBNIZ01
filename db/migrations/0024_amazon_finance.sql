-- =====================================================================
-- Amazon の入金と、その中身（売上・手数料など）の取り込み（仕様書 F14「売上・広告サマリー」・F8「自動記帳」の元データ）
--   毎日 SP-API の Finances API から
--     ・入金のまとまり（financial event group。だいたい2週間ごと）→ core.amazon_settlements
--         0001 で作ったまま使っていなかった表を使う。settlement_id に Amazon のグループの ID を入れる
--         締め前（Open）は期間の終わりと入金日がない。締まったら（Closed）入金額が決まる
--     ・そのまとまりに入る取引（注文の支払い・返金・手数料・広告費など）→ core.amazon_transactions
--         金額の内訳 → core.amazon_transaction_lines（内訳の名前と、プログラムが決めた区分）
--   1つの取引の内訳の合計は、取引の金額と必ず同じ（ルール5。コミットのときに DB が確かめる）
--   締まって取引も取り込み終えた入金は、あとから変えない（freee に送る元になるため）
--   残すのは注文番号・セラー SKU・台数・金額だけ（お客様の情報や商品名は残さない）
--   記録は integration_runs（kind = 'amazon_finance'）
-- =====================================================================

BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance'));

-- ---------- 入金のまとまり ----------
ALTER TABLE core.amazon_settlements
  ALTER COLUMN period_end DROP NOT NULL,
  ADD COLUMN processing_status text NOT NULL DEFAULT 'Open' CHECK (processing_status IN ('Open', 'Closed')),
  ADD COLUMN fund_transfer_status text CHECK (length(fund_transfer_status) <= 40),
  ADD COLUMN beginning_balance bigint,
  ADD COLUMN transactions_complete boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT amazon_settlements_closed_end CHECK (processing_status = 'Open' OR period_end IS NOT NULL),
  ADD CONSTRAINT amazon_settlements_complete CHECK (NOT transactions_complete OR processing_status = 'Closed'),
  ADD CONSTRAINT amazon_settlements_period CHECK (period_end IS NULL OR period_end >= period_start);
CREATE INDEX ON core.amazon_settlements (period_start DESC);

CREATE FUNCTION core.amazon_settlements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Amazon の入金の記録は消せません';
  END IF;
  IF OLD.transactions_complete AND (
       NEW.settlement_id <> OLD.settlement_id OR NEW.period_start <> OLD.period_start
       OR NEW.period_end IS DISTINCT FROM OLD.period_end OR NEW.total_amount <> OLD.total_amount
       OR NEW.processing_status <> OLD.processing_status OR NOT NEW.transactions_complete) THEN
    RAISE EXCEPTION '締まって取り込み終えた入金は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER amazon_settlements_guard BEFORE UPDATE OR DELETE ON core.amazon_settlements
  FOR EACH ROW EXECUTE FUNCTION core.amazon_settlements_guard();

CREATE TRIGGER audit_amazon_settlements AFTER INSERT OR UPDATE OR DELETE ON core.amazon_settlements
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- ---------- 取引と、その内訳 ----------
CREATE TABLE core.amazon_transactions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  settlement_id    bigint NOT NULL REFERENCES core.amazon_settlements(id),
  transaction_key  text NOT NULL CHECK (length(transaction_key) BETWEEN 1 AND 200), -- Amazon の transactionId
  transaction_type text NOT NULL CHECK (length(transaction_type) BETWEEN 1 AND 60),  -- 例 Shipment, Refund
  description      text CHECK (length(description) <= 120),                          -- 例 Order Payment
  status           text CHECK (length(status) <= 30),                                -- RELEASED / DEFERRED など
  posted_at        timestamptz NOT NULL,
  order_no         text CHECK (order_no ~ '^\d{3}-\d{7}-\d{7}$'),
  seller_sku       text CHECK (length(seller_sku) <= 40),
  quantity         integer CHECK (quantity >= 0),
  total_amount     bigint NOT NULL,
  UNIQUE (settlement_id, transaction_key)
);
CREATE INDEX ON core.amazon_transactions (posted_at);
CREATE INDEX ON core.amazon_transactions (order_no) WHERE order_no IS NOT NULL;

CREATE TABLE core.amazon_transaction_lines (
  transaction_id bigint NOT NULL REFERENCES core.amazon_transactions(id) ON DELETE CASCADE,
  line_no        smallint NOT NULL CHECK (line_no >= 1),
  label          text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),  -- 内訳の名前（例 Expenses / AmazonFees / Commission）
  category       text NOT NULL CHECK (category IN
                   ('sales', 'tax', 'promotion', 'refund', 'amazon_fees', 'fba_fees', 'ads', 'transfer', 'other')),
  amount         bigint NOT NULL,
  PRIMARY KEY (transaction_id, line_no)
);
CREATE INDEX ON core.amazon_transaction_lines (category);

-- 内訳の合計 = 取引の金額（行を入れ終えたコミットのときに確かめる）
CREATE FUNCTION core.amazon_transaction_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  tid bigint;
  total bigint;
  lines bigint;
BEGIN
  IF TG_TABLE_NAME = 'amazon_transactions' THEN
    tid := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    tid := OLD.transaction_id;
  ELSE
    tid := NEW.transaction_id;
  END IF;
  SELECT total_amount INTO total FROM core.amazon_transactions WHERE id = tid;
  IF NOT FOUND THEN
    RETURN NULL; -- 取引ごと消えた
  END IF;
  SELECT coalesce(sum(amount), 0) INTO lines FROM core.amazon_transaction_lines WHERE transaction_id = tid;
  IF lines <> total THEN
    RAISE EXCEPTION 'Amazon の取引の内訳の合計（%）が取引の金額（%）と合いません', lines, total;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER amazon_transactions_balance AFTER INSERT OR UPDATE ON core.amazon_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.amazon_transaction_balance();
CREATE CONSTRAINT TRIGGER amazon_transaction_lines_balance AFTER INSERT OR UPDATE OR DELETE ON core.amazon_transaction_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.amazon_transaction_balance();

-- 締まって取り込み終えた入金の取引は、足す・変える・消すができない
CREATE FUNCTION core.amazon_transactions_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sid bigint;
BEGIN
  IF TG_TABLE_NAME = 'amazon_transactions' THEN
    IF TG_OP = 'INSERT' THEN sid := NEW.settlement_id; ELSE sid := OLD.settlement_id; END IF;
  ELSIF TG_OP = 'INSERT' THEN
    SELECT settlement_id INTO sid FROM core.amazon_transactions WHERE id = NEW.transaction_id;
  ELSE
    SELECT settlement_id INTO sid FROM core.amazon_transactions WHERE id = OLD.transaction_id;
  END IF;
  IF EXISTS (SELECT 1 FROM core.amazon_settlements WHERE id = sid AND transactions_complete) THEN
    RAISE EXCEPTION '締まって取り込み終えた入金の取引は変えられません';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER amazon_transactions_frozen BEFORE INSERT OR UPDATE OR DELETE ON core.amazon_transactions
  FOR EACH ROW EXECUTE FUNCTION core.amazon_transactions_frozen();
CREATE TRIGGER amazon_transaction_lines_frozen BEFORE INSERT OR UPDATE OR DELETE ON core.amazon_transaction_lines
  FOR EACH ROW EXECUTE FUNCTION core.amazon_transactions_frozen();

GRANT SELECT, INSERT, UPDATE, DELETE ON core.amazon_transactions, core.amazon_transaction_lines TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.amazon_transactions_id_seq TO zb_app;
REVOKE DELETE ON core.amazon_settlements FROM zb_app;
GRANT SELECT ON core.amazon_transactions, core.amazon_transaction_lines TO zb_pii, zb_auditor;

COMMIT;
