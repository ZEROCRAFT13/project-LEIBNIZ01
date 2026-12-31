-- =====================================================================
-- 人が確かめる製品登録（仕様書 F4）
--   ・ギフトなどで注文番号が分からない、シールに製品シリアルがない（0095 より前のシール）、譲り受けた、のどれかで、お客様が申し込む
--   ・人が認めるまで、登録も保証の延長もしない。期限は、申し込んだ日で決める
--   ・注文番号がどうしても分からないときは、人が確かめた発送日（confirmed_ship_date）から保証を数える
-- =====================================================================
BEGIN;

CREATE TABLE core.registration_requests (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id       bigint NOT NULL REFERENCES core.units(id),
  customer_id   bigint NOT NULL REFERENCES core.customers(id),
  reason        text NOT NULL CHECK (reason IN ('gift', 'no_order_no', 'old_label', 'transfer', 'other')),
  order_no      text CHECK (order_no ~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$'),   -- 分かっていれば
  created_at    timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'closed')),  -- closed：注文番号で登録できたので要らなくなった
  decided_by    bigint REFERENCES core.users(id),
  decided_at    timestamptz,
  decision_note text CHECK (length(decision_note) <= 500),
  CHECK ((status = 'open') = (decided_at IS NULL)),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decision_note IS NOT NULL))
);
CREATE UNIQUE INDEX registration_requests_open_uq ON core.registration_requests (unit_id, customer_id) WHERE status = 'open';
CREATE INDEX ON core.registration_requests (customer_id, created_at DESC);
CREATE INDEX ON core.registration_requests (created_at) WHERE status = 'open';
CREATE TRIGGER audit_registration_requests AFTER INSERT OR UPDATE OR DELETE ON core.registration_requests
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
GRANT SELECT, INSERT, UPDATE ON core.registration_requests TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.registration_requests_id_seq TO zb_app;
GRANT SELECT ON core.registration_requests TO zb_pii, zb_auditor;

ALTER TABLE core.product_registrations
  ADD COLUMN confirmed_ship_date date,
  ADD CONSTRAINT product_registrations_confirmed_ship_date CHECK (confirmed_ship_date IS NULL OR verification = 'verified');

-- 0099 と同じ。発送日が分からないときだけ、人が確かめた発送日を使う
CREATE OR REPLACE VIEW core.v_unit_warranty AS
SELECT u.id AS unit_id, u.mgmt_no, s.code AS sku_code, u.status,
       st.on_date AS warranty_start,
       (st.on_date + make_interval(months => u.warranty_months) + coalesce(ext.len::interval, interval '0'))::date AS warranty_end,
       u.warranty_months,
       (pr.id IS NOT NULL) AS registered,
       ext.len AS warranty_extension               -- 確認の済んだ登録で延びた長さ（延びていなければ NULL）
FROM core.units u
JOIN core.skus s ON s.id = u.sku_id
LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.unlinked_at IS NULL
LEFT JOIN core.orders o ON o.id = ou.order_id
LEFT JOIN core.product_registrations pr ON pr.unit_id = u.id
LEFT JOIN LATERAL (
  SELECT pr.warranty_extension AS len WHERE pr.verification IN ('verified', 'not_required')
) ext ON true
CROSS JOIN LATERAL (
  SELECT coalesce(((CASE
    WHEN o.is_fba THEN (
      SELECT max(f.shipped_at) FROM core.fba_customer_shipments f
      LEFT JOIN core.amazon_listings l ON l.seller_sku = f.seller_sku
      WHERE f.order_no = o.external_order_no AND (l.sku_id = u.sku_id OR l.id IS NULL))
    WHEN u.ship_destination = 'fba' THEN NULL
    ELSE u.shipped_at
  END) AT TIME ZONE 'Asia/Tokyo')::date, pr.confirmed_ship_date) AS on_date
) st;

COMMIT;
