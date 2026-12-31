
-- ---------- 自社の代表者（0105_company_representative） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
UPDATE core.company_profile SET representative = '代表 テスト 太郎';
SELECT pg_temp.check((SELECT representative = '代表 テスト 太郎' FROM core.company_profile), '代表者を残せる');
SELECT pg_temp.expect_error($$UPDATE core.company_profile SET representative = ''$$, '代表者を空の文字にする');
RESET app.actor_kind;
RESET ROLE;
