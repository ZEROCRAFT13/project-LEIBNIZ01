# データベース

PostgreSQL 16 用の定義です。仕様書9章「主要データ」を表にしたものです。

## ファイル

| ファイル | 中身 |
| --- | --- |
| `migrations/` | データベースの定義。番号順に流す。何を変えたかは、各ファイルの頭の説明を読む |
| `seeds/` | 開発用のダミーデータ（`npm run db:seed`） |
| `tests/` | 動作確認。マイグレーションと同じ名前のファイルに分けてある。最後に `ALL TESTS PASSED` と出れば成功 |

- 頭の説明は、そのマイグレーションを作ったときのもの。流したファイルは書き換えないので、あとの番号で変わったことがある（例：`0008` の「下書きは人が確かめて確定する」は、`0090` で自動の確定に変わった）
- 新しいマイグレーションにも、頭に説明を書く

## 本番・検証でのマイグレーション

- 本番と検証は作り直さず、`app/scripts/migrate.mjs` が**まだ流していないファイルだけ**を流す（管理者で接続。接続先は `DATABASE_URL_ADMIN`）
- 流したファイルは `public.schema_migrations` に名前と中身のハッシュを残す。流したあとに中身が変わったファイルがあれば、何もせずに止まる（ルール8）
- 1つのファイルは1つのトランザクションで流し、記録も一緒に書く。各ファイルは `BEGIN;` で始まり `COMMIT;` で終わる形にする
- 開発用（`db:reset`・`db:seed`・`db:test`）も同じ表に記録するので、`npm run db:migrate` で続きから流せる
- `npm run db:test` は最後に、空のDBに `migrate.mjs` で全部流せることと、2回目は何もしないことも確かめる

## 3つの区画

| 区画 | 中身 | 読める人 |
| --- | --- | --- |
| `core` | 業務データ。顧客は番号だけを持つ | アプリ本体（`zb_app`） |
| `pii` | 顧客の氏名・住所・電話・メール・LINE ID、メッセージ本文。暗号化して保存 | 個人情報の窓口（`zb_pii`）だけ |
| `audit` | 監査ログ。追記のみで、管理者でも書き換え・削除できない | 監査用（`zb_auditor`）だけ |
| `auth` | ログイン。セッション・組立用の端末・PIN（どれもハッシュだけ）、ログインの記録（追記のみ） | アプリ本体（消せない）。監査用はログインの記録だけ |

バックアップ専用の `zb_backup` だけは、全部の区画を読めます（書き出したものは公開鍵で暗号化してから大阪に置き、復号の鍵はクラウドに置きません）。アプリ本体からは使いません。

## 表の地図

- **人と役割**: `users`, `roles`, `role_assignments`（いつから誰がその役割か）
- **部品とSKU**: `part_models`（型番）, `skus`, `sku_slots`（構成の枠）, `sku_slot_options`（枠に使ってよい型番）
- **仕入れ**: `suppliers`, `purchases`, `purchase_lines`, `purchase_shipments`（発送・追跡番号）, `purchase_drafts`（メールから作る下書き）, `supplier_item_aliases`（ショップの商品名→型番）
- **在庫**: `part_items`（部品1個ずつ）, `units`（個体＝管理番号）, `unit_parts`（個体に入っている部品と交換履歴）, `inspections`（段階ごとの検品の記録。直せない・消せない）, `inspection_photos`（配線・起動などの写真）, `asset_transfers`（区分の振替）
- **Amazon の出品**: `amazon_listings`（機種ごとの FBA 用・自社出荷用のセラー SKU と ASIN）
- **FBA**: `fba_shipments`（1件＝Amazon の1つの出荷 FBA15…）, `fba_shipment_units`（入れた個体と箱ごとの送り状番号）, `fba_shipment_receipts`（機種ごとの受領数）, `fba_inventory_snapshots`
- **販売**: `customers`, `orders`, `order_lines`, `order_units`（注文と個体の紐づけ）, `product_registrations`（QRの製品登録）
- **受信箱**: `conversations`, `messages`（本文は `pii.message_bodies`）
- **修理**: `repair_tickets`, `rma_cases`
- **書類**: `documents`（電子帳簿保存法の検索項目つき）, `document_links`
- **会計**: `amazon_settlements`, `statement_lines`（カード・口座の明細）, `deals`（freeeへ送る取引）
- **指標**: `sku_daily_metrics`（セッション・販売数・広告）
- **タスク**: `tasks`, `task_events`（追記のみ）, `approvals`
- **AI**: `prompts`（版つき）, `ai_calls`（呼び出し記録）, `ai_jobs`（ローカルLLMが取りに来る仕事）
- **設定**: `settings`（FBAリードタイムなど）
- **ログイン**（`auth`）: `sessions`, `devices`（組立用の端末）, `worker_pins`, `login_events`（追記のみ）

