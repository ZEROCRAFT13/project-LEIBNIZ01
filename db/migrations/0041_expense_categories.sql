-- =====================================================================
-- 経費の区分とルール（管理会計。仕様書 F14「事業全体」）
--   ・freee は銀行の明細を取ってくる入口としてだけ使い、経費の区分は ZERO-BIT で付ける
--   ・デビットの出金（摘要は「デビット」＋お店の名前）は、仕入れでなくても残し、区分を付ける
--   ・振込・引き落としの出金は、仕入先か経費のルールに当たったものだけ残す。
--     振込の摘要には相手の名前が入るので、人の名前をルールにしない（ルール2）。個人への支払い（外注費など）は手で入れる
--   ・仕入れと照合した出金は経費にしない（部品の原価として、売れたときに数えるため）
--   ・あとで「何か月かに分けて数える」を足せるよう、区分は明細とは別の表に持つ
-- =====================================================================

BEGIN;

CREATE TABLE core.expense_categories (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 30),
  sort_order  integer NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_expense_categories AFTER INSERT OR UPDATE OR DELETE ON core.expense_categories
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

INSERT INTO core.expense_categories (name, sort_order) VALUES
  ('通信費', 10), ('外注費', 20), ('地代家賃', 30), ('水道光熱費', 40), ('消耗品費', 50),
  ('送料', 60), ('支払手数料', 70), ('旅費交通費', 80), ('広告宣伝費（Amazon 以外）', 90), ('雑費', 100);

CREATE TABLE core.expense_rules (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pattern          text NOT NULL UNIQUE CHECK (length(pattern) BETWEEN 2 AND 100),  -- 全角半角・大小文字・空白をそろえた形
  category_id      bigint NOT NULL REFERENCES core.expense_categories(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_expense_rules AFTER INSERT OR UPDATE OR DELETE ON core.expense_rules
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 明細の状態に「経費」を足す
ALTER TABLE core.statement_lines DROP CONSTRAINT statement_lines_match_status_check;
ALTER TABLE core.statement_lines ADD CONSTRAINT statement_lines_match_status_check
  CHECK (match_status IN ('unmatched', 'matched', 'ignored', 'expense'));
ALTER TABLE core.statement_lines
  ADD COLUMN expense_category_id bigint REFERENCES core.expense_categories(id),
  ADD CONSTRAINT statement_lines_expense_pair CHECK ((match_status = 'expense') = (expense_category_id IS NOT NULL)),
  ADD CONSTRAINT statement_lines_expense_side CHECK (match_status <> 'expense' OR entry_side = 'expense');
CREATE INDEX ON core.statement_lines (expense_category_id, txn_date) WHERE match_status = 'expense';

DROP TRIGGER audit_statement_lines ON core.statement_lines;
CREATE TRIGGER audit_statement_lines AFTER UPDATE OF match_status, purchase_id, expense_category_id ON core.statement_lines
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, UPDATE ON core.expense_categories TO zb_app;
GRANT SELECT, INSERT, DELETE ON core.expense_rules TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.expense_categories_id_seq, core.expense_rules_id_seq TO zb_app;
GRANT SELECT ON core.expense_categories, core.expense_rules TO zb_auditor;

COMMIT;
