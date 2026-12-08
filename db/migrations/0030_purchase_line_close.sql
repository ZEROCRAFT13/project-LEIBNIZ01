-- =====================================================================
-- 届かなかった分（欠品・キャンセル）を、明細ごとに数を入れて閉じる（仕様書 F3）
--   ・purchase_lines.closed_qty：届かないと決めた数。closed_reason：shortage（欠品）／cancelled（キャンセル）
--   ・入荷できる数は qty − closed_qty まで
--   ・入荷した数＋閉じた数がそろえば、その行は終わり。全部の行が終われば「在庫反映済み」
--     （1個も届かずに全部閉じたら「取消」）
--   ・送料などの振り分け（0028）は、届く数で分け直す（届かない部品に原価を残さない）
--     1個も届かずに閉じた行の分は、どの部品にも乗らない
-- =====================================================================

BEGIN;

ALTER TABLE core.purchase_lines
  ADD COLUMN closed_qty    integer NOT NULL DEFAULT 0,
  ADD COLUMN closed_reason text CHECK (closed_reason IN ('shortage','cancelled')),
  ADD COLUMN closed_at     timestamptz,
  ADD CONSTRAINT purchase_lines_closed_range CHECK (closed_qty >= 0 AND closed_qty <= qty),
  ADD CONSTRAINT purchase_lines_closed_pair CHECK ((closed_qty > 0) = (closed_reason IS NOT NULL AND closed_at IS NOT NULL)),
  ADD CONSTRAINT purchase_lines_closed_parts_only CHECK (part_model_id IS NOT NULL OR closed_qty = 0);

-- 入荷できる数を、閉じた分だけ減らす（0005 の確かめ方を置き換え）
CREATE OR REPLACE FUNCTION core.part_items_check_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_line   record;
  v_count  integer;
BEGIN
  IF NEW.purchase_line_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.purchase_line_id IS NOT DISTINCT FROM OLD.purchase_line_id
     AND NEW.part_model_id = OLD.part_model_id THEN
    RETURN NEW;  -- ひもづけが変わらない更新（状態や棚番の変更）は確かめなくてよい
  END IF;

  -- 同時に入荷しても数を超えないよう、明細の行を押さえてから数える
  SELECT l.part_model_id, l.qty, l.closed_qty, p.status AS purchase_status
    INTO v_line
    FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id
   WHERE l.id = NEW.purchase_line_id
     FOR UPDATE OF l;

  IF v_line.purchase_status = 'cancelled' THEN
    RAISE EXCEPTION '取り消した仕入れには入荷できません（明細 %）', NEW.purchase_line_id;
  END IF;
  IF v_line.part_model_id IS DISTINCT FROM NEW.part_model_id THEN
    RAISE EXCEPTION '仕入れの明細と型番が違います（明細 %）', NEW.purchase_line_id;
  END IF;

  SELECT count(*) INTO v_count
    FROM core.part_items
   WHERE purchase_line_id = NEW.purchase_line_id AND id <> NEW.id;
  IF v_count >= v_line.qty - v_line.closed_qty THEN
    IF v_line.closed_qty > 0 THEN
      RAISE EXCEPTION '仕入れの数（%個、うち届かない分 %個）より多くは入荷できません', v_line.qty, v_line.closed_qty;
    END IF;
    RAISE EXCEPTION '仕入れの数（%個）より多くは入荷できません', v_line.qty;
  END IF;
  RETURN NEW;
END $$;

-- 1個分の振り分け（0028）も、閉じた分を除いた数で割る
CREATE OR REPLACE FUNCTION core.part_items_set_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_alloc  bigint;
  v_qty    integer;
  v_closed integer;
  v_given  bigint;
  v_count  integer;
  v_rest   bigint;
  v_left   integer;
BEGIN
  IF NEW.purchase_line_id IS NULL THEN
    NEW.alloc_cost := 0;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.purchase_line_id IS NOT DISTINCT FROM OLD.purchase_line_id THEN
    NEW.alloc_cost := OLD.alloc_cost;
    RETURN NEW;
  END IF;
  SELECT alloc_excl_tax, qty, closed_qty INTO v_alloc, v_qty, v_closed FROM core.purchase_lines WHERE id = NEW.purchase_line_id;
  SELECT coalesce(sum(alloc_cost), 0), count(*) INTO v_given, v_count
    FROM core.part_items WHERE purchase_line_id = NEW.purchase_line_id AND id <> NEW.id;
  v_rest := greatest(v_alloc - v_given, 0);
  v_left := v_qty - v_closed - v_count;
  IF v_left <= 0 THEN
    NEW.alloc_cost := 0;
  ELSE
    NEW.alloc_cost := v_rest / v_left + CASE WHEN v_rest % v_left > 0 THEN 1 ELSE 0 END;
  END IF;
  RETURN NEW;
