-- =====================================================================
-- メーカー保証（RMA）の申請と結果（仕様書 F3）
--   ・送ってから、交換品の受領・返金・断られたまでを追う。結果の出た記録は書き換えない
-- =====================================================================
BEGIN;

ALTER TABLE core.rma_cases
  ADD COLUMN refund_amount bigint CHECK (refund_amount > 0),
  ADD COLUMN result_note   text,
  ADD CONSTRAINT rma_replaced_has_item CHECK (status <> 'replaced' OR replacement_part_item_id IS NOT NULL),
  ADD CONSTRAINT rma_refunded_has_amount CHECK ((status = 'refunded') = (refund_amount IS NOT NULL));

-- 進んでいる申請は、部品1つに1件
CREATE UNIQUE INDEX rma_cases_open_uq ON core.rma_cases (part_item_id) WHERE status IN ('preparing', 'sent');

CREATE FUNCTION core.rma_cases_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('replaced', 'refunded', 'rejected') THEN
    RAISE EXCEPTION '結果の出た RMA の記録は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rma_cases_guard BEFORE UPDATE ON core.rma_cases
  FOR EACH ROW EXECUTE FUNCTION core.rma_cases_guard();

COMMIT;
