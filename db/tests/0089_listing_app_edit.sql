-- ---------- 出品台帳をアプリで直した時刻（0089_listing_app_edit） ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
UPDATE core.listing_settings SET app_edited_at = now() WHERE id = 1;
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT app_edited_at IS NOT NULL FROM core.listing_settings WHERE id = 1), 'アプリが台帳を直した時刻を残せる');

