-- =====================================================================
-- 出品台帳（仕様書 F15）：出品用の部品・シリーズ（親 ASIN）・子の構成と、台帳の設定
--   ・別に使っていた「ゲーミングPC出品台帳」のバックアップ（JSON）を取り込んで始める。取り込み直すと、同じキーのものを上書きする
--   ・key … 台帳の ID（例 p3k9x…）。ルール・画像の割り当てなど jsonb の中からは key で指す。台帳にないものは基幹システムが key を付ける
--   ・金額は円の整数。見込みの仕入単価は「仕入単価の入力（税込か税抜か）」の設定のとおりに持つ（比べるときに税抜にそろえる）
--   ・子の構成から機種（core.skus）を作るのは次のマイグレーション以降（listing_children.sku_id で機種を指す）
--   ・個人情報は入らない
-- =====================================================================
BEGIN;

-- 台帳の設定（1行だけ）
CREATE TABLE core.listing_settings (
  id              integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  tax_mode        text NOT NULL DEFAULT 'ex' CHECK (tax_mode IN ('ex', 'in')),       -- ex … 課税事業者（税抜で数える）
  cost_in         text NOT NULL DEFAULT 'ex' CHECK (cost_in IN ('ex', 'in')),        -- 仕入単価・円の共通コストを税込で入れるか
  tax_rate        numeric(5,2) NOT NULL DEFAULT 10 CHECK (tax_rate BETWEEN 0 AND 30),
  fee_rate        numeric(5,2) NOT NULL DEFAULT 8 CHECK (fee_rate BETWEEN 0 AND 50),  -- Amazon の販売手数料（税込売価に対する%）
  fee_tax         boolean NOT NULL DEFAULT true,
  target_margin   numeric(5,2) NOT NULL DEFAULT 10 CHECK (target_margin BETWEEN -50 AND 90),
  min_margin      numeric(5,2) NOT NULL DEFAULT 5 CHECK (min_margin BETWEEN -50 AND 90),
  round_unit      integer NOT NULL DEFAULT 1000 CHECK (round_unit BETWEEN 1 AND 100000),
  round_ending    integer NOT NULL DEFAULT 800 CHECK (round_ending >= 0),
  jump_pct        numeric(6,2) NOT NULL DEFAULT 30 CHECK (jump_pct BETWEEN 0 AND 1000),
  title_limit     integer NOT NULL DEFAULT 75 CHECK (title_limit BETWEEN 0 AND 1000),
  bullet_limit    integer NOT NULL DEFAULT 500 CHECK (bullet_limit BETWEEN 0 AND 5000),
  highlight_limit integer NOT NULL DEFAULT 125 CHECK (highlight_limit BETWEEN 0 AND 5000),
  body_limit      integer NOT NULL DEFAULT 2000 CHECK (body_limit BETWEEN 0 AND 20000),
  body_break      text NOT NULL DEFAULT 'br' CHECK (body_break IN ('br', 'keep', 'space')),
  brand           text NOT NULL DEFAULT '' CHECK (length(brand) <= 100),
  image_base_url  text NOT NULL DEFAULT '' CHECK (length(image_base_url) <= 300),
  -- 1台あたりの共通コスト [{key, name, type: fixed|pct, value, notax}]（fixed は円の整数）
  cost_lines      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(cost_lines) = 'array'),
  -- 在庫ファイルの書き方（出品アクションの値など）と、列のルール
  strings         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(strings) = 'object'),
  column_rules    jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(column_rules) = 'array'),
  -- 画像の共通の設定（ゲームの名前・注記・CPU の仕様の見出し・ロゴ）
  image_shared    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(image_shared) = 'object'),
  CHECK (round_ending < round_unit OR round_unit = 1)
);
INSERT INTO core.listing_settings (id) VALUES (1);

