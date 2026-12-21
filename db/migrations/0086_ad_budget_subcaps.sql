-- =====================================================================
-- 広告の1日の上限の内訳：PC と小物それぞれの上限（広告運用 追加設計書 14章。仕様書 F14、CLAUDE.md ルール4）
--   ・片方がもう片方の予算を使い切らないように、配信中のキャンペーンの1日の予算の合計を、まとまり（PC／小物）ごとにも上限で止める
--   ・全体の上限（core.ad_budget_cap）と同じく、決める・変えるのは人だけ。自動の処理は変えられず、消せない
--   ・決めていないまとまりは、全体の上限だけで止める
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_budget_subcaps (
  grp        text PRIMARY KEY CHECK (grp IN ('pc', 'parts')),
  daily_cap  integer NOT NULL CHECK (daily_cap BETWEEN 100 AND 1000000),
  set_by     bigint NOT NULL REFERENCES core.users(id),
  set_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_ad_budget_subcaps AFTER INSERT OR UPDATE OR DELETE ON core.ad_budget_subcaps FOR EACH ROW EXECUTE FUNCTION audit.record('grp');
-- 全体の上限と同じ守り（人だけ・消せない）
CREATE TRIGGER ad_budget_subcaps_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_budget_subcaps FOR EACH ROW EXECUTE FUNCTION core.ad_budget_cap_guard();

GRANT SELECT, INSERT, UPDATE ON core.ad_budget_subcaps TO zb_app;
GRANT SELECT ON core.ad_budget_subcaps TO zb_auditor;

COMMIT;
