-- =====================================================================
-- 引き当て（仕様書 F16）：注文ごとに、組む1台（または完成品の1台）を先に決め、部品を確保する
--   ・order_allocations … この1台はこの注文のもの。直販と、Amazon の自社出荷で使う（FBA は使わない）
--     出荷のときの結びつけ（order_units）とは別。発送の前に、管理番号のシールを読んで結びつけるのは今までどおり
--   ・part_holds … これから組む1台のために確保した部品（型番と数だけ。どの現物かは決めない）
--     枠に部品が付くと、その分の確保は終わる。引き当てを外すか、組立が終わると、確保もなくなる
--   ・確保した分しか残っていない部品は、ほかの個体に取り付けられず、部品の販売・自社用にも出せない
-- =====================================================================
BEGIN;

CREATE TABLE core.order_allocations (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id       bigint NOT NULL REFERENCES core.orders(id),
  unit_id        bigint NOT NULL REFERENCES core.units(id),
  allocated_by   bigint NOT NULL REFERENCES core.users(id),
  allocated_at   timestamptz NOT NULL DEFAULT now(),
  released_at    timestamptz,
  release_reason text CHECK (length(release_reason) <= 200),
  CHECK ((released_at IS NULL) = (release_reason IS NULL))
);
CREATE UNIQUE INDEX order_allocations_active_uq ON core.order_allocations (unit_id) WHERE released_at IS NULL;
CREATE INDEX ON core.order_allocations (order_id);

CREATE TABLE core.part_holds (
  allocation_id bigint NOT NULL REFERENCES core.order_allocations(id),
  slot          text NOT NULL,
  part_model_id bigint NOT NULL REFERENCES core.part_models(id),
  qty           integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (allocation_id, slot)
);
CREATE INDEX ON core.part_holds (part_model_id);

-- いま確保している数（枠に付いた分は引く）
CREATE VIEW core.v_part_holds AS
SELECT h.allocation_id, h.part_model_id, a.unit_id, h.slot, h.qty - n.installed AS qty
  FROM core.part_holds h
  JOIN core.order_allocations a ON a.id = h.allocation_id AND a.released_at IS NULL
  JOIN core.units u ON u.id = a.unit_id AND u.status IN ('planned', 'assembling')
 CROSS JOIN LATERAL (SELECT count(*)::int AS installed FROM core.unit_parts up
                      WHERE up.unit_id = a.unit_id AND up.slot = h.slot AND up.removed_at IS NULL) n
 WHERE h.qty > n.installed;

CREATE FUNCTION core.order_allocations_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_order core.orders%ROWTYPE;
  v_unit  record;
  v_need  integer;
  v_had   integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '引き当ての記録は消せません（外すときは理由を書きます）';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.released_at IS NOT NULL OR NEW.order_id <> OLD.order_id OR NEW.unit_id <> OLD.unit_id THEN
      RAISE EXCEPTION '引き当ては付け替えられません（外して、引き当て直してください）';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO v_order FROM core.orders WHERE id = NEW.order_id FOR UPDATE;
  IF v_order.is_fba OR v_order.channel NOT IN ('amazon', 'direct') THEN
    RAISE EXCEPTION 'この注文には引き当てできません';
  END IF;
  IF v_order.status <> 'open' THEN
    RAISE EXCEPTION 'この注文は受付中ではありません';
  END IF;
  IF v_order.channel = 'direct' AND v_order.confirmed_at IS NULL THEN
    RAISE EXCEPTION '注文を確定してから引き当ててください';
  END IF;
  SELECT u.mgmt_no, u.status, u.sku_id, u.asset_class INTO v_unit FROM core.units u WHERE u.id = NEW.unit_id FOR UPDATE;
  IF v_unit.status NOT IN ('planned', 'assembling', 'inspecting', 'ready') OR v_unit.asset_class <> 'product' THEN
    RAISE EXCEPTION '% は引き当てられません', v_unit.mgmt_no;
  END IF;
  IF EXISTS (SELECT 1 FROM core.fba_shipment_units su JOIN core.fba_shipments s ON s.id = su.shipment_id
              WHERE su.unit_id = NEW.unit_id AND s.status <> 'cancelled') THEN
    RAISE EXCEPTION '% は FBA の納品に入っています', v_unit.mgmt_no;
  END IF;
  IF EXISTS (SELECT 1 FROM core.order_units WHERE unit_id = NEW.unit_id AND unlinked_at IS NULL AND order_id <> NEW.order_id) THEN
    RAISE EXCEPTION '% は、もう別の注文に結びついています', v_unit.mgmt_no;
  END IF;
  SELECT coalesce(sum(qty), 0) INTO v_need FROM core.order_lines WHERE order_id = NEW.order_id AND sku_id = v_unit.sku_id;
  SELECT count(*) INTO v_had FROM core.order_allocations a JOIN core.units u ON u.id = a.unit_id
   WHERE a.order_id = NEW.order_id AND a.released_at IS NULL AND u.sku_id = v_unit.sku_id;
  IF v_had >= v_need THEN
    RAISE EXCEPTION '注文の台数を超えて、または注文とちがう機種を引き当てようとしています';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_allocations_check BEFORE INSERT OR UPDATE OR DELETE ON core.order_allocations
  FOR EACH ROW EXECUTE FUNCTION core.order_allocations_check();

