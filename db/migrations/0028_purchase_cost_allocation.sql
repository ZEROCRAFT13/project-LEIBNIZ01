-- =====================================================================
-- 国内の仕入れの送料・手数料を、部品の原価に振り分ける（仕様書 F7「原価（管理会計）」）
--   ・purchase_lines.alloc_excl_tax：部品の行に振り分けた諸費用（税抜）。部品以外の行（送料など）は 0
--     金額で振り分け、円未満は切り捨て、余った円は端数の大きい行から1円ずつ（アプリが計算する）
--   ・part_items.alloc_cost：部品1個に振り分けた諸費用（税抜）。入荷のときに DB が決める
--     （その行の残りを、残りの個数で割って切り上げ。全部入荷すると行の額とぴったり合う）
--   ・部品1個の原価（税抜）＝ cost_excl_tax ＋ alloc_cost
--   ・すでにある仕入れと入荷済みの部品にも、同じ決まりで振り分ける
-- =====================================================================

BEGIN;

ALTER TABLE core.purchase_lines
  ADD COLUMN alloc_excl_tax bigint NOT NULL DEFAULT 0 CHECK (alloc_excl_tax >= 0),
  ADD CONSTRAINT purchase_lines_alloc_parts_only CHECK (part_model_id IS NOT NULL OR alloc_excl_tax = 0);
ALTER TABLE core.part_items
  ADD COLUMN alloc_cost bigint NOT NULL DEFAULT 0 CHECK (alloc_cost >= 0);

-- すでにある仕入れ：部品の行に、税抜の金額で振り分ける（金額がすべて 0 なら数で）
WITH extra AS (
  SELECT purchase_id, sum(qty * (unit_price - unit_tax))::numeric AS e
    FROM core.purchase_lines WHERE part_model_id IS NULL GROUP BY purchase_id
), w AS (
  SELECT l.id, l.purchase_id,
         CASE WHEN sum(l.qty * (l.unit_price - l.unit_tax)) OVER (PARTITION BY l.purchase_id) > 0
              THEN l.qty * (l.unit_price - l.unit_tax) ELSE l.qty END::numeric AS w
    FROM core.purchase_lines l WHERE l.part_model_id IS NOT NULL
), s AS (
  SELECT w.id, w.purchase_id, x.e,
         div(x.e * w.w, sum(w.w) OVER (PARTITION BY w.purchase_id)) AS base,
         mod(x.e * w.w, sum(w.w) OVER (PARTITION BY w.purchase_id)) AS rem
    FROM w JOIN extra x USING (purchase_id)
), r AS (
  SELECT id, base, e - sum(base) OVER (PARTITION BY purchase_id) AS left_over,
         row_number() OVER (PARTITION BY purchase_id ORDER BY rem DESC, id) AS rk
    FROM s
)
UPDATE core.purchase_lines l
   SET alloc_excl_tax = (r.base + CASE WHEN r.rk <= r.left_over THEN 1 ELSE 0 END)::bigint
  FROM r WHERE l.id = r.id;

-- すでに入荷した部品：入荷した順に、1個あたりの額（余りは先の部品から1円ずつ）
WITH x AS (
  SELECT i.id, l.alloc_excl_tax AS a, l.qty,
         row_number() OVER (PARTITION BY i.purchase_line_id ORDER BY i.id) AS k
    FROM core.part_items i JOIN core.purchase_lines l ON l.id = i.purchase_line_id
   WHERE l.alloc_excl_tax > 0
)
UPDATE core.part_items p
   SET alloc_cost = x.a / x.qty + CASE WHEN x.k <= x.a % x.qty THEN 1 ELSE 0 END
  FROM x WHERE p.id = x.id;

-- 入荷のときに1個分を決める。part_items_check_line（明細の行を押さえ、数を確かめる）のあとに動く
CREATE FUNCTION core.part_items_set_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_alloc bigint;
  v_qty   integer;
  v_given bigint;
  v_count integer;
  v_rest  bigint;
  v_left  integer;
BEGIN
  IF NEW.purchase_line_id IS NULL THEN
    NEW.alloc_cost := 0;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.purchase_line_id IS NOT DISTINCT FROM OLD.purchase_line_id THEN
    NEW.alloc_cost := OLD.alloc_cost;  -- 振り分けた額は、ひもづけが変わらない限りそのまま
    RETURN NEW;
  END IF;
  SELECT alloc_excl_tax, qty INTO v_alloc, v_qty FROM core.purchase_lines WHERE id = NEW.purchase_line_id;
  SELECT coalesce(sum(alloc_cost), 0), count(*) INTO v_given, v_count
    FROM core.part_items WHERE purchase_line_id = NEW.purchase_line_id AND id <> NEW.id;
  v_rest := greatest(v_alloc - v_given, 0);
  v_left := v_qty - v_count;
  IF v_left <= 0 THEN
    NEW.alloc_cost := 0;
  ELSE
    NEW.alloc_cost := v_rest / v_left + CASE WHEN v_rest % v_left > 0 THEN 1 ELSE 0 END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER part_items_set_alloc BEFORE INSERT OR UPDATE OF purchase_line_id
  ON core.part_items FOR EACH ROW EXECUTE FUNCTION core.part_items_set_alloc();

-- 仕入れごとに、部品の行に振り分けた額の合計＝送料などの行の税抜の合計（部品の行があるとき）
CREATE FUNCTION core.purchase_lines_check_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_purchase bigint;
  v_parts    bigint;
  v_extra    bigint;
  v_alloc    bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_purchase := OLD.purchase_id;
  ELSE
    v_purchase := NEW.purchase_id;
  END IF;
  SELECT count(*) FILTER (WHERE part_model_id IS NOT NULL),
         coalesce(sum(qty * (unit_price - unit_tax)) FILTER (WHERE part_model_id IS NULL), 0),
         coalesce(sum(alloc_excl_tax), 0)
    INTO v_parts, v_extra, v_alloc
    FROM core.purchase_lines WHERE purchase_id = v_purchase;
  IF v_parts > 0 AND v_alloc <> v_extra THEN
    RAISE EXCEPTION '送料などの振り分けが合いません（仕入れ %：送料など %円、振り分け %円）', v_purchase, v_extra, v_alloc;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_lines_check_alloc AFTER INSERT OR UPDATE OR DELETE ON core.purchase_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.purchase_lines_check_alloc();

COMMIT;
