-- =====================================================================
-- 製品登録とお問い合わせで預かった個人情報を、保管期間が過ぎたら消す（仕様書 F4・8章）
--   ・消すもの：メールアドレス、お客様用のログイン、製品のページのお問い合わせの本文・件名・相手
--   ・残すもの：お客様番号・登録・保証（どなたのものか分からない形になる）
--   ・期間は設定 customer_retention_months（保証の終わりと最後の利用の、遅いほうから何か月）
-- =====================================================================
BEGIN;

INSERT INTO core.settings (key, value) VALUES ('customer_retention_months', '12'::jsonb);

-- 個人情報を消した日時。消したお客様は、元に戻せない
ALTER TABLE core.customers ADD COLUMN erased_at timestamptz;
GRANT UPDATE (erased_at) ON core.customers TO zb_pii;

CREATE FUNCTION core.customers_erased_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.erased_at IS NOT NULL AND NEW.erased_at IS DISTINCT FROM OLD.erased_at THEN
    RAISE EXCEPTION '個人情報を消した記録は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_erased_guard BEFORE UPDATE ON core.customers
  FOR EACH ROW EXECUTE FUNCTION core.customers_erased_guard();

-- 届いた・送ったメッセージの本文は、変えられない・消せない（0066）。個人情報を消したお客様の、製品のページの分だけ消せる
CREATE OR REPLACE FUNCTION pii.message_bodies_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text; erased boolean;
BEGIN
  SELECT m.status, cv.channel = 'page' AND cu.erased_at IS NOT NULL INTO st, erased
    FROM core.messages m JOIN core.conversations cv ON cv.id = m.conversation_id LEFT JOIN core.customers cu ON cu.id = cv.customer_id
   WHERE m.id = OLD.message_id;
  IF st IN ('sent', 'received', 'approved') AND NOT (TG_OP = 'DELETE' AND coalesce(erased, false)) THEN
    RAISE EXCEPTION '送った・送る途中の返信と、届いたメッセージの本文は変えられません';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

COMMIT;
