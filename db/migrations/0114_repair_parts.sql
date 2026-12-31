-- =====================================================================
-- 修理で交換した部品（仕様書 F3・F4）
--   ・外した行・付けた行に、どの修理でのことかを残す
--   ・売ったときの原価（粗利・見込みとの差）は、売ったときに付いていた部品で計算する。修理で替えても変わらない
-- =====================================================================
BEGIN;

ALTER TABLE core.unit_parts
  ADD COLUMN installed_in_repair bigint REFERENCES core.repair_tickets(id),
  ADD COLUMN removed_in_repair   bigint REFERENCES core.repair_tickets(id),
  ADD CONSTRAINT unit_parts_removed_in_repair CHECK (removed_in_repair IS NULL OR removed_at IS NOT NULL);
CREATE INDEX ON core.unit_parts (installed_in_repair) WHERE installed_in_repair IS NOT NULL;
CREATE INDEX ON core.unit_parts (removed_in_repair) WHERE removed_in_repair IS NOT NULL;

-- 交換の組（外した行と付けた行）。取り消した交換は undone_at を入れて残す
CREATE TABLE core.repair_swaps (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id    bigint NOT NULL REFERENCES core.repair_tickets(id),
  removed_id   bigint NOT NULL REFERENCES core.unit_parts(id),
  installed_id bigint NOT NULL REFERENCES core.unit_parts(id),
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  undone_at    timestamptz,
  CHECK (removed_id <> installed_id)
);
CREATE INDEX ON core.repair_swaps (ticket_id);
CREATE UNIQUE INDEX repair_swaps_installed_uq ON core.repair_swaps (installed_id) WHERE undone_at IS NULL;
CREATE TRIGGER audit_repair_swaps AFTER INSERT OR UPDATE OR DELETE ON core.repair_swaps
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
GRANT SELECT, INSERT, UPDATE ON core.repair_swaps TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.repair_swaps_id_seq TO zb_app;
GRANT SELECT ON core.repair_swaps TO zb_pii, zb_auditor;

-- 修理に入る前（売ったとき）に付いていた部品
CREATE VIEW core.v_unit_sale_parts AS
SELECT up.id, up.unit_id, up.slot, up.part_item_id
  FROM core.unit_parts up
 WHERE up.installed_in_repair IS NULL AND (up.removed_at IS NULL OR up.removed_in_repair IS NOT NULL);
GRANT SELECT ON core.v_unit_sale_parts TO zb_app, zb_pii, zb_auditor;

COMMIT;
