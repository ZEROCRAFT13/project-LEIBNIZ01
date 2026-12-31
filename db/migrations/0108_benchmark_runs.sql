-- =====================================================================
-- 出荷前の自動検査（仕様書 F6）：検査するPCで動く検査アプリ（bench/）から、測った結果を受け取る
--   ・検品する人が画面で「自動検査を始める」を押すと1行できる。一度きりのコード（15分）をPCに入れると、送信用の鍵（12時間）に替わる
--   ・コードと鍵は SHA-256 だけを残す。鍵でできるのは、その検査の結果を1回送ることだけ
--   ・結果は1回にまとめて受け取り、受け取ったら直せない・消せない。測り直しは新しい1行
--   ・測れなかった項目は、値を空にして理由を残す（推測で埋めない）
--   ・合否は今までどおり人が決める。どの結果を見て決めたかを core.inspections.benchmark_run_id に残す（空は手入力）
-- =====================================================================
BEGIN;

CREATE TABLE core.benchmark_runs (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id          bigint NOT NULL REFERENCES core.units(id),
  started_by       bigint NOT NULL REFERENCES core.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  code_sha256      text NOT NULL UNIQUE CHECK (code_sha256 ~ '^[0-9a-f]{64}$'),
  code_expires_at  timestamptz NOT NULL,
  canceled_at      timestamptz,                       -- 新しいコードを出した（前のコードと鍵は使えない）
  token_sha256     text UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  token_expires_at timestamptz,
  claimed_at       timestamptz,                       -- PC にコードを入れた時刻
  app_version      text CHECK (length(app_version) BETWEEN 1 AND 40),
  finished_at      timestamptz,                       -- 結果を受け取った時刻
  parts            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(parts) = 'object'),  -- PC から読んだ部品
  part_warnings    text[] NOT NULL DEFAULT '{}',      -- 組立で登録した部品とちがうところ
  CHECK (code_expires_at > created_at),
  CHECK ((claimed_at IS NULL) = (token_sha256 IS NULL) AND (claimed_at IS NULL) = (token_expires_at IS NULL)
     AND (claimed_at IS NULL) = (app_version IS NULL)),
  CHECK (finished_at IS NULL OR (claimed_at IS NOT NULL AND canceled_at IS NULL)),
  UNIQUE (id, unit_id)
);
CREATE INDEX ON core.benchmark_runs (unit_id, created_at DESC);
-- 1台に、終わっていない検査は1つだけ
CREATE UNIQUE INDEX benchmark_runs_open_uq ON core.benchmark_runs (unit_id) WHERE finished_at IS NULL AND canceled_at IS NULL;

CREATE TABLE core.benchmark_results (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id       bigint NOT NULL REFERENCES core.benchmark_runs(id),
  metric       text NOT NULL CHECK (metric ~ '^[a-z0-9_]{1,40}$'),   -- 項目（一覧は app/src/lib/benchmark-calc.ts）
  value        numeric(14,2) CHECK (value >= 0),
  error        text CHECK (length(error) BETWEEN 1 AND 200),          -- 測れなかった理由
  tool_version text CHECK (length(tool_version) <= 60),
  conditions   text CHECK (length(conditions) <= 200),                -- 測った条件
  CHECK ((value IS NULL) <> (error IS NULL)),
  UNIQUE (run_id, metric)
);

-- コードの入れまちがいの回数（続けて試されたら、しばらく止める）。古い行はアプリが消す
CREATE TABLE core.benchmark_code_failures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.benchmark_code_failures (at);

