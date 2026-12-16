-- =====================================================================
-- 広告の1日の上限（仕様書 F14、CLAUDE.md ルール4）
--   ・配信中のキャンペーンの1日の予算の合計を、この額より上にしない。予算を上げる案・再開・新しい広告の作成・自動運用で守る
--   ・決める・変えるのは人だけ（app.actor_kind = 'user'）。自動の処理（system・ai）は変えられない。消せない（取り払えない）
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_budget_cap (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  daily_cap   integer NOT NULL CHECK (daily_cap BETWEEN 100 AND 1000000),
  set_by      bigint NOT NULL REFERENCES core.users(id),
  set_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_ad_budget_cap AFTER INSERT OR UPDATE OR DELETE ON core.ad_budget_cap
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE FUNCTION core.ad_budget_cap_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '広告の1日の上限は消せません（額を変えるだけです）';
  END IF;
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '広告の1日の上限を決める・変えるのは人だけです';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_budget_cap_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_budget_cap
  FOR EACH ROW EXECUTE FUNCTION core.ad_budget_cap_guard();

GRANT SELECT, INSERT, UPDATE ON core.ad_budget_cap TO zb_app;
GRANT SELECT ON core.ad_budget_cap TO zb_auditor;

COMMIT;
