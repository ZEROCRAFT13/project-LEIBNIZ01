-- =====================================================================
-- 広告の運用：代表が画面からキャンペーンを直す（名前・1日の予算・停止・再開・削除）
--   ・変更案の表（0060）に、代表が自分で決めた変更も残す（origin = 'manual'）。反映の結果（反映した・失敗）だけを残し、案のままにはしない
--   ・名前を変える（rename：new_name）、削除（archive：Amazon ではアーカイブ。元に戻せない）を足す
--   ・プログラムの案（origin = 'rule'）は今までどおり。名前・削除の案はプログラムは作らない
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_change_proposals
  DROP CONSTRAINT ad_change_proposals_kind_check,
  ADD CONSTRAINT ad_change_proposals_kind_check CHECK (kind IN ('budget', 'pause', 'resume', 'bid', 'keyword_add', 'keyword_negative', 'rename', 'archive')),
  ADD COLUMN origin text NOT NULL DEFAULT 'rule' CHECK (origin IN ('rule', 'manual')),
  ADD COLUMN new_name text CHECK (length(new_name) BETWEEN 1 AND 128),
  ADD CONSTRAINT ad_change_proposals_rename_name CHECK ((kind = 'rename') = (new_name IS NOT NULL)),
  ADD CONSTRAINT ad_change_proposals_manual_kinds CHECK (kind NOT IN ('rename', 'archive') OR origin = 'manual'),
  -- 代表の変更は、押したときに決まる（反映した・失敗した）
  ADD CONSTRAINT ad_change_proposals_manual_decided CHECK (origin = 'rule' OR status IN ('applied', 'failed'));

-- 中身を変えない決まりに、名前と出どころを足す（0060 の決まりを置き換える）
CREATE OR REPLACE FUNCTION core.ad_change_proposals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '広告の変更案は消せません';
  END IF;
  IF OLD.status IN ('applied', 'rejected', 'expired') THEN
    RAISE EXCEPTION '決まった広告の変更案は変えられません';
  END IF;
  IF OLD.origin = 'manual' THEN
    RAISE EXCEPTION '代表の変更の記録は変えられません（やり直すときは新しく変えます）';
  END IF;
  IF OLD.status = 'failed' AND NEW.status NOT IN ('failed', 'applied') THEN
    RAISE EXCEPTION '反映に失敗した案は、反映し直すことしかできません';
  END IF;
  IF NEW.kind <> OLD.kind OR NEW.campaign_id <> OLD.campaign_id OR NEW.proposed_value IS DISTINCT FROM OLD.proposed_value
     OR NEW.current_value IS DISTINCT FROM OLD.current_value OR NEW.keyword IS DISTINCT FROM OLD.keyword
     OR NEW.origin <> OLD.origin OR NEW.new_name IS DISTINCT FROM OLD.new_name THEN
    RAISE EXCEPTION '広告の変更案の中身は変えられません（新しい案を作ります）';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
