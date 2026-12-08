-- =====================================================================
-- 在庫の評価の月の締め（仕様書 F7「在庫の評価（棚卸）」）
--   ・評価はいつでも画面で出す（アプリが DB から計算する）。毎月、前の月の評価を保存して締める
--   ・締めた月の数字は、あとから原価が確定しても変えない（差は翌月に出る）。DB でも変えさせない
--   ・values：区分ごとの金額（部品・RMA中・仕掛品・製品・未着品）を、部品1個ずつの原価と
--     最終仕入原価法の両方で。代行業者への前払いの残高は在庫と分けて持つ
-- =====================================================================

BEGIN;

CREATE TABLE core.inventory_closes (
  month          date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  values         jsonb NOT NULL,
  closed_at      timestamptz NOT NULL DEFAULT now(),
  closed_by_kind text NOT NULL CHECK (closed_by_kind IN ('system', 'user')),
  closed_by      bigint REFERENCES core.users(id),
  CHECK ((closed_by_kind = 'user') = (closed_by IS NOT NULL))
);
CREATE TRIGGER audit_inventory_closes AFTER INSERT OR UPDATE OR DELETE ON core.inventory_closes
  FOR EACH ROW EXECUTE FUNCTION audit.record('month');

CREATE FUNCTION core.inventory_closes_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '締めた月の在庫の評価は変えられません（%）', OLD.month;
END $$;
CREATE TRIGGER inventory_closes_frozen BEFORE UPDATE OR DELETE ON core.inventory_closes
  FOR EACH ROW EXECUTE FUNCTION core.inventory_closes_frozen();

GRANT SELECT, INSERT ON core.inventory_closes TO zb_app;
GRANT SELECT ON core.inventory_closes TO zb_auditor;

COMMIT;
