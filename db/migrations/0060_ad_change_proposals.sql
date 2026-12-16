-- =====================================================================
-- 広告の変更案（仕様書 F14）：プログラムが決まりで案を作り、代表が承認したら広告 API で反映する
--   ・この PR では、予算（予算切れで止まっている・赤字）と、停止・再開（在庫切れ・在庫が戻った）の案。
--     入札の上げ下げ・キーワードの追加と除外は、キーワードごとの実績を読むようになってから足す
--   ・案（proposed）→ 承認して反映（applied）・反映に失敗（failed）・見送り（rejected）・古くなった（expired）
--   ・反映・失敗・見送りは、だれが決めたかを残す。金額は円の整数
--   ・目標の ACOS は「損益分岐の ACOS × この割合（%）」。設定で変えられる
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_change_proposals (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('budget', 'pause', 'resume', 'bid', 'keyword_add', 'keyword_negative')),
  ad_product      text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  campaign_id     text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  ad_group_id     text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  target_id       text CHECK (target_id ~ '^[0-9]{1,30}$'),
  keyword         text CHECK (length(keyword) BETWEEN 1 AND 200),
  match_type      text CHECK (length(match_type) <= 60),
  current_value   integer CHECK (current_value >= 0),
  proposed_value  integer CHECK (proposed_value >= 0),
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),   -- プログラムが書く理由
  basis           jsonb NOT NULL DEFAULT '{}'::jsonb,                        -- 理由の数字（ACOS・広告費・在庫など）
  ai_note         text CHECK (length(ai_note) <= 2000),                      -- Claude の説明（あとで足す）
  status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'failed', 'rejected', 'expired')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_by      bigint REFERENCES core.users(id),
  decided_at      timestamptz,
  applied_at      timestamptz,
  error           text CHECK (length(error) <= 300),
  CHECK ((status IN ('applied', 'failed', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((status = 'applied') = (applied_at IS NOT NULL)),
  CHECK (kind NOT IN ('budget', 'bid') OR (current_value IS NOT NULL AND proposed_value IS NOT NULL AND proposed_value <> current_value)),
  CHECK (kind <> 'bid' OR target_id IS NOT NULL OR ad_group_id IS NOT NULL),
  CHECK (kind NOT IN ('keyword_add', 'keyword_negative') OR keyword IS NOT NULL)
);
-- 同じものへの案は、決まるまで1つだけ
CREATE UNIQUE INDEX ad_change_proposals_open ON core.ad_change_proposals
  (kind, campaign_id, coalesce(target_id, ''), coalesce(ad_group_id, ''), coalesce(keyword, ''), coalesce(match_type, ''))
  WHERE status = 'proposed';
CREATE INDEX ON core.ad_change_proposals (status, created_at DESC);
CREATE TRIGGER audit_ad_change_proposals AFTER INSERT OR UPDATE OR DELETE ON core.ad_change_proposals
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 決まったもの（反映・失敗・見送り）は書き換えない
CREATE FUNCTION core.ad_change_proposals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '広告の変更案は消せません';
  END IF;
  IF OLD.status IN ('applied', 'rejected', 'expired') THEN
    RAISE EXCEPTION '決まった広告の変更案は変えられません';
  END IF;
  IF OLD.status = 'failed' AND NEW.status NOT IN ('failed', 'applied') THEN
    RAISE EXCEPTION '反映に失敗した案は、反映し直すことしかできません';
  END IF;
  IF NEW.kind <> OLD.kind OR NEW.campaign_id <> OLD.campaign_id OR NEW.proposed_value IS DISTINCT FROM OLD.proposed_value
     OR NEW.current_value IS DISTINCT FROM OLD.current_value OR NEW.keyword IS DISTINCT FROM OLD.keyword THEN
    RAISE EXCEPTION '広告の変更案の中身は変えられません（新しい案を作ります）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_change_proposals_guard BEFORE UPDATE OR DELETE ON core.ad_change_proposals
  FOR EACH ROW EXECUTE FUNCTION core.ad_change_proposals_guard();

GRANT SELECT, INSERT, UPDATE ON core.ad_change_proposals TO zb_app;
GRANT SELECT ON core.ad_change_proposals TO zb_auditor;

INSERT INTO core.settings (key, value, description) VALUES
  ('ads_target_acos_ratio_pct', '80', '広告の目標 ACOS：損益分岐の ACOS に対する割合（%）');

COMMIT;
