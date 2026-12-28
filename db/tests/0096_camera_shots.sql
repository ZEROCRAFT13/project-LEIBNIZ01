-- ---------- 高画質の書類カメラ（0096_camera_shots） ----------
SET ROLE zb_app;
INSERT INTO core.camera_shots (user_id) SELECT min(id) FROM core.users;
SELECT pg_temp.expect_error($$INSERT INTO core.camera_shots (user_id) SELECT min(id) FROM core.users$$, '1人が同時に2枚頼む');
SELECT pg_temp.expect_error($$UPDATE core.camera_shots SET photo = '\x01'$$, '種類のない写真');
SELECT pg_temp.expect_error($$UPDATE core.camera_shots SET photo = '\x01', mime_type = 'text/html'$$, '写真でない種類');
SELECT pg_temp.expect_error($$UPDATE core.camera_shots SET photo = '\x01', mime_type = 'image/jpeg', error = 'x'$$, '写真と失敗の両方');
UPDATE core.camera_shots SET photo = '\x01', mime_type = 'image/jpeg';
DELETE FROM core.camera_shots;
RESET ROLE;
SELECT pg_temp.check((SELECT bool_and(relpersistence = 'u') FROM pg_class WHERE oid IN ('core.camera_shots'::regclass, 'core.camera_phones'::regclass)), '一時の置き場は UNLOGGED');
SELECT pg_temp.check((SELECT count(*) = 0 FROM audit.log WHERE table_name LIKE 'core.camera%'), '写真を監査ログに残さない');