-- 引き当てた1台を、別の注文や FBA の納品に回さない
CREATE FUNCTION core.unit_allocated_elsewhere() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_no text;
BEGIN
  SELECT u.mgmt_no INTO v_no FROM core.order_allocations a JOIN core.units u ON u.id = a.unit_id
   WHERE a.unit_id = NEW.unit_id AND a.released_at IS NULL
     AND (TG_TABLE_NAME = 'fba_shipment_units' OR a.order_id <> (to_jsonb(NEW) ->> 'order_id')::bigint);
  IF v_no IS NOT NULL THEN
    RAISE EXCEPTION '% は、別の注文に引き当ててあります', v_no;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_units_allocated BEFORE INSERT ON core.order_units
  FOR EACH ROW EXECUTE FUNCTION core.unit_allocated_elsewhere();
CREATE TRIGGER fba_shipment_units_allocated BEFORE INSERT ON core.fba_shipment_units
  FOR EACH ROW EXECUTE FUNCTION core.unit_allocated_elsewhere();

-- 確保の数だけは、在庫に残す（p_unit は、いま部品を付けている個体。自分の分は使ってよい）
-- 在庫が確保の合計より少なくなったとき（部品の不良など）は、先に引き当てた注文から使える
CREATE FUNCTION core.assert_part_not_held(p_model bigint, p_unit bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_own   bigint;
  v_held  integer;
  v_stock integer;
  v_for   text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('part-hold:' || p_model));
  SELECT a.id INTO v_own FROM core.order_allocations a JOIN core.part_holds h ON h.allocation_id = a.id
   WHERE a.unit_id = p_unit AND a.released_at IS NULL AND h.part_model_id = p_model LIMIT 1;
  SELECT coalesce(sum(h.qty), 0), min(u.mgmt_no) INTO v_held, v_for
    FROM core.v_part_holds h JOIN core.units u ON u.id = h.unit_id
   WHERE h.part_model_id = p_model AND h.unit_id IS DISTINCT FROM p_unit
     AND (v_own IS NULL OR h.allocation_id < v_own);
  IF v_held = 0 THEN
    RETURN;
  END IF;
  SELECT count(*) INTO v_stock FROM core.part_items
   WHERE part_model_id = p_model AND status = 'in_stock' AND asset_class = 'parts_inventory';
  IF v_stock < v_held THEN
    RAISE EXCEPTION 'この部品は、注文の入った % のために確保してあります（ほかに使ってよい在庫がありません）', v_for;
  END IF;
END $$;

CREATE FUNCTION core.unit_parts_hold_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM core.assert_part_not_held((SELECT part_model_id FROM core.part_items WHERE id = NEW.part_item_id), NEW.unit_id);
  RETURN NEW;
END $$;
CREATE TRIGGER unit_parts_hold_check AFTER INSERT ON core.unit_parts
  FOR EACH ROW EXECUTE FUNCTION core.unit_parts_hold_check();

CREATE FUNCTION core.part_items_hold_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM core.assert_part_not_held(NEW.part_model_id, NULL);
  RETURN NEW;
END $$;
CREATE TRIGGER part_items_hold_check AFTER UPDATE OF status, asset_class ON core.part_items
  FOR EACH ROW WHEN (OLD.status = 'in_stock' AND OLD.asset_class = 'parts_inventory'
    AND (NEW.status IN ('sold', 'transferred') OR (NEW.status = 'in_stock' AND NEW.asset_class IN ('shooting', 'internal_use'))))
  EXECUTE FUNCTION core.part_items_hold_check();

-- 注文を取り消した・発送したら、引き当ては終わる
CREATE FUNCTION core.orders_release_allocations() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE core.order_allocations
     SET released_at = now(), release_reason = CASE NEW.status WHEN 'cancelled' THEN '注文の取り消し' ELSE '発送した' END
   WHERE order_id = NEW.id AND released_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_release_allocations AFTER UPDATE OF status ON core.orders
  FOR EACH ROW WHEN (OLD.status = 'open' AND NEW.status <> 'open') EXECUTE FUNCTION core.orders_release_allocations();

CREATE TRIGGER audit_order_allocations AFTER INSERT OR UPDATE OR DELETE ON core.order_allocations
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_part_holds AFTER INSERT OR UPDATE OR DELETE ON core.part_holds
  FOR EACH ROW EXECUTE FUNCTION audit.record('allocation_id');

GRANT SELECT, INSERT, UPDATE ON core.order_allocations TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.order_allocations_id_seq TO zb_app;
GRANT SELECT, INSERT ON core.part_holds TO zb_app;
GRANT SELECT ON core.v_part_holds TO zb_app;
GRANT SELECT ON core.order_allocations, core.part_holds, core.v_part_holds TO zb_pii, zb_auditor;

COMMIT;
