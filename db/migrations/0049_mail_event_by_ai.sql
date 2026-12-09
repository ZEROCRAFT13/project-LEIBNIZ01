-- 発送・配達の知らせのうち、ローカルLLMが読んだもの（決まった形で読めなかった発送のメール）。
-- 注文番号・追跡番号は、メールの本文に書いてあるものだけを入れる（app/src/lib/ai/read-order-mail-calc.ts）。
BEGIN;

ALTER TABLE core.purchase_mail_events ADD COLUMN by_ai boolean NOT NULL DEFAULT false;

COMMIT;
