-- 自社の情報に「代表者」を足す（お客様に見せる「個人情報の取り扱いについて」に、運営会社と一緒に載せる）。
--   ・肩書と氏名を1行で持つ。コードは公開しているので、名前はここにだけ置く
--   ・載せないブランドでは空のまま
BEGIN;

ALTER TABLE core.company_profile ADD COLUMN representative text CHECK (length(representative) BETWEEN 1 AND 100);

COMMIT;
