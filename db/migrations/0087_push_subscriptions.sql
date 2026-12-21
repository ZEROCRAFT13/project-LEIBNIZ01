-- =====================================================================
-- スマホへの知らせ（Web プッシュ。広告運用 追加設計書 7章）
--   ・push_subscriptions：知らせを受け取る端末（ブラウザが出す宛先と鍵）。本人がその端末で「知らせを受け取る」を押して登録する
--     お客様ではなく社内の人の端末なので core に置く。宛先の鍵は監査ログに値を残さない（列名だけ）
--   ・push_deliveries：至急の ToDo を知らせたかの記録（同じ ToDo を二度知らせない）
--   ・送る中身は ToDo の題名だけ（個人情報を入れない）。外の人には送らない（CLAUDE.md ルール4の対象外：社内の通知）
-- =====================================================================
BEGIN;

CREATE TABLE core.push_subscriptions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES core.users(id),
  endpoint      text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh        text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{40,200}$'),
  auth          text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{10,100}$'),
  label         text CHECK (length(label) <= 100),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_ok_at    timestamptz,
  failed_count  integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0)
);
CREATE INDEX ON core.push_subscriptions (user_id);

-- 監査ログ：宛先と鍵の値は残さない（だれが・いつ登録した・消したかだけ）
CREATE FUNCTION audit.record_push_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_row record := coalesce(NEW, OLD);
BEGIN
  INSERT INTO audit.log (actor_kind, actor_user_id, table_name, row_id, action, changed_columns, before, after)
  VALUES (coalesce(nullif(current_setting('app.actor_kind', true), ''), 'system'), nullif(current_setting('app.actor_user_id', true), '')::bigint,
          'core.push_subscriptions', v_row.id::text, TG_OP, ARRAY['user_id', 'label'],
          CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('user_id', OLD.user_id, 'label', OLD.label) END,
          CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('user_id', NEW.user_id, 'label', NEW.label) END);
  RETURN v_row;
END $$;
CREATE TRIGGER audit_push_subscriptions AFTER INSERT OR DELETE ON core.push_subscriptions FOR EACH ROW EXECUTE FUNCTION audit.record_push_subscription();

CREATE TABLE core.push_deliveries (
  task_id    bigint PRIMARY KEY REFERENCES core.tasks(id),
  sent_at    timestamptz NOT NULL DEFAULT now(),
  devices    integer NOT NULL CHECK (devices >= 0),
  delivered  integer NOT NULL CHECK (delivered >= 0)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON core.push_subscriptions TO zb_app;
GRANT SELECT, INSERT ON core.push_deliveries TO zb_app;
GRANT SELECT ON core.push_deliveries TO zb_auditor;
GRANT SELECT (id, user_id, label, created_at, last_ok_at, failed_count) ON core.push_subscriptions TO zb_auditor;

COMMIT;
