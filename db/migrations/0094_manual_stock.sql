-- =====================================================================
-- 仕入れの記録がない部品を在庫に入れる（仕様書 F7「仕入れの記録がない部品」）
--   ・古い手持ちの部品や、仕入れのメールが追えない部品を、型番・数・1個の原価（税抜）で在庫に入れる
--   ・仕入れ（core.purchases）は作らない。口座の明細との照合にも、freee への登録候補にも出ない
--   ・manual_stock_entries：1回の登録＝1行。原価の決め方・理由・登録した人を残す。部品からは manual_entry_id でたどる
--   ・登録できるのは人だけ。中身は書き換えない。まちがいは取り消して（部品を消して）入れ直す
-- =====================================================================

BEGIN;

CREATE TABLE core.manual_stock_entries (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  part_model_id bigint NOT NULL REFERENCES core.part_models(id),
  qty           integer NOT NULL CHECK (qty BETWEEN 1 AND 999),
  unit_cost     bigint NOT NULL CHECK (unit_cost BETWEEN 0 AND 10000000),  -- 1個の原価（税抜）
  cost_source   text NOT NULL CHECK (cost_source IN ('last_purchase', 'manual')),  -- 直近の仕入れの原価のまま／手で入れた
  reason        text NOT NULL CHECK (reason IN ('old_parts', 'lost_record')),  -- 古い手持ち／仕入れの記録が追えない
  note          text CHECK (length(note) <= 200),
  created_by    bigint NOT NULL REFERENCES core.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_by  bigint REFERENCES core.users(id),
  cancelled_at  timestamptz,
  CHECK ((cancelled_by IS NULL) = (cancelled_at IS NULL))
);

ALTER TABLE core.part_items
  ADD COLUMN manual_entry_id bigint REFERENCES core.manual_stock_entries(id),
  ADD CONSTRAINT part_items_one_source CHECK (purchase_line_id IS NULL OR manual_entry_id IS NULL);
CREATE INDEX ON core.part_items (manual_entry_id) WHERE manual_entry_id IS NOT NULL;

-- 人だけが、自分の名前で登録・取り消しできる。変えられるのは取り消しの印だけで、部品が残っているうちは取り消せない
CREATE FUNCTION core.manual_stock_entries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_by bigint := CASE WHEN TG_OP = 'INSERT' THEN NEW.created_by ELSE NEW.cancelled_by END;
BEGIN
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user'
     OR v_by::text IS DISTINCT FROM nullif(current_setting('app.actor_user_id', true), '') THEN
    RAISE EXCEPTION '仕入れの記録がない部品を在庫に入れる・取り消すのは、人が自分の名前で行います';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION '取り消した登録は作れません';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.cancelled_at IS NOT NULL
     OR (to_jsonb(NEW) - 'cancelled_by' - 'cancelled_at') <> (to_jsonb(OLD) - 'cancelled_by' - 'cancelled_at') THEN
    RAISE EXCEPTION '在庫の登録は書き換えられません（登録 %）', OLD.id;
  END IF;
  IF EXISTS (SELECT 1 FROM core.part_items WHERE manual_entry_id = OLD.id) THEN
    RAISE EXCEPTION '部品が残っている登録は取り消せません（登録 %）', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER manual_stock_entries_guard BEFORE INSERT OR UPDATE ON core.manual_stock_entries
  FOR EACH ROW EXECUTE FUNCTION core.manual_stock_entries_guard();
CREATE TRIGGER manual_stock_entries_no_delete BEFORE DELETE ON core.manual_stock_entries
  FOR EACH ROW EXECUTE FUNCTION core.forbid_change();
CREATE TRIGGER audit_manual_stock_entries AFTER INSERT OR UPDATE ON core.manual_stock_entries
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 登録と、型番・原価がちがう部品や、登録した数より多い部品は入れられない
CREATE FUNCTION core.part_items_check_manual() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_e core.manual_stock_entries;
BEGIN
  SELECT * INTO v_e FROM core.manual_stock_entries WHERE id = NEW.manual_entry_id FOR UPDATE;
  IF v_e.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION '取り消した登録には部品を入れられません（登録 %）', NEW.manual_entry_id;
  END IF;
  IF v_e.part_model_id <> NEW.part_model_id OR v_e.unit_cost <> NEW.cost_excl_tax THEN
    RAISE EXCEPTION '在庫の登録と、型番か原価が違います（登録 %）', NEW.manual_entry_id;
  END IF;
  IF (SELECT count(*) FROM core.part_items WHERE manual_entry_id = NEW.manual_entry_id AND id <> NEW.id) >= v_e.qty THEN
    RAISE EXCEPTION '登録した数より多くは入れられません（登録 %）', NEW.manual_entry_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER part_items_check_manual BEFORE INSERT OR UPDATE OF manual_entry_id, part_model_id, cost_excl_tax
  ON core.part_items FOR EACH ROW WHEN (NEW.manual_entry_id IS NOT NULL)
  EXECUTE FUNCTION core.part_items_check_manual();

GRANT SELECT, INSERT ON core.manual_stock_entries TO zb_app;
GRANT UPDATE (cancelled_by, cancelled_at) ON core.manual_stock_entries TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.manual_stock_entries_id_seq TO zb_app;
GRANT SELECT ON core.manual_stock_entries TO zb_auditor;

COMMIT;