-- 検査の行：始めた人・個体・コードは変えない。終わったもの・取り消したものは何も変えない
CREATE FUNCTION core.benchmark_runs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_unit core.units%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '自動検査の記録は消せません';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_unit FROM core.units WHERE id = NEW.unit_id;
    IF v_unit.status <> 'inspecting' THEN
      RAISE EXCEPTION '検品中の個体ではありません（今の状態: %）', v_unit.status;
    END IF;
    IF v_unit.assembled_by = NEW.started_by THEN
      RAISE EXCEPTION '組み立てた本人は検品できません。別の人に検品してもらってください';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.finished_at IS NOT NULL OR OLD.canceled_at IS NOT NULL THEN
    RAISE EXCEPTION '終わった自動検査の記録は直せません（もう一度検査して、新しく記録してください）';
  END IF;
  IF (NEW.unit_id, NEW.started_by, NEW.created_at, NEW.code_sha256, NEW.code_expires_at)
     IS DISTINCT FROM (OLD.unit_id, OLD.started_by, OLD.created_at, OLD.code_sha256, OLD.code_expires_at)
     OR (OLD.claimed_at IS NOT NULL AND (NEW.token_sha256, NEW.token_expires_at, NEW.claimed_at, NEW.app_version)
         IS DISTINCT FROM (OLD.token_sha256, OLD.token_expires_at, OLD.claimed_at, OLD.app_version)) THEN
    RAISE EXCEPTION '自動検査の個体・始めた人・コード・鍵は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER benchmark_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON core.benchmark_runs
  FOR EACH ROW EXECUTE FUNCTION core.benchmark_runs_guard();

-- 結果の行：PC につながっている検査にだけ足せる。直せない・消せない
CREATE FUNCTION core.benchmark_results_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION '自動検査の結果は直せません・消せません';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.benchmark_runs
                  WHERE id = NEW.run_id AND claimed_at IS NOT NULL AND finished_at IS NULL AND canceled_at IS NULL) THEN
    RAISE EXCEPTION 'この自動検査には、もう結果を足せません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER benchmark_results_guard BEFORE INSERT OR UPDATE OR DELETE ON core.benchmark_results
  FOR EACH ROW EXECUTE FUNCTION core.benchmark_results_guard();

-- どの自動検査の結果で合否を決めたか。同じ個体の、終わった、今の回（最後に組立を完了したあと）の検査だけ
ALTER TABLE core.inspections
  ADD COLUMN benchmark_run_id bigint,
  ADD CONSTRAINT inspections_benchmark_run_fk FOREIGN KEY (benchmark_run_id, unit_id) REFERENCES core.benchmark_runs (id, unit_id),
  ADD CONSTRAINT inspections_benchmark_run_stage CHECK (benchmark_run_id IS NULL OR stage = 'software');
CREATE INDEX ON core.inspections (benchmark_run_id) WHERE benchmark_run_id IS NOT NULL;

CREATE FUNCTION core.inspections_benchmark_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.benchmark_run_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM core.benchmark_runs r JOIN core.units u ON u.id = r.unit_id
        WHERE r.id = NEW.benchmark_run_id AND r.finished_at IS NOT NULL
          AND r.created_at > coalesce(u.assembled_at, '-infinity')) THEN
    RAISE EXCEPTION '終わっていないか、組立に戻す前の自動検査の結果は使えません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inspections_benchmark_check BEFORE INSERT ON core.inspections
  FOR EACH ROW EXECUTE FUNCTION core.inspections_benchmark_check();

CREATE TRIGGER audit_benchmark_runs AFTER INSERT OR UPDATE OR DELETE ON core.benchmark_runs
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_benchmark_results AFTER INSERT OR UPDATE OR DELETE ON core.benchmark_results
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, UPDATE ON core.benchmark_runs TO zb_app;
GRANT SELECT, INSERT ON core.benchmark_results TO zb_app;
GRANT SELECT, INSERT, DELETE ON core.benchmark_code_failures TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.benchmark_runs_id_seq, core.benchmark_results_id_seq, core.benchmark_code_failures_id_seq TO zb_app;
GRANT SELECT ON core.benchmark_runs, core.benchmark_results TO zb_pii, zb_auditor;

COMMIT;
