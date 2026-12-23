# データベース

PostgreSQL 16 用の定義です。仕様書9章「主要データ」を表にしたものです。

## ファイル

| ファイル | 中身 |
| --- | --- |
| `migrations/0001_init.sql` | 表・制約・トリガー・ビュー（フェーズ0〜1の範囲） |
| `migrations/0002_roles.sql` | DBの利用者（`zb_app`・`zb_pii`・`zb_auditor`）と権限 |
| `migrations/0003_tokyo_dates.sql` | 日付を日本時間で数える |
| `migrations/0004_auth.sql` | ログイン（`auth` 区画）。バイトはメールアドレスなしで登録できる |
| `migrations/0005_receiving.sql` | 入荷。仕入れの数より多く入荷できない・型番違いを止める。仕入れの状態を自動で決める |
| `migrations/0006_purchase_shipments.sql` | 仕入れの発送（運送会社・追跡番号、何個口でも）。発送があれば「輸送中」 |
| `migrations/0007_document_intake.sql` | 書類の取り込み。同じファイルを二重に入れない、ファイルは変えられず消せない、領収書は日付・取引先・金額がそろうまで要確認 |
| `migrations/0008_purchase_drafts.sql` | 仕入れの下書き（メールから読み取った項目だけ。本文は残さない）と、ショップの商品名と型番の対応 |
| `migrations/0009_purchase_draft_tax.sql` | 下書きに「うち消費税」（メールに書いてあればその額を使う） |
| `migrations/0010_sku_composition.sql` | 構成表を画面から直すための決まり（枠と同じ種類の型番だけ、組立中の機種の枠は消せない、使ってよい型番の付け外しを監査ログへ） |
| `migrations/0011_optional_slots_and_notes.sql` | 枠の「付けなくてもよい」と「自由枠」、個体のメモ（unit_notes） |
| `migrations/0012_label_printed.sql` | 個体の管理番号シールを刷った時刻（units.label_printed_at）。まだ刷っていない個体を一覧に出す |
| `migrations/0013_inspection_stages.sql` | 検品の3段階（①組立状態 ②Windows とベンチマーク ③出荷直前）、写真（inspection_photos）、検品担当の役割、温度・騒音の上限とチェック項目の初期値（settings） |
| `migrations/0014_amazon_fulfillment.sql` | 機種ごとの Amazon の出荷方法（FBA／自社出荷／両方）と、出品（amazon_listings：セラー SKU と ASIN。消さずに止める） |
| `migrations/0015_fba_inbound.sql` | FBA 納品の記録（下書き→発送→受領中→完了）。納品に入れられるのは出荷待ちで FBA の機種の個体だけ。発送・完了で個体の状態をトリガーが変える。受領数（fba_shipment_receipts） |
| `migrations/0016_fbm_shipping.sql` | Amazon の自社出荷：注文の出荷期限・運送会社・発送・出荷通知の記録、個体ごとの送り状番号（order_units.tracking_no）。出荷待ちの個体だけ結びつけられ、発送で個体は「出荷済み」になる。注文番号の形（3-7-7けた）。注文と結びつきは消せない |
| `migrations/0017_task_rules.sql` | ToDo の決まり：発生元ごとに終わっていないタスクは1つ、タスクは消さない（取り消しに理由）、終わったタスクは書き換えない |
| `migrations/0018_amazon_order_sync.sql` | SP-API の注文の取り込みの記録（integration_runs：成功・どこまで取ったか・件数だけ。消せない）。注文の出どころ（手で／SP-API）と Amazon 側の状態 |
| `migrations/0019_db_backup.sql` | バックアップ専用のロール `zb_backup`（全部の区画を読むだけ。これから足す表も読める）。書けるのはバックアップの記録（integration_runs の `db_backup`）だけ |
| `migrations/0020_restore_test.sql` | 毎月の復元の試験の記録（integration_runs の `restore_test`。戻したバックアップ・表の数・行数・合わなかった表の名前だけ） |
| `migrations/0021_outbound_actions.sql` | 外に出る操作の記録（outbound_actions：承認した中身・承認した人・送れたか。消せない・終わったら変えられない）。まずは Amazon への出荷通知。注文の `ship_notified_via`（セラーセントラル／SP-API） |
| `migrations/0022_fba_inventory_sync.sql` | FBA の在庫と販売ペースの取り込みの記録（integration_runs の `amazon_fba`）。組立から FBA 受領までを10日に、補充の目安（`fba_cover_days`＝30日分）と「もうすぐ」の日数（`fba_warn_days`＝3日）の設定 |
| `migrations/0023_fbm_stock_policy.sql` | 自社出荷の作り方（`skus.fbm_policy`：作り置き／注文を受けてから組む、作り置きの台数、組める分を出す上限）。外に出る操作の記録に、出品数の反映（`amazon_listing_qty`・相手は機種）を足す |
| `migrations/0024_amazon_finance.sql` | Amazon の入金のまとまり（0001 の `amazon_settlements` を使う：締め前／締め済み、入金日、繰越）と、取引（`amazon_transactions`：注文番号・セラー SKU・台数・金額だけ）と内訳（`amazon_transaction_lines`：名前と区分）。内訳の合計は取引の金額と必ず同じ（コミットのときに確かめる）。締まって取り込み終えた入金は変えられない。取り込みの記録（integration_runs の `amazon_finance`） |
| `migrations/0025_amazon_finance_skip_deferred.sql` | 支払い保留の「元の取引」（状態 DEFERRED・DEFERRED_RELEASED）を取引から除き、入れられないようにする。入金に入るのは保留が解けたときの取引（RELEASED）なので、両方数えると二重になる |
| `migrations/0026_part_provisional_cost.sql` | 部品の型番に「仮の単価（税抜）」。機種ごとの粗利の見積もりで、仕入れの記録がない型番に使う（在庫の評価額や記帳には使わない） |
| `migrations/0027_freee_connection.sql` | freee との接続（`core.freee_connections`：事業所・状態・つないだ人。有効な接続は1つだけ）と、暗号化したリフレッシュトークン（`auth.freee_tokens`。監査ログに値を残さない）。トークンの更新の記録（integration_runs の `freee_keepalive`） |
| `seeds/` | 開発用のダミーデータ（`npm run db:seed`） |
| `migrations/0028_purchase_cost_allocation.sql` | 国内の仕入れの送料・手数料を部品の原価に振り分ける。明細の行の振り分け額（`purchase_lines.alloc_excl_tax`。合計が送料などの税抜と合わないと止める）と、入荷のときに DB が決める1個分（`part_items.alloc_cost`）。すでにある仕入れ・入荷済みの部品にも振り分ける |
| `migrations/0029_purchase_two_axis_status.sql` | 仕入れの状態を2つの軸に。モノに「到着済み」（送り状を読んだ／「届いた」を押した `arrived_at`）を足し、支払い（`paid_on`・`paid_source`）を持つ。すでにあるカード・現金・その他の仕入れは注文日に支払い済み |
| `migrations/0030_purchase_line_close.sql` | 届かなかった分（欠品・キャンセル）を明細ごとに閉じる（`closed_qty`・`closed_reason`）。入荷できる数と送料の振り分けは届く数で。全部そろえば在庫反映済み、1個も届かずに全部閉じたら取消 |
| `migrations/0031_freee_statements.sql` | freee の口座（`freee_walletables`。読むかどうか）と、口座・カードの明細（`statement_lines`。0001 の使っていない表を作り直す）。銀行の入金は入れさせない |
| `migrations/0032_statement_matching.sql` | 明細と仕入れの照合。仕入先ごとの「明細に出る名前」（`supplier_statement_names`）、明細の照合の状態（未照合・照合済み・対象外）。結びついた出金の合計が仕入れの合計になると支払い済み（明細と照合）。銀行の出金は名前に合うものだけにするので、これまでの銀行の明細は消す |
| `migrations/0033_part_box_size.sql` | 型番ごとの1個分の箱の容積（`box_volume_ml`）と重さ（`box_weight_g`）。輸入の国際送料を振り分ける基準 |
| `migrations/0034_import_purchases.sql` | 輸入の買い付けと代行業者への前払い。仕入先の種類「輸入代行」、前払い（`agent_prepayments`）、買い付け（`purchases.kind = 'import'`、支払いは前払い）、諸費用の種類（`cost_kind`）と書類の関税（`duty_amount`）。「原価を確定」（`cost_confirmed_at`）で輸入消費税以外の諸費用を振り分け、入荷済みの部品にも当て直す。確定後は明細を変えさせない |
| `migrations/0035_freee_purchase_deals.sql` | freee への記帳。事業所ごとの勘定科目・税区分・部門の選択（`freee_settings`）と、送った取引（`freee_deals`。同じ元データから1つだけ、送っている途中・分からないも残す、登録したものは変えない）。0001 の使っていない `core.deals` は作り直す |
| `migrations/0036_freee_amazon_deals.sql` | Amazon の入金を freee に記帳する。送った取引の元データに入金のまとまり（`amazon_settlement`）、選択に売上・手数料・広告費の科目と税区分、販売・マーケティングの部門、入金先の口座を足す |
| `migrations/0037_freee_import_deals.sql` | 前払いと輸入の買い付けを freee に記帳する。送った取引の元データに前払い（`agent_prepayment`。freee の取引（振替）として `freee_kind = 'transfer'`）、選択に輸入の科目・税区分・前払いの口座・振込元。freee に登録した前払いは変えさせない |
| `migrations/0038_inventory_closes.sql` | 在庫の評価の月の締め（`inventory_closes`。区分ごとの金額を部品1個ずつの原価と最終仕入原価法の両方で、前払いの残高は別に）。締めた月は変えさせない |
| `migrations/0039_gmail_purchase_import.sql` | 仕入れ用のアドレス（Google Workspace）の注文確認メールを Gmail から読み、仕入れの下書きを作る。接続（`gmail_connections`。1つだけ）、暗号化したリフレッシュトークン（`auth.gmail_tokens`）、読んだメールの ID と結果（`gmail_messages`。本文・件名・差出人は残さない） |
| `migrations/0040_purchase_mail_events.sql` | 発送・配達のメールの知らせ（`purchase_mail_events`）。注文番号・運送会社・追跡番号だけを残し、仕入れが見つかったら発送（輸送中）・到着済みに反映する。仕入れが下書きのうちは待つ。Gmail の結果に `shipping` を足す |
| `migrations/0041_expense_categories.sql` | 経費の区分（`expense_categories`）とルール（`expense_rules`）。明細の状態に「経費」（`expense_category_id`）を足す。管理会計用 |
| `migrations/0042_manual_expenses.sql` | 手入力の経費（`manual_expenses`）。口座を通らない支払い・個人への支払いを日付・区分・金額で入れる。管理会計用 |
| `migrations/0043_part_sales.sql` | 部品の販売（`part_sales`・`part_sale_items`）。別法人の取引先（仕入先の種類 `partner`）へ、部品を原価＋振込手数料で売る。下書きに入れた部品は在庫から外れ、取り消すと戻る |
| `migrations/0044_internal_parts.sql` | 自社用の部品の払い出し（`internal_parts`）と自社の機器（`internal_assets`）。払い出すと在庫から外れ（自社用）、機器に付けるか置き場所つきの予備にする。在庫に戻す・廃棄できる |
| `migrations/0045_ai_gateway.sql` | AIゲートウェイ：ローカルLLMサーバー（`ai_workers`、合言葉は SHA-256 だけ）、使うモデルの固定（`ai_local_model`）、仕事の種類の制限と結果・失敗の列、`ai_calls` を追記のみに |
| `migrations/0046_ai_worker_gpu.sql` | worker が報告する「使うモデルのうち GPU に載っている割合」（`ai_workers.last_gpu_share`） |
| `migrations/0047_document_ai_read.sql` | 書類の読み取り（ローカルLLM）：AI が読んだ時刻と、AI が入れた項目（`ai_fields`）。空いている項目だけに入れ、確定は人がする |
| `migrations/0048_order_mail_ai_read.sql` | 読めなかったショップのメールの読み取り（ローカルLLM）：メールの記録に番号・ショップ・AI が読んだ時刻。本文は持たず、読むときに Gmail から読み直す |
| `migrations/0049_mail_event_by_ai.sql` | 発送・配達の知らせのうち、ローカルLLMが読んだものの印（`by_ai`）。番号はメールの本文に書いてあるものだけを入れる |
| `migrations/0050_company_profile.sql` | 自社の情報（納品書・請求書に載せる名前・住所・インボイスの登録番号・振込先・支払期限）。1行だけ。変えた記録は監査ログに残る |
| `migrations/0051_purchase_line_internal.sql` | 仕入れの明細の「自社用」の印（用途・行き先・経費の区分）。入荷するとそのまま払い出す |
| `migrations/0052_internal_part_reviewed.sql` | 予備のまま長く動いていない自社用の部品の見直し（「まだ予備として持つ」を押した時刻） |
| `migrations/0053_internal_stocktake.sql` | 自社用の部品の棚卸（年1回）。読んだ記録（消さない）と、締めたときの数。同時に開けるのは1つ |
| `migrations/0054_amazon_ads.sql` | Amazon 広告 API：接続（1つだけ。トークンは暗号化して auth）、頼んだレポート、キャンペーンと日ごとの実績（読むだけ） |
| `migrations/0055_sku_kind.sql` | 機種の種類（PC／部品の出品）。部品の出品は梱包して検品なしで出荷待ちに。個体ができたら種類は変えない |
| `tests/` | 動作確認。マイグレーションと同じ名前のファイルに分けてある。最後に `ALL TESTS PASSED` と出れば成功 |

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
