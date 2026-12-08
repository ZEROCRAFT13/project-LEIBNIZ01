-- =====================================================================
-- freee から口座・カードの明細を読む（仕様書 F8「口座・カードの明細」）
--   ・freee が銀行・カードから取り込んだ明細を、freee の API（wallet_txns）から毎日読む
--   ・カードはすべての明細（返金＝入金側も）、銀行は出金の明細だけ。銀行の入金は振込人の名前
--     （お客様の名前）が入るので読まない。DB でも銀行の入金は入れさせない
--   ・freee の口座（walletables）ごとに、読むかどうかを決められる（銀行・カードは最初から読む）
--   ・照合（仕入れとの結びつけ）は次の段で足す
--   ・0001 で置いた core.statement_lines（使っていない）は作り直す
-- =====================================================================

BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements'));

-- freee の口座（銀行口座・クレジットカード・その他の決済口座）
CREATE TABLE core.freee_walletables (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    bigint NOT NULL CHECK (company_id > 0),
  freee_id      bigint NOT NULL CHECK (freee_id > 0),
  type          text NOT NULL CHECK (type IN ('bank_account', 'credit_card', 'wallet')),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  enabled       boolean NOT NULL,          -- 明細を読むか
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, freee_id)
);
CREATE TRIGGER audit_freee_walletables AFTER INSERT OR UPDATE OR DELETE ON core.freee_walletables
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 最初の設計で置いた明細の表（0001。どこからも使っていない）は、freee の形に作り直す。
-- 中身があったら止める（消さない）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.statement_lines) THEN
    RAISE EXCEPTION '0001 の core.statement_lines に行があります。中身を確かめてから流し直してください';
  END IF;
END $$;
DROP TABLE core.statement_lines;

-- 口座・カードの明細（freee の wallet_txns。金額は円、向きは entry_side）
CREATE TABLE core.statement_lines (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  walletable_id  bigint NOT NULL REFERENCES core.freee_walletables(id),
  walletable_type text NOT NULL CHECK (walletable_type IN ('bank_account', 'credit_card', 'wallet')),
  freee_txn_id   bigint NOT NULL CHECK (freee_txn_id > 0),
  txn_date       date NOT NULL,
  entry_side     text NOT NULL CHECK (entry_side IN ('income', 'expense')),
  amount         bigint NOT NULL CHECK (amount >= 0),
  description    text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (walletable_id, freee_txn_id),
  -- 銀行の入金は読まない（振込人の名前が入るため。仕様書 F8）
  CONSTRAINT statement_lines_no_bank_income CHECK (NOT (walletable_type = 'bank_account' AND entry_side = 'income'))
);
CREATE INDEX ON core.statement_lines (txn_date DESC, id DESC);

-- 明細の口座の種類は、口座の表と合わせる
CREATE FUNCTION core.statement_lines_check_type() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM core.freee_walletables w WHERE w.id = NEW.walletable_id AND w.type = NEW.walletable_type) THEN
    RAISE EXCEPTION '明細の口座の種類が、口座と合いません（口座 %）', NEW.walletable_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER statement_lines_check_type BEFORE INSERT OR UPDATE OF walletable_id, walletable_type ON core.statement_lines
  FOR EACH ROW EXECUTE FUNCTION core.statement_lines_check_type();

GRANT SELECT, INSERT, UPDATE ON core.freee_walletables, core.statement_lines TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.freee_walletables_id_seq, core.statement_lines_id_seq TO zb_app;
GRANT SELECT ON core.freee_walletables, core.statement_lines TO zb_auditor;

COMMIT;
