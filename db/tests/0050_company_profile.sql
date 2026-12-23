-- ---------- 自社の情報（0050_company_profile） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.company_profile (name, postal_code, invoice_reg_no, updated_by)
VALUES ('テスト商会', '100-0001', 'T1234567890123', (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.company_profile (id, name, updated_by) VALUES (2, 'x', (SELECT id FROM core.users WHERE email = 'owner@example.jp'))$$,
  '自社の情報を2つ作る');
SELECT pg_temp.expect_error($$UPDATE core.company_profile SET invoice_reg_no = 'T123'$$, 'インボイスの登録番号の形がちがう');
SELECT pg_temp.expect_error($$UPDATE core.company_profile SET postal_code = '1000001'$$, '郵便番号の形がちがう');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) >= 1 FROM audit.log WHERE table_name = 'core.company_profile'), '自社の情報を変えた記録が残る');

