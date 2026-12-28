-- ---------- 高画質の書類カメラの取り下げ（0097_drop_camera_shots） ----------
SELECT pg_temp.check(to_regclass('core.camera_shots') IS NULL AND to_regclass('core.camera_phones') IS NULL, '書類カメラの一時の置き場がない');
