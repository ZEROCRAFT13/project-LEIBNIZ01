-- =====================================================================
-- セール（広告運用 追加設計書 7章。仕様書 F14）
--   ・代表が登録して承認したセールの期間だけ、入札に倍率を掛ける（時間帯の自動運用と同じ1つの処理で：基本の入札 × 時間帯の割合 × セールの倍率）。
--     1クリックの上限・広告の1日の上限は超えない（CLAUDE.md ルール4の例外：代表が承認したセールの設定と期間の範囲）
--   ・1日の予算の上乗せと戻しは自動にしない：変更案（予算）を作り、代表が承認して反映する（代表の決定）
--   ・セールの日は、ふだんの判定の集計から外す（成約率が上がるため）
--   ・登録・承認・取り消しは人だけ。始まった・終わったの記録はシステム
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_sales (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  campaign_ids     text[] NOT NULL CHECK (cardinality(campaign_ids) BETWEEN 1 AND 50),
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '31 days'),
  bid_pct          smallint NOT NULL CHECK (bid_pct BETWEEN 100 AND 200),
  budget_add       integer NOT NULL DEFAULT 0 CHECK (budget_add BETWEEN 0 AND 1000000),   -- 1キャンペーンあたりの1日の予算の上乗せ（円。承認して反映）
  status           text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'approved', 'active', 'ended', 'cancelled', 'blocked')),
  block_reason     text CHECK (length(block_reason) <= 300),
  created_by       bigint NOT NULL REFERENCES core.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  approved_by      bigint REFERENCES core.users(id),
  approved_at      timestamptz,
  started_at       timestamptz,
  ended_at         timestamptz,
  CHECK (status IN ('registered', 'cancelled') OR approved_at IS NOT NULL)
);
CREATE INDEX ON core.ad_sales (status, starts_at);

CREATE FUNCTION core.ad_sales_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE kind text := coalesce(current_setting('app.actor_kind', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'セールは消せません（取り消しにします）';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF kind <> 'user' THEN RAISE EXCEPTION 'セールを登録するのは人だけです'; END IF;
    IF NEW.status <> 'registered' THEN RAISE EXCEPTION 'セールは登録の状態で作ります'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.name, NEW.campaign_ids, NEW.starts_at, NEW.ends_at, NEW.bid_pct, NEW.budget_add, NEW.created_by)
     IS DISTINCT FROM (OLD.name, OLD.campaign_ids, OLD.starts_at, OLD.ends_at, OLD.bid_pct, OLD.budget_add, OLD.created_by) THEN
    RAISE EXCEPTION 'セールの中身は変えられません（取り消して登録し直してください）';
  END IF;
  -- 承認・取り消しは人だけ。始まった・終わった・始められなかったはシステム
  IF NEW.status IN ('approved', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status AND kind <> 'user' THEN
    RAISE EXCEPTION 'セールを承認・取り消しするのは人だけです';
  END IF;
  IF OLD.status IN ('ended', 'cancelled', 'blocked') THEN
    RAISE EXCEPTION '終わった・取り消した・始められなかったセールは変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_sales_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_sales FOR EACH ROW EXECUTE FUNCTION core.ad_sales_guard();
CREATE TRIGGER audit_ad_sales AFTER INSERT OR UPDATE OR DELETE ON core.ad_sales FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, UPDATE ON core.ad_sales TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_sales_id_seq TO zb_app;
GRANT SELECT ON core.ad_sales TO zb_auditor;

COMMIT;
