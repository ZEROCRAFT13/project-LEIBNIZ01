-- =====================================================================
-- 国内の仕入れを freee に記帳する（仕様書 F8「freee への記帳」）
--   ・ZERO-BIT が取引の下書きを作り、人が「freee への記帳」の画面で確かめてから登録する（ルール4）
--   ・同じ元データからは1つの取引しか作らない（freee_deals の (source_type, source_id) は1つ）。
--     登録したら freee の取引の番号を残す。送ったか分からないとき（通信が切れた）は unknown にして、
--     freee で確かめるまで次を送らない
--   ・科目・税区分・部門は事業所ごとに選んで持つ（freee_settings）
--   ・0001 で置いた core.deals（使っていない）は、この形に作り直す
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.deals) THEN
    RAISE EXCEPTION '0001 の core.deals に行があります。中身を確かめてから流し直してください';
  END IF;
END $$;
DROP TABLE core.deals;

-- 事業所ごとの選択（勘定科目・税区分・部門の freee の ID と、画面に出す名前）
CREATE TABLE core.freee_settings (
  company_id bigint NOT NULL CHECK (company_id > 0),
  key        text NOT NULL CHECK (key IN ('purchase_account_item', 'purchase_tax_code', 'section_manufacturing')),
  value      bigint NOT NULL,
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);
CREATE TRIGGER audit_freee_settings AFTER INSERT OR UPDATE OR DELETE ON core.freee_settings
  FOR EACH ROW EXECUTE FUNCTION audit.record('key');

-- freee に送った取引
CREATE TABLE core.freee_deals (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_type   text NOT NULL CHECK (source_type IN ('purchase')),
  source_id     bigint NOT NULL,
  company_id    bigint NOT NULL CHECK (company_id > 0),
  status        text NOT NULL CHECK (status IN ('sending', 'registered', 'unknown')),
  freee_deal_id bigint UNIQUE CHECK (freee_deal_id > 0),
  issue_date    date NOT NULL,
  amount        bigint NOT NULL CHECK (amount >= 0),
  settled       boolean NOT NULL,             -- 支払い済み（決済あり）で登録したか
  payload       jsonb NOT NULL,                -- freee に送った中身（金額と説明。秘密の値は入れない）
  error         text CHECK (length(error) <= 300),
  created_by    bigint NOT NULL REFERENCES core.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  registered_at timestamptz,
  UNIQUE (source_type, source_id),
  CHECK ((status = 'registered') = (freee_deal_id IS NOT NULL AND registered_at IS NOT NULL))
);
CREATE TRIGGER audit_freee_deals AFTER INSERT OR UPDATE OR DELETE ON core.freee_deals
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 登録した取引は消さない・元データを変えない
CREATE FUNCTION core.freee_deals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'registered' THEN
      RAISE EXCEPTION 'freee に登録した取引の記録は消せません（取引 %）', OLD.freee_deal_id;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'registered' THEN
    RAISE EXCEPTION 'freee に登録した取引の記録は変えられません（直しは freee で行います）';
  END IF;
  IF (NEW.source_type, NEW.source_id, NEW.company_id) IS DISTINCT FROM (OLD.source_type, OLD.source_id, OLD.company_id) THEN
    RAISE EXCEPTION '取引の元データは変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freee_deals_guard BEFORE UPDATE OR DELETE ON core.freee_deals
  FOR EACH ROW EXECUTE FUNCTION core.freee_deals_guard();

GRANT SELECT, INSERT, UPDATE ON core.freee_settings TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.freee_deals TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.freee_deals_id_seq TO zb_app;
GRANT SELECT ON core.freee_settings, core.freee_deals TO zb_auditor;

COMMIT;
