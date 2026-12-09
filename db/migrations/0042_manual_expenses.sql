-- =====================================================================
-- 手入力の経費（管理会計。仕様書 F14「事業全体」）
--   ・口座の明細を通らない支払い（現金・ほかのカード）や、個人への支払い（外注費など）を、日付・区分・金額で入れる
--   ・メモに人の名前を書かない（「外注A」のように書く。ルール2）
--   ・あとで「何か月かに分けて数える」を足すときは、この表と明細の両方に月数の列を足す
--   ・売上サマリーは税抜でそろえるので、区分ごとに「払った額に消費税（10%）が入っているか」を持つ
--     （入っていれば、税抜 = 払った額 × 10/11 で数える。計算はプログラムで行う）
-- =====================================================================

BEGIN;

ALTER TABLE core.expense_categories ADD COLUMN taxable boolean NOT NULL DEFAULT true;

CREATE TABLE core.manual_expenses (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  spent_on     date NOT NULL,
  category_id  bigint NOT NULL REFERENCES core.expense_categories(id),
  amount       bigint NOT NULL CHECK (amount > 0 AND amount <= 100000000),  -- 円（税込で払った額）
  memo         text NOT NULL DEFAULT '' CHECK (length(memo) <= 200),
  created_by   bigint NOT NULL REFERENCES core.users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.manual_expenses (spent_on);
CREATE TRIGGER audit_manual_expenses AFTER INSERT OR UPDATE OR DELETE ON core.manual_expenses
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, DELETE ON core.manual_expenses TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.manual_expenses_id_seq TO zb_app;
GRANT SELECT ON core.manual_expenses TO zb_auditor;

COMMIT;