-- 部品の種類（台帳のカテゴリ。ケース・グラボ・メモリ…）。part_category は部品マスタの種類
CREATE TABLE core.listing_categories (
  key           text PRIMARY KEY CHECK (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  part_category text NOT NULL CHECK (part_category IN ('cpu','gpu','motherboard','memory','ssd','psu','cooler','case','fan','os','other')),
  max_qty       integer NOT NULL DEFAULT 1 CHECK (max_qty BETWEEN 1 AND 9),   -- 1枠に入れられる数（メモリ 4、ファン 9 など）
  slots         integer NOT NULL DEFAULT 1 CHECK (slots BETWEEN 1 AND 4),     -- 固定の部品の枠の数（ケースファン1・2 など）
  sum_qty       boolean NOT NULL DEFAULT false,                               -- 数を合計で書く（8GB×2 → 16GB）
  in_list       boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0
);

-- 出品用の部品（例：RTX 5060、DDR4 16GB）
CREATE TABLE core.listing_parts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key          text NOT NULL UNIQUE CHECK (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  category_key text NOT NULL REFERENCES core.listing_categories(key),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  title_text   text NOT NULL DEFAULT '' CHECK (length(title_text) <= 100),   -- タイトルでの書き方
  amazon_text  text NOT NULL DEFAULT '' CHECK (length(amazon_text) <= 200),  -- Amazon のバリエーションの値
  desc_text    text NOT NULL DEFAULT '' CHECK (length(desc_text) <= 300),    -- 説明文での書き方
  code         text NOT NULL DEFAULT '' CHECK (code ~ '^[A-Za-z0-9_.-]{0,30}$'),  -- SKU に使うコード
  code_auto    boolean NOT NULL DEFAULT true,                                -- コードを名前から作る（手で入れたら false）
  est_cost     bigint CHECK (est_cost >= 0),                                 -- 見込みの仕入単価（円）
  attrs        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attrs) = 'object'),   -- 追加の属性（GB など）
  image        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(image) = 'object'),   -- 画像用の情報（写真・CPU の仕様・fps など）
  active       boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 0
);
CREATE INDEX ON core.listing_parts (category_key, sort_order);

-- シリーズ（親 ASIN）
CREATE TABLE core.listing_series (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key              text NOT NULL UNIQUE CHECK (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  code             text NOT NULL DEFAULT '' CHECK (code ~ '^[A-Za-z0-9_-]{0,30}$'),
  code_auto        boolean NOT NULL DEFAULT true,
  parent_sku       text NOT NULL DEFAULT '' CHECK (parent_sku ~ '^[!-~]{0,40}$'),
  parent_sku_auto  boolean NOT NULL DEFAULT true,
  parent_live      boolean NOT NULL DEFAULT false,                          -- 親が Amazon に登録済み
  product_type     text NOT NULL DEFAULT '' CHECK (length(product_type) <= 100),
  variation_theme  text NOT NULL DEFAULT '' CHECK (length(variation_theme) <= 200),
  warranty         text NOT NULL DEFAULT '' CHECK (length(warranty) <= 40),
  default_qty      integer CHECK (default_qty BETWEEN 0 AND 999),
  extra_cost       bigint NOT NULL DEFAULT 0 CHECK (extra_cost BETWEEN -10000000 AND 10000000),  -- シリーズの原価の加算（円）
  title_tpl        text NOT NULL DEFAULT '' CHECK (length(title_tpl) <= 1000),
  parent_title_tpl text NOT NULL DEFAULT '' CHECK (length(parent_title_tpl) <= 1000),
  sku_tpl          text NOT NULL DEFAULT '' CHECK (length(sku_tpl) <= 300),
  drop_parent_skus text NOT NULL DEFAULT '' CHECK (length(drop_parent_skus) <= 1000),
  vars             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(vars) = 'array'),    -- 型で使う変数 [{k, v}]
  -- ルール [{key, conds: [{axis: 項目の key, parts: [部品の key]}], type: slot|cost|exclude, slot, part, qty, label, amount}]
  rules            jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(rules) = 'array'),
  descr            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(descr) = 'object'),  -- 説明文の型
  images           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(images) = 'object'), -- 画像の割り当て（部品の key で）
  image_gen        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(image_gen) = 'object'), -- 画像を作る設定
  sort_order       integer NOT NULL DEFAULT 0
);

-- バリエーション項目（CPU・グラボ・メモリ…。値を変える種類と、在庫ファイルのどの列に書くか）
CREATE TABLE core.listing_axes (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_id    bigint NOT NULL REFERENCES core.listing_series(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  category_key text NOT NULL REFERENCES core.listing_categories(key),
  column_field text NOT NULL DEFAULT '' CHECK (length(column_field) <= 300),
  col_tpl      text NOT NULL DEFAULT '' CHECK (length(col_tpl) <= 300),
  unit_tpl     text NOT NULL DEFAULT '' CHECK (length(unit_tpl) <= 300),
  sort_order   integer NOT NULL DEFAULT 0,
  UNIQUE (series_id, key),
  UNIQUE (series_id, name)
);

-- 固定の部品（バリエーション項目にしない種類。枠ごと。例 slot_key 'fan~2' はケースファン2）
CREATE TABLE core.listing_series_fixed (
  series_id       bigint NOT NULL REFERENCES core.listing_series(id) ON DELETE CASCADE,
  slot_key        text NOT NULL CHECK (slot_key ~ '^[A-Za-z0-9_-]{1,40}(~[2-4])?$'),
  listing_part_id bigint NOT NULL REFERENCES core.listing_parts(id),
  qty             integer NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 9),
  PRIMARY KEY (series_id, slot_key)
);

