-- =====================================================================
-- 直販の注文（仕様書 F16）。まずは手で登録する（販売サイトからの取り込みは後で足す）
--   ・流れ：登録 → 内容を確かめて「確定」（注文確定メール）→ 引き当て（0113）→ 組立・検品 → 発送（発送のメール）
--   ・発送の決まり（個体が注文の数だけ・送り状番号・運送会社）は、Amazon の自社出荷（0016）と同じものを使う
--   ・お客様のメールアドレスは core に置かない。pii.customer_profiles に暗号化して置き、注文との結びつきは pii.order_contacts に置く
--   ・進み具合のページは、注文番号ではなく、推測できない鍵で開く。鍵は、照合用のハッシュと、メールに書くための暗号文だけを置く
--   ・order_mails … お客様へ送ったメールの記録（ルール4：人がボタンを押したときだけ）。アドレスと本文は残さない
-- =====================================================================
BEGIN;

ALTER TABLE core.orders
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN confirmed_by bigint REFERENCES core.users(id),
  ADD CONSTRAINT orders_direct_no_format CHECK (channel <> 'direct' OR external_order_no ~ '^[0-9A-Z][0-9A-Z_-]{0,39}$'),
  ADD CONSTRAINT orders_direct_confirmed CHECK (channel <> 'direct' OR status NOT IN ('shipped', 'delivered', 'returned') OR confirmed_at IS NOT NULL),
  ADD CONSTRAINT orders_confirmed_by CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL));

-- 0016 と同じ。直販も対象にする
CREATE OR REPLACE FUNCTION core.orders_fbm_flow() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_short integer;
BEGIN
  IF NEW.is_fba OR NEW.channel NOT IN ('amazon', 'direct') THEN
    RETURN NEW;   -- FBA とそのほかの販路は、このトリガーの対象外
  END IF;
  IF OLD.confirmed_at IS NOT NULL AND NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN
    RAISE EXCEPTION '確定した注文の、確定の記録は変えられません';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.external_order_no <> OLD.external_order_no AND OLD.status <> 'open' THEN
      RAISE EXCEPTION '発送した注文の注文番号は変えられません';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status = 'open' AND NEW.status IN ('shipped', 'cancelled'))
       OR (OLD.status = 'shipped' AND NEW.status IN ('delivered', 'returned'))
       OR (OLD.status = 'delivered' AND NEW.status = 'returned')) THEN
    RAISE EXCEPTION '注文の状態は % から % には変えられません', OLD.status, NEW.status;
  END IF;

  IF NEW.status = 'shipped' THEN
    IF NEW.channel = 'direct' AND NEW.confirmed_at IS NULL THEN
      RAISE EXCEPTION '注文を確定してから発送してください';
    END IF;
    -- 注文の数だけ個体が結びつき、全部に送り状番号がある
    SELECT count(*) INTO v_short
      FROM core.order_lines l
     WHERE l.order_id = NEW.id
       AND (SELECT count(*) FROM core.order_units ou JOIN core.units u ON u.id = ou.unit_id
             WHERE ou.order_id = NEW.id AND ou.unlinked_at IS NULL AND ou.link_method = 'shipping'
               AND u.sku_id = l.sku_id) < l.qty;
    IF v_short > 0 THEN
      RAISE EXCEPTION 'まだ個体が結びついていない商品があります';
    END IF;
    IF EXISTS (SELECT 1 FROM core.order_units WHERE order_id = NEW.id AND unlinked_at IS NULL
                AND link_method = 'shipping' AND tracking_no IS NULL) THEN
      RAISE EXCEPTION '送り状番号が入っていない箱があります';
    END IF;
    IF NEW.carrier IS NULL THEN
      RAISE EXCEPTION '運送会社を選んでください';
    END IF;
    IF NEW.shipped_at IS NULL THEN
      NEW.shipped_at := now();
    END IF;
    UPDATE core.units u
       SET status = 'shipped', shipped_at = NEW.shipped_at, ship_destination = 'customer'
      FROM core.order_units ou
     WHERE ou.order_id = NEW.id AND ou.unit_id = u.id AND ou.unlinked_at IS NULL AND ou.link_method = 'shipping';
  ELSIF NEW.status = 'cancelled' THEN
    IF EXISTS (SELECT 1 FROM core.order_units WHERE order_id = NEW.id AND unlinked_at IS NULL AND link_method = 'shipping') THEN
      RAISE EXCEPTION '結びついている個体を外してから取り消してください';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- お客様と、進み具合のページの鍵。アドレスを直したら鍵も作り直す（まちがえて送った相手に、ページを見せ続けない）
CREATE TABLE pii.order_contacts (
  order_id    bigint PRIMARY KEY REFERENCES core.orders(id),
  customer_id bigint NOT NULL REFERENCES core.customers(id),
  token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  token_enc   bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON pii.order_contacts (customer_id);
CREATE TRIGGER order_contacts_touch BEFORE UPDATE ON pii.order_contacts
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
CREATE TRIGGER audit_order_contacts AFTER INSERT OR UPDATE OR DELETE ON pii.order_contacts
  FOR EACH ROW EXECUTE FUNCTION audit.record('order_id');
GRANT SELECT, INSERT, UPDATE, DELETE ON pii.order_contacts TO zb_pii;

CREATE TABLE core.order_mails (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint NOT NULL REFERENCES core.orders(id),
  kind        text NOT NULL CHECK (kind IN ('confirmed', 'shipped', 'notice')),
  approved_by bigint NOT NULL REFERENCES core.users(id),   -- ボタンを押した人
  approved_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  CHECK ((finished_at IS NULL) = (ok IS NULL))
);
CREATE INDEX ON core.order_mails (order_id, approved_at DESC);
CREATE FUNCTION core.order_mails_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '送ったメールの記録は消せません';
  END IF;
  IF OLD.finished_at IS NOT NULL OR NEW.order_id <> OLD.order_id OR NEW.kind <> OLD.kind
     OR NEW.approved_by <> OLD.approved_by OR NEW.approved_at <> OLD.approved_at THEN
    RAISE EXCEPTION '送ったメールの記録は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_mails_guard BEFORE UPDATE OR DELETE ON core.order_mails
  FOR EACH ROW EXECUTE FUNCTION core.order_mails_guard();
CREATE TRIGGER audit_order_mails AFTER INSERT OR UPDATE OR DELETE ON core.order_mails
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
GRANT SELECT, INSERT, UPDATE ON core.order_mails TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.order_mails_id_seq TO zb_app;
GRANT SELECT ON core.order_mails TO zb_pii, zb_auditor;

COMMIT;
