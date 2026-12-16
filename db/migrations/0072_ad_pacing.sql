-- =====================================================================
-- 広告の自動運用：時間帯で入札を上げ下げする（仕様書 F14、CLAUDE.md ルール4の例外）
--   ・予算の使い具合（今日の予算の何%を使ったか）を毎時読んで残す（core.ad_budget_usage）。時間ごとの広告費の使われ方のデータになる
--   ・運用ルール（core.ad_pacing_rules）は代表が承認したときだけ動く。決める・変える・止めるのは人だけ
--     夕方〜夜（初期は 17〜23時）に入札を厚く、それ以外は絞る。入札は基本の入札の min_pct〜max_pct（初期 50〜150%）の範囲で、
--     1クリックの上限（max_bid）があればそれも超えない。停止はしない（絞るだけ）。予算の額は変えない（1日の上限は超えない）
--   ・基本の入札（core.ad_pacing_bases）：ルールを始めたときの入札。自動の変更はここからの割合で決める
--   ・自動の変更はすべて記録する（core.ad_auto_changes。理由・使い具合・割合・変えた数）
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_budget_usage (
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  captured_at  timestamptz NOT NULL,
  usage_pct    numeric(7,2) NOT NULL CHECK (usage_pct >= 0),
  budget       integer CHECK (budget >= 0),
  PRIMARY KEY (campaign_id, captured_at)
);
CREATE INDEX ON core.ad_budget_usage (captured_at DESC);

CREATE TABLE core.ad_pacing_rules (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status          text NOT NULL CHECK (status IN ('active', 'stopped')),
  peak_start_hour smallint NOT NULL CHECK (peak_start_hour BETWEEN 0 AND 23),
  peak_end_hour   smallint NOT NULL CHECK (peak_end_hour BETWEEN 1 AND 24),
  min_pct         smallint NOT NULL CHECK (min_pct BETWEEN 10 AND 100),
  max_pct         smallint NOT NULL CHECK (max_pct BETWEEN 100 AND 300),
  max_bid         integer CHECK (max_bid BETWEEN 2 AND 10000),
  approved_by     bigint NOT NULL REFERENCES core.users(id),
  approved_at     timestamptz NOT NULL DEFAULT now(),
  stopped_by      bigint REFERENCES core.users(id),
  stopped_at      timestamptz,
  CHECK (peak_end_hour > peak_start_hour),
  CHECK ((status = 'stopped') = (stopped_at IS NOT NULL AND stopped_by IS NOT NULL))
);
-- 動いているルールは1つだけ
CREATE UNIQUE INDEX ad_pacing_rules_one_active ON core.ad_pacing_rules ((true)) WHERE status = 'active';
CREATE TRIGGER audit_ad_pacing_rules AFTER INSERT OR UPDATE OR DELETE ON core.ad_pacing_rules
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE core.ad_pacing_campaigns (
  rule_id      bigint NOT NULL REFERENCES core.ad_pacing_rules(id),
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  PRIMARY KEY (rule_id, campaign_id)
);
CREATE TRIGGER audit_ad_pacing_campaigns AFTER INSERT OR UPDATE OR DELETE ON core.ad_pacing_campaigns
  FOR EACH ROW EXECUTE FUNCTION audit.record('rule_id');

CREATE TABLE core.ad_pacing_bases (
  rule_id      bigint NOT NULL REFERENCES core.ad_pacing_rules(id),
  target_id    text NOT NULL CHECK (target_id ~ '^[0-9]{1,30}$'),
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  base_bid     integer NOT NULL CHECK (base_bid BETWEEN 2 AND 10000),
  last_bid     integer CHECK (last_bid BETWEEN 2 AND 10000),
  set_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rule_id, target_id)
);

CREATE TABLE core.ad_auto_changes (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_id         bigint NOT NULL REFERENCES core.ad_pacing_rules(id),
  campaign_id     text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  at              timestamptz NOT NULL DEFAULT now(),
  hour_jst        smallint NOT NULL CHECK (hour_jst BETWEEN 0 AND 23),
  usage_pct       numeric(7,2),
  multiplier_pct  smallint NOT NULL CHECK (multiplier_pct BETWEEN 10 AND 300),
  targets_changed integer NOT NULL CHECK (targets_changed >= 0),
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  ok              boolean NOT NULL,
  error           text CHECK (length(error) <= 300)
);
CREATE INDEX ON core.ad_auto_changes (campaign_id, at DESC);
CREATE INDEX ON core.ad_auto_changes (at DESC);

-- ルールを始める・変える・止めるのは人だけ（自動の処理は読むだけ）。消さない
CREATE FUNCTION core.ad_pacing_rules_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '自動運用のルールは消せません（止めるだけです）';
  END IF;
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '自動運用のルールを始める・変える・止めるのは人だけです';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'stopped' THEN
    RAISE EXCEPTION '止めた自動運用のルールは動かせません（新しく始めてください）';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.peak_start_hour, NEW.peak_end_hour, NEW.min_pct, NEW.max_pct, NEW.max_bid, NEW.approved_by, NEW.approved_at)
       IS DISTINCT FROM (OLD.peak_start_hour, OLD.peak_end_hour, OLD.min_pct, OLD.max_pct, OLD.max_bid, OLD.approved_by, OLD.approved_at) THEN
    RAISE EXCEPTION '自動運用のルールの中身は変えられません（止めて、新しく始めてください）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_pacing_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_pacing_rules
  FOR EACH ROW EXECUTE FUNCTION core.ad_pacing_rules_guard();

CREATE FUNCTION core.ad_pacing_campaigns_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '自動運用の対象を決めるのは人だけです';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_pacing_campaigns_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_pacing_campaigns
  FOR EACH ROW EXECUTE FUNCTION core.ad_pacing_campaigns_guard();

-- 自動の変更の記録は書き換えない（追記のみ）
CREATE TRIGGER ad_auto_changes_append_only BEFORE UPDATE OR DELETE ON core.ad_auto_changes
  FOR EACH ROW EXECUTE FUNCTION core.forbid_change();

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements', 'gmail_purchases', 'amazon_ads', 'gmail_inbox', 'amazon_ads_hourly'));

GRANT SELECT, INSERT ON core.ad_budget_usage, core.ad_auto_changes TO zb_app;
GRANT SELECT, INSERT, UPDATE ON core.ad_pacing_rules, core.ad_pacing_campaigns, core.ad_pacing_bases TO zb_app;
GRANT DELETE ON core.ad_pacing_campaigns TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_pacing_rules_id_seq, core.ad_auto_changes_id_seq TO zb_app;
GRANT SELECT ON core.ad_budget_usage, core.ad_pacing_rules, core.ad_pacing_campaigns, core.ad_pacing_bases, core.ad_auto_changes TO zb_auditor;

COMMIT;
