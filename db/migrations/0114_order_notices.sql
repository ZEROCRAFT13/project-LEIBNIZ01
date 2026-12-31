-- =====================================================================
-- 注文の「問題が発生したとき」のお知らせと、お客様へのメールの文面の承認（仕様書 F16）
--   ・order_notices … 直販はお客様のページとメールに出す文。Amazon の自社出荷は社内の記録だけ
--     出した文は書き換えない（直すときは、終わりにして出し直す）。お客様の名前などは書かない
--   ・設定 order_mail_text … 代表が文面を確かめた版。コードの版とちがうあいだは、メールを送らない
-- =====================================================================
BEGIN;

CREATE TABLE core.order_notices (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint NOT NULL REFERENCES core.orders(id),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  ship_by     date,                                      -- 新しい発送予定日（変わるときだけ）
  posted_by   bigint NOT NULL REFERENCES core.users(id), -- 出した人（承認した人）
  posted_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by bigint REFERENCES core.users(id),
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
CREATE UNIQUE INDEX order_notices_open_uq ON core.order_notices (order_id) WHERE resolved_at IS NULL;
CREATE INDEX ON core.order_notices (order_id, posted_at DESC);

CREATE FUNCTION core.order_notices_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.resolved_at IS NOT NULL
     OR (NEW.order_id, NEW.body, NEW.ship_by, NEW.posted_by, NEW.posted_at) IS DISTINCT FROM (OLD.order_id, OLD.body, OLD.ship_by, OLD.posted_by, OLD.posted_at) THEN
    RAISE EXCEPTION '出したお知らせは変えられません（終わりにして、出し直してください）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_notices_guard BEFORE UPDATE OR DELETE ON core.order_notices
  FOR EACH ROW EXECUTE FUNCTION core.order_notices_guard();
CREATE TRIGGER audit_order_notices AFTER INSERT OR UPDATE OR DELETE ON core.order_notices
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
GRANT SELECT, INSERT, UPDATE ON core.order_notices TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.order_notices_id_seq TO zb_app;
GRANT SELECT ON core.order_notices TO zb_pii, zb_auditor;

INSERT INTO core.settings (key, value) VALUES ('order_mail_text', 'null'::jsonb);

COMMIT;