## データベースが自動で止めること

- 構成表にない型番の取り付け（理由を書けば通る）
- 仕入れの明細の数より多い入荷、明細と違う型番の入荷、取り消した仕入れへの入荷
- 取り込んだ書類のファイルの差し替え・削除（管理者でもできない）
- 構成表の枠に種類のちがう型番を入れること、組立中の個体がある機種の枠を消すこと
- 1つの部品を2台に取り付けること
- 組立した人が自分で検品すること
- 注文と違うSKUの個体や、注文台数を超える個体を、注文に紐づけること
- AIの下書きを、人の承認なしに送信済みにすること
- 個人情報を伏せずに Claude へ送った記録を作ること
- 期限を過ぎたタスクを、遅れた理由なしに完了すること
- 同じ元データから同じ勘定科目の取引を二重に作ること
- 監査ログとタスクの記録の書き換え・削除

## 自動で作られるもの

- 管理番号 `ZB-年月-連番`（`core.next_mgmt_no()`）と、QR用のトークン
- 顧客番号 `C-000001`
- 保証期間（`core.v_unit_warranty`）: 注文日が分かれば注文日から、分からなければ自社の出荷日から数える。製品登録で24か月になる
- タスクの期限超過（`core.v_task_board`）
- FBA在庫の残り日数と組立を始める期限（`core.v_fba_runway`）

## 動作確認のしかた

リポジトリの一番上で次を実行します（Docker の PostgreSQL 16 を使います）。

```sh
npm run db:up     # 初回とパソコンの再起動後
npm run db:test   # テスト用DB（zerobit_test）を作り直して、マイグレーションとテストを流す
```

テストは毎回作り直す `zerobit_test` に書き込むので、開発用DB（`zerobit`）のデータには影響しません。本番では流さないでください。

手で流す場合は、空のデータベースに `migrations/` を番号順に流し、最後に `tests/` のファイルを番号順に、1回の `psql` に全部渡します（`psql -f tests/0001_init.sql -f tests/0004_auth.sql …`）。

### テストのファイルの決まり

- 新しいマイグレーションには、同じ名前のテストのファイルを足す（`migrations/0072_ad_pacing.sql` なら `tests/0072_ad_pacing.sql`）。ないと `npm run db:test` が失敗する。マイグレーションのないテストのファイルがあっても失敗する
- 確認のないマイグレーションは、`scripts/db.mjs` の `MIGRATIONS_WITHOUT_TEST` に名前を並べて外す
- 全部のファイルを、1回の `psql`（1つの接続）で番号順に流す。共通の関数（`pg_temp.check`・`pg_temp.expect_error`）と設定は `tests/0001_init.sql` で作り、その接続の中でしか使えない。前のファイルが作ったデータを使うファイルもあるので、1つだけでは流せない

## まだ入っていないもの（フェーズ2で追加）

請求書・支払い予定・振込、法人の年間カレンダー、中期経営計画と指標、撮影用資産の売却の管理、直販サイトとの連携。
