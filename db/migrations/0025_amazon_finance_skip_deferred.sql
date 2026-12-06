-- =====================================================================
-- Amazon の取引から「保留された元の取引」を除く（0024 の直し）
--   支払い保留になった注文は、Finances API に2つの取引として出る
--     ・保留された元の取引（状態 DEFERRED。解除されると DEFERRED_RELEASED に変わる）
--     ・保留が解けたときの取引（状態 RELEASED）… 入金に入るのはこちら
--   0024 のアプリは両方を数えていたので、売上や手数料が二重になり、検算が合わなかった
--   （本番の 10/20〜11/3 の入金で、差額が DEFERRED_RELEASED の合計とちょうど同じ）。
--   これからは元の取引を取り込まない（アプリで除き、DB でも入れられないようにする）。
--   入っているものはここで消す。締まって取り込み終えた入金も直すため、このときだけ「変えられない」仕組みを止める。
--   取引の表は Amazon から写したもの（監査ログの対象外）で、入金の金額と締めの状態は変えない。
-- =====================================================================

BEGIN;

ALTER TABLE core.amazon_transactions DISABLE TRIGGER amazon_transactions_frozen;
ALTER TABLE core.amazon_transaction_lines DISABLE TRIGGER amazon_transaction_lines_frozen;

DELETE FROM core.amazon_transactions WHERE status IN ('DEFERRED', 'DEFERRED_RELEASED');
SET CONSTRAINTS ALL IMMEDIATE; -- 内訳の確かめをここで済ませる（済んでいないと仕組みを戻せない）

ALTER TABLE core.amazon_transactions ENABLE TRIGGER amazon_transactions_frozen;
ALTER TABLE core.amazon_transaction_lines ENABLE TRIGGER amazon_transaction_lines_frozen;

ALTER TABLE core.amazon_transactions
  ADD CONSTRAINT amazon_transactions_not_deferred CHECK (status IS NULL OR status NOT IN ('DEFERRED', 'DEFERRED_RELEASED'));

COMMIT;
