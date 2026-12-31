-- =====================================================================
-- 自社商品と想定敵の広告（仕様書 F14）
--   ・想定敵の登録（core.ad_rivals）：当てる相手（target）と当てない相手（avoid）を、ASIN かブランド名で、全体かシリーズごとに持つ。
--     登録・外すのは人だけ。中身は書き換えず、外して入れ直す
--   ・下書きに目的（purpose）を持つ：own＝自社商品への広告、rival＝想定敵への広告。空はふつうの広告
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_rivals (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope       text NOT NULL CHECK (scope = 'all' OR scope ~ '^series:[0-9]{1,18}$'),   -- 全体か、出品台帳のシリーズ
  stance      text NOT NULL CHECK (stance IN ('target', 'avoid')),
  kind        text NOT NULL CHECK (kind IN ('asin', 'brand')),
  value       text NOT NULL,
  label       text NOT NULL DEFAULT '' CHECK (length(label) <= 100),
  active      boolean NOT NULL DEFAULT true,
  updated_by  bigint NOT NULL REFERENCES core.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'asin' AND value ~ '^B0[0-9A-Z]{8}$') OR (kind = 'brand' AND length(btrim(value)) BETWEEN 2 AND 40))
);
-- 同じ範囲で、同じ相手は1つだけ（当てる・当てないの両方にはできない）
CREATE UNIQUE INDEX ad_rivals_one ON core.ad_rivals (scope, kind, lower(value)) WHERE active;

CREATE FUNCTION core.ad_rivals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '想定敵の登録は消せません（外してください）';
  END IF;
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '想定敵を登録する・外すのは人だけです';
  END IF;
  IF TG_OP = 'UPDATE' AND (NOT OLD.active OR (NEW.scope, NEW.stance, NEW.kind, NEW.value, NEW.label) IS DISTINCT FROM (OLD.scope, OLD.stance, OLD.kind, OLD.value, OLD.label)) THEN
    RAISE EXCEPTION '想定敵の登録の中身は変えられません（外して入れ直してください）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_rivals_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_rivals FOR EACH ROW EXECUTE FUNCTION core.ad_rivals_guard();
CREATE TRIGGER audit_ad_rivals AFTER INSERT OR UPDATE OR DELETE ON core.ad_rivals FOR EACH ROW EXECUTE FUNCTION audit.record('id');
GRANT SELECT, INSERT, UPDATE ON core.ad_rivals TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_rivals_id_seq TO zb_app;
GRANT SELECT ON core.ad_rivals TO zb_auditor;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN purpose text CHECK (purpose IN ('own', 'rival')),
  ADD CONSTRAINT ad_campaign_drafts_purpose_sp CHECK (purpose IS NULL OR (ad_product = 'sp' AND targeting IN ('manual', 'product')));

-- 目的はあとから変えない（変更案の出し方が変わるため）
CREATE FUNCTION core.ad_campaign_drafts_purpose_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.purpose IS DISTINCT FROM OLD.purpose THEN
    RAISE EXCEPTION '広告の下書きの目的は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_campaign_drafts_purpose_guard BEFORE UPDATE ON core.ad_campaign_drafts FOR EACH ROW EXECUTE FUNCTION core.ad_campaign_drafts_purpose_guard();

COMMIT;