END $$;

-- 閉じる数は、まだ入荷していない数まで
CREATE FUNCTION core.purchase_lines_check_close() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_received integer;
BEGIN
  SELECT count(*) INTO v_received FROM core.part_items WHERE purchase_line_id = NEW.id;
  IF v_received + NEW.closed_qty > NEW.qty THEN
    RAISE EXCEPTION '届かない数が多すぎます（仕入れ %個、入荷済み %個）', NEW.qty, v_received;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_lines_check_close BEFORE UPDATE OF closed_qty ON core.purchase_lines
  FOR EACH ROW EXECUTE FUNCTION core.purchase_lines_check_close();

-- 閉じたら、届く数（qty − closed_qty）で1個分を決め直し、入荷済みの部品に当て直す（入荷した順に、余りは先から1円ずつ）。
-- これからの入荷は、残りを残りの数で分けるので、全部届くと行の額とぴったり合う。仕入れの状態も決め直す
CREATE FUNCTION core.purchase_lines_after_close() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_n integer := NEW.qty - NEW.closed_qty;
BEGIN
  IF v_n > 0 THEN
    UPDATE core.part_items p
       SET alloc_cost = x.share
      FROM (SELECT id, NEW.alloc_excl_tax / v_n
                       + CASE WHEN row_number() OVER (ORDER BY id) <= NEW.alloc_excl_tax % v_n THEN 1 ELSE 0 END AS share
              FROM core.part_items WHERE purchase_line_id = NEW.id) x
     WHERE p.id = x.id AND p.alloc_cost <> x.share;
  END IF;
  PERFORM core.refresh_purchase_status(NEW.purchase_id);
  RETURN NULL;
END $$;
CREATE TRIGGER purchase_lines_after_close AFTER UPDATE OF closed_qty ON core.purchase_lines
  FOR EACH ROW WHEN (NEW.closed_qty IS DISTINCT FROM OLD.closed_qty)
  EXECUTE FUNCTION core.purchase_lines_after_close();

-- 状態の決め方に、閉じた数を入れる（0029 を置き換え）
CREATE OR REPLACE FUNCTION core.refresh_purchase_status(p_purchase_id bigint) RETURNS void
LANGUAGE sql AS $$
  UPDATE core.purchases p
     SET status = s.status
    FROM (SELECT CASE
                   WHEN count(*) > 0 AND bool_and(coalesce(r.n, 0) + l.closed_qty >= l.qty)
                        AND coalesce(sum(r.n), 0) = 0                       THEN 'cancelled'
                   WHEN count(*) > 0 AND bool_and(coalesce(r.n, 0) + l.closed_qty >= l.qty) THEN 'received'
                   WHEN coalesce(sum(r.n), 0) > 0                           THEN 'partially_received'
                   WHEN EXISTS (SELECT 1 FROM core.purchases pa
                                 WHERE pa.id = p_purchase_id AND pa.arrived_at IS NOT NULL)
                     OR EXISTS (SELECT 1 FROM core.purchase_shipments sh
                                 WHERE sh.purchase_id = p_purchase_id AND sh.delivered_at IS NOT NULL) THEN 'arrived'
                   WHEN EXISTS (SELECT 1 FROM core.purchase_shipments sh
                                 WHERE sh.purchase_id = p_purchase_id)        THEN 'in_transit'
                   ELSE 'ordered'
                 END AS status
            FROM core.purchase_lines l
            LEFT JOIN (SELECT purchase_line_id, count(*) AS n
                         FROM core.part_items GROUP BY purchase_line_id) r ON r.purchase_line_id = l.id
           WHERE l.purchase_id = p_purchase_id AND l.part_model_id IS NOT NULL) s
   WHERE p.id = p_purchase_id AND p.status <> 'cancelled' AND p.status <> s.status
$$;

COMMIT;
