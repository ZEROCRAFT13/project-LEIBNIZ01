-- =====================================================================
-- 届いた製品のシリアルを、お客様が注文のページで入れて確かめる（仕様書 F16）
--   ・出荷のときの結びつけ（order_units）に、お客様が確かめた日時を足す。合ったときだけ入り、あとから変えない
--   ・order_serial_misses … 合わなかった記録。入れたシリアルは残さない（回数の上限と、社内への知らせに使う）
-- =====================================================================
BEGIN;

ALTER TABLE core.order_units ADD COLUMN customer_confirmed_at timestamptz;

CREATE FUNCTION core.order_units_confirmed_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.customer_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'お客様が確かめた記録は変えられません';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.orders o WHERE o.id = NEW.order_id AND o.channel = 'direct' AND o.status IN ('shipped', 'delivered')) THEN
    RAISE EXCEPTION '発送した直販の注文だけ、お客様が確かめられます';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_units_confirmed_guard BEFORE UPDATE OF customer_confirmed_at ON core.order_units
  FOR EACH ROW WHEN (OLD.customer_confirmed_at IS DISTINCT FROM NEW.customer_confirmed_at) EXECUTE FUNCTION core.order_units_confirmed_guard();

CREATE TABLE core.order_serial_misses (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   bigint NOT NULL REFERENCES core.orders(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.order_serial_misses (order_id, created_at DESC);
GRANT SELECT, INSERT ON core.order_serial_misses TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.order_serial_misses_id_seq TO zb_app;
GRANT SELECT ON core.order_serial_misses TO zb_pii, zb_auditor;

COMMIT;