-- 子の構成（1つが機種1つになる）
CREATE TABLE core.listing_children (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_id    bigint NOT NULL REFERENCES core.listing_series(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{1,40}$'),
  sku_id       bigint UNIQUE REFERENCES core.skus(id),                     -- 作った機種
  sku          text NOT NULL DEFAULT '' CHECK (sku ~ '^[!-~]{0,40}$'),     -- セラー SKU
  sku_auto     boolean NOT NULL DEFAULT true,
  asin         text CHECK (asin ~ '^[A-Z0-9]{10}$'),
  live         boolean NOT NULL DEFAULT false,                             -- Amazon に登録済み
  enabled      boolean NOT NULL DEFAULT true,                              -- 出品する
  price        bigint CHECK (price > 0),                                   -- 売価（税込・円）
  amazon_price bigint CHECK (amazon_price >= 0),                           -- 取り込んだときの Amazon の価格
  adj          bigint NOT NULL DEFAULT 0 CHECK (adj BETWEEN -10000000 AND 10000000),  -- この構成だけの原価の調整
  feat         text NOT NULL DEFAULT '' CHECK (length(feat) <= 2000),      -- 説明文の {特長}
  ack_loss     bigint,                                                     -- 赤字を確認した売価
  ack_jump     bigint,                                                     -- 急な値動きを確認した売価
  last         jsonb,                                                      -- 前回書き出したときの要約
  overrides    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(overrides) = 'object'),  -- この構成だけの固定の部品 {fx: {枠: 部品の key | '-'}, fq: {枠: 数}}
  sort_order   integer NOT NULL DEFAULT 0,
  UNIQUE (series_id, key)
);

-- 子の構成のバリエーション項目の値
CREATE TABLE core.listing_child_parts (
  child_id        bigint NOT NULL REFERENCES core.listing_children(id) ON DELETE CASCADE,
  axis_id         bigint NOT NULL REFERENCES core.listing_axes(id) ON DELETE CASCADE,
  listing_part_id bigint NOT NULL REFERENCES core.listing_parts(id),
  qty             integer NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 9),
  PRIMARY KEY (child_id, axis_id)
);
CREATE INDEX ON core.listing_child_parts (listing_part_id);

-- 台帳のバックアップを取り込んだ記録
CREATE TABLE core.listing_imports (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  imported_at  timestamptz NOT NULL DEFAULT now(),
  imported_by  bigint NOT NULL REFERENCES core.users(id),
  file_name    text NOT NULL CHECK (length(file_name) <= 200),
  ledger_version integer,
  counts       jsonb NOT NULL CHECK (jsonb_typeof(counts) = 'object'),
  notes        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(notes) = 'array')
);

CREATE TRIGGER audit_listing_settings AFTER INSERT OR UPDATE OR DELETE ON core.listing_settings FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_categories AFTER INSERT OR UPDATE OR DELETE ON core.listing_categories FOR EACH ROW EXECUTE FUNCTION audit.record('key');
CREATE TRIGGER audit_listing_parts AFTER INSERT OR UPDATE OR DELETE ON core.listing_parts FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_series AFTER INSERT OR UPDATE OR DELETE ON core.listing_series FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_axes AFTER INSERT OR UPDATE OR DELETE ON core.listing_axes FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_series_fixed AFTER INSERT OR UPDATE OR DELETE ON core.listing_series_fixed FOR EACH ROW EXECUTE FUNCTION audit.record('series_id');
CREATE TRIGGER audit_listing_children AFTER INSERT OR UPDATE OR DELETE ON core.listing_children FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_child_parts AFTER INSERT OR UPDATE OR DELETE ON core.listing_child_parts FOR EACH ROW EXECUTE FUNCTION audit.record('child_id');

GRANT SELECT, UPDATE ON core.listing_settings TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.listing_categories, core.listing_parts, core.listing_series, core.listing_axes,
  core.listing_series_fixed, core.listing_children, core.listing_child_parts TO zb_app;
GRANT SELECT, INSERT ON core.listing_imports TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.listing_parts_id_seq, core.listing_series_id_seq, core.listing_axes_id_seq,
  core.listing_children_id_seq, core.listing_imports_id_seq TO zb_app;
GRANT SELECT ON core.listing_settings, core.listing_categories, core.listing_parts, core.listing_series, core.listing_axes,
  core.listing_series_fixed, core.listing_children, core.listing_child_parts, core.listing_imports TO zb_auditor;

COMMIT;
