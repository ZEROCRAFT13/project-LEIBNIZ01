-- 自社の情報（納品書・請求書に載せる。1行だけ）。
--   ・会社の名前・住所・電話・メールは「お客様の個人情報」ではなく、書類を出す側（自社）の情報なので core に置く
--   ・インボイスの登録番号は、登録していれば入れる（入れていなければ請求書に載せない）
--   ・振込先は1行の文字で持つ（銀行・支店・種別・番号・名義）
BEGIN;

CREATE TABLE core.company_profile (
  id                 integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  postal_code        text CHECK (postal_code ~ '^[0-9]{3}-[0-9]{4}$'),
  address            text CHECK (length(address) BETWEEN 1 AND 200),
  phone              text CHECK (phone ~ '^[0-9]{2,5}-[0-9]{1,4}-[0-9]{3,4}$'),
  email              text CHECK (email ~ '^[^@\s]+@[^@\s]+$' AND length(email) <= 200),
  invoice_reg_no     text CHECK (invoice_reg_no ~ '^T[0-9]{13}$'),
  bank_account       text CHECK (length(bank_account) BETWEEN 1 AND 200),
  payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 120),  -- 支払期限＝請求日から何日
  updated_by         bigint NOT NULL REFERENCES core.users(id),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_company_profile AFTER INSERT OR UPDATE OR DELETE ON core.company_profile
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, UPDATE ON core.company_profile TO zb_app;
GRANT SELECT ON core.company_profile TO zb_pii, zb_auditor;

COMMIT;
