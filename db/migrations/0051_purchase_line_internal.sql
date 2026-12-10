-- 仕入れの明細の「自社用」の印（仕様書 F7「自社用の部品」のあとで足すもの）。
--   ・買うときから自社で使うと決まっている部品は、明細に用途・行き先（機器か予備の置き場所）・経費の区分を付けておく
--   ・入荷すると、その部品はそのまま払い出す（internal_parts。原価が確定していない輸入の部品は在庫に置き、あとで払い出す）
--   ・印は入荷の前なら外せる。入荷して払い出した部品は、自社用の画面から在庫に戻せる
BEGIN;

CREATE TABLE core.purchase_line_internal (
  purchase_line_id    bigint PRIMARY KEY REFERENCES core.purchase_lines(id),
  purpose             text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 200),
  expense_category_id bigint NOT NULL REFERENCES core.expense_categories(id),
  asset_id            bigint REFERENCES core.internal_assets(id),
  location            text CHECK (length(location) BETWEEN 1 AND 60),
  created_by          bigint NOT NULL REFERENCES core.users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((asset_id IS NULL) <> (location IS NULL))   -- 機器に付けるか、置き場所つきの予備か
);
CREATE TRIGGER audit_purchase_line_internal AFTER INSERT OR UPDATE OR DELETE ON core.purchase_line_internal
  FOR EACH ROW EXECUTE FUNCTION audit.record('purchase_line_id');

GRANT SELECT, INSERT, UPDATE, DELETE ON core.purchase_line_internal TO zb_app;
GRANT SELECT ON core.purchase_line_internal TO zb_auditor;

COMMIT;
