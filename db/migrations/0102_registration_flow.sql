-- =====================================================================
-- お客様の製品登録（仕様書 F4）：注文番号の照合と、登録の期限
--   ・FBA の注文は、登録で注文番号が合ったときに、発送の記録（core.fba_customer_shipments）から作る
--     出荷レポートには注文日がなく、金額は読まずに捨てているので、どちらも空のままにする（0 や発送日で埋めない）
--   ・発送の記録がまだ届いていない登録は「確認中（pending）」で受け、お客様が入れた注文番号を控えて、あとで確かめ直す
--   ・登録の受付は、公開日（設定 registration_open_date）を入れるまで始まらない
-- =====================================================================
BEGIN;

INSERT INTO core.settings (key, value, description) VALUES
  ('registration_open_date', 'null', '製品登録の受付を始めた日（"2027-01-10" の形。null なら受け付けない）。これより前に出荷した分は、この日から1か月まで登録を受ける');

ALTER TABLE core.orders
  DROP CONSTRAINT orders_source_check,
  ADD CONSTRAINT orders_source_check CHECK (source IN ('manual', 'sp_api', 'fba_shipment')),
  ALTER COLUMN ordered_at DROP NOT NULL,
  ALTER COLUMN total_amount DROP NOT NULL,
  ADD CONSTRAINT orders_known_unless_fba_shipment CHECK (source = 'fba_shipment' OR (ordered_at IS NOT NULL AND total_amount IS NOT NULL)),
  ADD CONSTRAINT orders_fba_shipment_is_fba CHECK (source <> 'fba_shipment' OR is_fba);
ALTER TABLE core.order_lines ALTER COLUMN unit_price DROP NOT NULL;

-- 単価が空でよいのは、発送の記録から作った注文だけ
CREATE FUNCTION core.order_lines_price_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.unit_price IS NULL AND NOT EXISTS (SELECT 1 FROM core.orders WHERE id = NEW.order_id AND source = 'fba_shipment') THEN
    RAISE EXCEPTION '注文の明細に単価がありません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_lines_price_check BEFORE INSERT OR UPDATE ON core.order_lines
  FOR EACH ROW EXECUTE FUNCTION core.order_lines_price_check();

-- お客様が入れた注文番号（確認中の登録を確かめ直すのに使う）
ALTER TABLE core.product_registrations
  ADD COLUMN claimed_order_no text CHECK (claimed_order_no ~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$');
CREATE INDEX ON core.product_registrations (registered_at) WHERE verification = 'pending';

-- 合わなかった注文番号の入力（続けて間違えたら、しばらく止めるために数える。入れた番号は残さない）
CREATE TABLE core.registration_misses (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id     bigint NOT NULL REFERENCES core.units(id),
  customer_id bigint NOT NULL REFERENCES core.customers(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.registration_misses (unit_id, created_at DESC);
CREATE INDEX ON core.registration_misses (customer_id, created_at DESC);
GRANT SELECT, INSERT ON core.registration_misses TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.registration_misses_id_seq TO zb_app;
GRANT SELECT ON core.registration_misses TO zb_auditor;

COMMIT;
