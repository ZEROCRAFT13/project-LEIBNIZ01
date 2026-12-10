-- 自社用の部品の棚卸（年1回。仕様書 F7「自社用の部品」）。
--   ・棚卸を始め、自社用の部品のバーコード（シリアル、シリアルのない部品は JAN）を読むか、一覧で「あった」を押す
--   ・締めると、使っている部品の数・見つかった数・見つからない数を残す。見つからない部品は、理由を付けて廃棄（紛失）にできる
--   ・同時に開いておける棚卸は1つだけ。読んだ記録は消さない
BEGIN;

CREATE TABLE core.internal_stocktakes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  started_by  bigint NOT NULL REFERENCES core.users(id),
  closed_at   timestamptz,
  closed_by   bigint REFERENCES core.users(id),
  expected    integer CHECK (expected >= 0),   -- 締めたときに使っていた自社用の部品の数
  found       integer CHECK (found >= 0),
  missing     integer CHECK (missing >= 0),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CHECK ((closed_at IS NULL) = (expected IS NULL AND found IS NULL AND missing IS NULL)),
  CHECK (expected IS NULL OR expected = found + missing)
);
CREATE UNIQUE INDEX internal_stocktakes_one_open ON core.internal_stocktakes ((true)) WHERE closed_at IS NULL;
CREATE TRIGGER audit_internal_stocktakes AFTER INSERT OR UPDATE OR DELETE ON core.internal_stocktakes
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE core.internal_stocktake_scans (
  stocktake_id     bigint NOT NULL REFERENCES core.internal_stocktakes(id),
  internal_part_id bigint NOT NULL REFERENCES core.internal_parts(id),
  how              text NOT NULL CHECK (how IN ('scan', 'manual')),   -- バーコードで読んだ／一覧で「あった」を押した
  scanned_by       bigint NOT NULL REFERENCES core.users(id),
  scanned_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stocktake_id, internal_part_id)
);

-- 締めた棚卸には、もう読んだ記録を足さない
CREATE FUNCTION core.internal_stocktake_scans_open() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.internal_stocktakes WHERE id = NEW.stocktake_id AND closed_at IS NOT NULL) THEN
    RAISE EXCEPTION '締めた棚卸には足せません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER internal_stocktake_scans_open BEFORE INSERT ON core.internal_stocktake_scans
  FOR EACH ROW EXECUTE FUNCTION core.internal_stocktake_scans_open();

GRANT SELECT, INSERT, UPDATE ON core.internal_stocktakes TO zb_app;
GRANT SELECT, INSERT ON core.internal_stocktake_scans TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.internal_stocktakes_id_seq TO zb_app;
GRANT SELECT ON core.internal_stocktakes, core.internal_stocktake_scans TO zb_auditor;

COMMIT;
