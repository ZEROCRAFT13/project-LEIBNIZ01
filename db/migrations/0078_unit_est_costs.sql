-- =====================================================================
-- 出品台帳（F15 ⑥）：見込みと実績の差
--   ・組立が終わったときに、その個体の見込み原価（出品用の部品の見込みの仕入単価から。税抜にそろえた円）を固めて残す
--   ・あとで見込みの単価を変えても、組んだときの見込みで比べる（書き換えない・消さない）
--   ・実績の原価は、組み込んだ部品の原価（税抜の本体 ＋ 振り分けた諸費用）の合計（今までどおり part_items から）
-- =====================================================================
BEGIN;

CREATE TABLE core.unit_est_costs (
  unit_id     bigint PRIMARY KEY REFERENCES core.units(id),
  sku_id      bigint NOT NULL REFERENCES core.skus(id),
  child_id    bigint REFERENCES core.listing_children(id) ON DELETE SET NULL,   -- 見込みを出した出品台帳の子の構成
  est_cost_ex bigint NOT NULL CHECK (est_cost_ex >= 0),                         -- 見込み原価（税抜・円）
  lines       jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),             -- 内訳 [{label, name, qty, unit_ex}]
  frozen_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.unit_est_costs (sku_id);

CREATE TRIGGER audit_unit_est_costs AFTER INSERT OR UPDATE OR DELETE ON core.unit_est_costs FOR EACH ROW EXECUTE FUNCTION audit.record('unit_id');

GRANT SELECT, INSERT ON core.unit_est_costs TO zb_app;
GRANT SELECT ON core.unit_est_costs TO zb_auditor;

COMMIT;
