# 本番・検証環境の作り方と反映のしかた（Google Cloud）

はじめて Google Cloud を使う前提で書いています。上から順に進めてください。
キーやパスワードは、この手順の中で**画面に直接打ち込む**だけです。チャットや GitHub には書きません（CLAUDE.md ルール9）。

## 全体の形

| | 検証環境（staging） | 本番環境（production） |
| --- | --- | --- |
| Google Cloud のプロジェクト | 例 `zerobit-stg-…` | 例 `zerobit-prod-…` |
| URL | 例 `https://stg.自社ドメイン` | 例 `https://app.自社ドメイン` |
| データベース | Cloud SQL（小さい構成） | Cloud SQL（毎日バックアップ30日分＋任意の時点に戻せる） |
| 反映 | main に入ったら自動（文書だけの変更では動かない） | GitHub の画面から手で（承認してから）。反映の直前に自動でバックアップ |
| Amazon の注文の取り込み | しない（本物の注文を検証に入れない） | 5分ごと＋毎日 4:40 に照合 |
| Amazon の FBA の在庫と販売の取り込み | しない | 1時間ごと（毎時17分） |
| Amazon の入金と売上・手数料の取り込み | しない | 毎日 5:52 |

- 画面は Cloud Run、書類・写真は Cloud Storage、キーは Secret Manager に置きます。
- 独自ドメインはロードバランサでつなぎます（HTTPS の証明書は Google が自動で出して更新します）。
- データベースは1時間ごとに暗号化して、書類・写真のファイルは1時間ごとにそのまま、大阪リージョンのバケットに置きます（手順11）。毎月、そこから戻せるかを試します（手順12）。自宅サーバーへのバックアップは、このあと足します（仕様書 7・8章）。

**費用の目安**：データベース・ロードバランサ・Cloud Run などを合わせて、2つの環境で月に数千円〜2万円程度の見込みです（使い方と為替で変わります）。正確には [料金計算ツール](https://cloud.google.com/products/calculator) で確かめ、手順3で予算のお知らせを必ず設定してください。

---

## 手順1　請求先アカウントを作る（代表が1回だけ）

1. 会社の Google Workspace のアカウント（代表）で <https://console.cloud.google.com/> を開く
2. 左上のメニュー →「お支払い」→「請求先アカウントを作成」
3. 会社名・住所・支払い方法（クレジットカードなど）を入れる

## 手順2　プロジェクトを2つ作る

1. 画面上部のプロジェクト選択 →「新しいプロジェクト」
2. 名前を `zerobit-stg` にして作る。**プロジェクト ID**（例 `zerobit-stg-123456`）を控える
3. 同じように `zerobit-prod` も作る
4. それぞれのプロジェクトで「お支払い」→ 手順1の請求先アカウントにリンクする

## 手順3　予算のお知らせ（使いすぎ防止）

「お支払い」→「予算とアラート」→「予算を作成」。月の上限（例 3万円）を決め、50%・90%・100% でメールが届くようにします。

## 手順4　Google ログインの設定（OAuth）

本番のプロジェクトで1つ作り、検証と本番の両方で使います。

1. 本番のプロジェクトを選び、メニュー →「Google Auth Platform」（または「API とサービス」→「OAuth 同意画面」）
2. 「ブランディング」でアプリ名を `ZERO-BIT`、ユーザーの種類を「**内部**」（会社の Workspace の人だけ）にする
3. 「クライアント」→「クライアントを作成」→ 種類は「ウェブ アプリケーション」
4. 「承認済みのリダイレクト URI」に2つ足す
   - `https://stg.自社ドメイン/auth/callback`
   - `https://app.自社ドメイン/auth/callback`
5. 出てきた**クライアント ID** と**クライアント シークレット**を控える（手順5で打ち込む。終わったら控えは消す）

## 手順5　Cloud Shell で用意のスクリプトを動かす

Cloud Shell は、ブラウザの中で動くコマンドの画面です。何もインストールしなくて使えます。

1. GitHub でこのリポジトリの `infra/setup.sh` を開き、「Raw」→ 右クリックで保存（`setup.sh`）
2. Google Cloud の画面右上の「**Cloud Shell をアクティブにする**」（`>_` のアイコン）を押す
3. Cloud Shell の「︙」→「アップロード」で `setup.sh` を送る
4. 検証環境から動かす（プロジェクト ID とドメインは自分のものに）
   ```
   bash setup.sh stg zerobit-stg-123456 stg.自社ドメイン
   ```
   - 途中で Google ログインのクライアント ID・シークレットを聞かれるので、手順4の値を貼る（画面には出ません）
   - データベースを作るところで10分ほどかかります
   - 最後に **GitHub に入れる値** と **DNS に足す A レコード** が出るので控える
5. 本番も同じように動かす。本番では SP-API の3つ（クライアント ID・シークレット・リフレッシュトークン）も聞かれます
   ```
   bash setup.sh prod zerobit-prod-123456 app.自社ドメイン
   ```

途中で止まったら、表示を見て直し、同じコマンドをもう一度動かせば続きから進みます。

GitHub Actions から Google Cloud に入れるのは、`main` の、決めた GitHub の Environment を通ったジョブだけです。Environment の名前は、プロジェクト ID から決まります（次の「環境の一覧」の「反映の対象」）。一覧にないプロジェクトで動かすときは、コマンドの4つ目に名前を書きます（例：`bash setup.sh stg zerobit-stg-123456 stg.自社ドメイン staging`）。書かないと、何も変えずに止まります。一覧に足すときは、`infra/setup.sh` の表も直します。

### 環境の一覧（コマンドに入れる値。秘密ではない）

| 会社 | 環境 | プロジェクト ID | ドメイン | 反映の対象（Actions） |
| --- | --- | --- | --- | --- |
| ZERO-BIT | 検証 | `zerobit-stg` | `stg.zerocraft.studio` | `staging` |
| ZERO-BIT | 本番 | `zerobit-prod` | `app.zerocraft.studio` | `production` |
| LUX GAMING（ブランド2） | 検証 | `luxarc-stg` | `stg.luxgaming.co.jp` | `brand2-staging` |
| LUX GAMING（ブランド2） | 本番 | `luxarc-prod` | `app.luxgaming.co.jp` | `brand2-production` |

そのまま貼れる `setup.sh` のコマンド：

```
bash setup.sh stg  zerobit-stg  stg.zerocraft.studio
bash setup.sh prod zerobit-prod app.zerocraft.studio
```

LUX GAMING は、Cloud Shell が LUX GAMING のアカウントになっていることを `gcloud config get-value account` で確かめてから：

```
bash setup.sh stg  luxarc-stg  stg.luxgaming.co.jp
bash setup.sh prod luxarc-prod app.luxgaming.co.jp
```

### `setup.sh` を動かし直すとき（毎回この手順）

あとの手順で「新しい `setup.sh` を動かし直す」と書いてあるときは、いつもこの手順です。何度動かしても、作ってあるものは飛ばします。ただし、GitHub Actions から入る条件（Workload Identity）だけは、前に作ったものも今の条件に直します。

1. 先に、`setup.sh` を変えた PR を GitHub でマージしておく（`main` にある版を取ってくるため）
2. [Google Cloud のコンソール](https://console.cloud.google.com/) を開き、右上の `>_`（Cloud Shell をアクティブにする）を押す。下に黒い画面が開く
3. 黒い画面に、次をそのまま貼って Enter（前の `setup.sh` を消して、新しい版を取ってくる）
   ```
   rm -f setup.sh && curl -fsSL -o setup.sh https://raw.githubusercontent.com/ZEROCRAFT13/project-LEIBNIZ01/main/infra/setup.sh && wc -l setup.sh
   ```
   `438 setup.sh` のように行数が出れば取れています。新しい版かどうかの確かめ方は、そのとき Claude が書きます（例：`grep -c gmail-inbox setup.sh` が 1 以上）。古いままなら、GitHub 側の更新に数分かかることがあるので、少し待ってもう一度
4. プロジェクト ID を確かめる（分かっていれば飛ばす）
   ```
   gcloud projects list --format="value(projectId)"
   ```
5. 検証で動かす → 最後まで進んだら、本番で動かす（ID とドメインは自分のもの）
   ```
   bash setup.sh stg  検証のプロジェクトID stg.自社ドメイン
   bash setup.sh prod 本番のプロジェクトID app.自社ドメイン
   ```
   - キーを聞かれたら、その手順で控えた値を貼って Enter（画面に出ません。チャットには貼らない）
   - 「新しい結び付けが行き渡るまで10分待ちます」と出たら、そのまま待つ（入る条件が前の「リポジトリ全体」のときの1回だけ）。その間は、マージも反映もしない。途中で切れたら、同じコマンドをもう一度動かす
   - 最後に `✓` が並び、エラー（`✗`）がなければ終わり
6. GitHub の Variables を足すように書いてあれば足す。**リポジトリの** Variables は Settings → Secrets and variables → Actions →「Variables」タブ →「New repository variable」。**環境ごと**（`staging`／`production`）の Variables は Settings → Environments → 環境を選ぶ →「Environment variables」→「Add variable」
7. 反映する：Actions →「反映」→「Run workflow」→ 対象を選んで実行（検証 → 確かめてから本番）。Variables を足したあとは、マージで自動の反映が済んでいても、もう一度反映しないと効かない

#### GitHub Actions から入る条件を元に戻す

`setup.sh` を動かしたあと、反映が「Google Cloud に入る」ところ（`google-github-actions/auth`、またはそのすぐあとの `gcloud`）で失敗するときに使います。行き渡っていないだけのこともあるので、先に10分ほど待って反映をやり直します。それでも失敗するときは、失敗した環境のコマンドに `--restore-old-wif` を付けて動かします。条件と結び付けだけを前の形に戻し、ほかは何も変えません。

```
bash setup.sh stg  zerobit-stg  stg.zerocraft.studio --restore-old-wif
bash setup.sh prod zerobit-prod app.zerocraft.studio --restore-old-wif
```

LUX GAMING のアカウントで：

```
bash setup.sh stg  luxarc-stg  stg.luxgaming.co.jp --restore-old-wif
bash setup.sh prod luxarc-prod app.luxgaming.co.jp --restore-old-wif
```

> 戻している間は、別のブランチの workflow からも、承認なしで入れる状態です。原因を直したら、`--restore-old-wif` を付けずにもう一度動かします。

## 手順6　ドメインの DNS に A レコードを足す

ドメインを管理している会社（お名前.com・Google Domains の移管先・Cloudflare など）の DNS 設定で、手順5の最後に出た2つを足します。

```
stg.自社ドメイン.   A   （検証の IP）
app.自社ドメイン.   A   （本番の IP）
```

足してから 15〜60 分ほどで、HTTPS の証明書が自動で出ます。

## 手順7　GitHub の設定

> **リポジトリは公開（public）のままにします。非公開に変えないでください。**
> GitHub の Free・Pro・Team のプランでは、本番の承認（下の表の Required reviewers）は、公開のリポジトリでしか使えません。非公開に変えると、設定してあった承認も無視されます（[GitHub の説明](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment)）。
> 公開なので、コード・文書・PR・Actions の記録は誰でも見られます。秘密の値と本物のデータは、どこにも書きません。

1. GitHub のリポジトリ →「Settings」→「Environments」
2. `staging` と `production` を作る
3. それぞれの Environment を次のとおりにする（本番は承認してから出る。どの環境も `main` からだけ反映する）

   | | `production` | `staging` |
   | --- | --- | --- |
   | Required reviewers | 自分を入れる | 入れない（自動で反映するため） |
   | Prevent self-review | オフ（オンだと、自分で動かした反映を自分で承認できない） | — |
   | Allow administrators to bypass configured protection rules | オフ | — |
   | Deployment branches and tags | 「Selected branches and tags」で `main` だけ | 同じ |
4. それぞれの Environment の「**Variables**」（Secrets ではない）に、手順5で出た値を入れる

   | 名前 | 例 |
   | --- | --- |
   | `GCP_PROJECT_ID` | `zerobit-prod-123456` |
   | `GCP_WIF_PROVIDER` | `projects/…/locations/global/workloadIdentityPools/github/providers/github` |
   | `GCP_DEPLOY_SA` | `zb-deploy@….iam.gserviceaccount.com` |
   | `GCP_RUN_SA` | `zb-run@….iam.gserviceaccount.com` |
   | `GCP_MIGRATE_SA` | `zb-migrate@….iam.gserviceaccount.com` |
   | `GCP_SQL_CONNECTION` | `zerobit-prod-123456:asia-northeast1:zerobit-db` |
   | `ZB_DOMAIN` | `app.自社ドメイン` |
   | `ZB_STORAGE_BUCKET` | `zerobit-prod-123456-files` |
   | `AUTH_ALLOWED_DOMAIN` | 会社の Workspace のドメイン（例 `example.jp`） |
   | `SP_API_SELLER_ID` | 本番だけ。出品者 ID（セラーセントラル → 設定 → 出品用アカウント情報 →「出品者トークン」）。自社出荷の出品数を反映するのに要る |
   | `ZB_BACKUP_BUCKET` | `zerobit-prod-123456-backup`（手順11。入れるまでバックアップは動かない） |
   | `GCP_BACKUP_SA` | `zb-backup@….iam.gserviceaccount.com`（手順11） |
   | `FREEE_ENABLED` | `true`（手順13。freee の Client ID・Secret を `setup.sh` で入れてから） |
   | `FREEE_COMPANY_ID` | この環境でつないでよい freee の事業所の ID（手順13。検証はテスト用の事業所、本番は本番の事業所） |
   | `GMAIL_ENABLED` | `true`（手順15。`setup.sh` を動かし直してから） |
   | `GMAIL_ADDRESS` | 仕入れの注文確認メールが届く**受信箱のアカウント**（手順15。例：`info@自社ドメイン`） |
   | `GMAIL_TO` | 仕入れに使っている別名のアドレス（任意。例：`support@自社ドメイン`）。決めると、このあて先のメールだけを読む。**ふつうは入れない**：Gmail の画面の検索は別名も補って探すが、Gmail API は補わないので、別名あてのメールが漏れることがある。空なら受信箱の全部を読む |
   | `GMAIL_INBOX_TO` | 受信箱で読む問い合わせ用のアドレス（手順19。空白で区切る。**本番だけ**。検証には入れないか、ダミーしか届かない試し用の別名だけ） |
   | `LINE_ENABLED` | `true`（手順24。LINE の鍵を `setup.sh` で入れてから） |

   どれも秘密の値ではありません（鍵は Google Cloud の中だけにあります）。チャットに貼ってもらえれば、こちらで入れることもできます。
5. はじめの1回は、HTTPS の証明書ができる前に反映が終わることがあります。そのときは Variables に `ZB_SMOKE_TEST` = `off` を入れておき、証明書ができたら消します。
6. `main` を、PR からだけ変えられるようにする：「Settings」→「Rulesets」→「New ruleset」→「New branch ruleset」で次を入れ、「Create」を押す

   | 項目 | 設定 |
   | --- | --- |
   | Ruleset Name | `main を守る` |
   | Enforcement status | Active |
   | Bypass list | 空のまま（自分を入れると、自分の権限で動くツールも素通りする） |
   | Target branches | 「Include default branch」（`main` だけ） |
   | Restrict deletions・Block force pushes | オン |
   | Require a pull request before merging | オン。Required approvals は `0` |
   | ほかのルール | オフ |

   - 次の3つは、マージできなくなるので変えない：Required approvals を1以上にする（自分の PR は自分で承認できない）、Require status checks to pass をオンにする（「テスト」は `main` に入ったあとに動く）、Require linear history をオンにする（「Merge pull request」の形が使えなくなる）
   - GitHub の画面で `main` のファイルを直接編集・アップロードすることは、できなくなる。ブランチに入れて PR にする
   - 急いで外すときは、同じ画面で「main を守る」を開き、Enforcement status を「Disabled」にして保存する

## 手順8　はじめての反映

- **検証環境**：main に何かが入ると自動で「テスト → 反映」が動きます（Actions の画面「反映」）。手で動かすなら「Run workflow」で target に `staging`
  - 反映できるのは `main` からだけです（本番も同じ）。「Use workflow from」で別のブランチを選ぶと、最初のジョブ「反映する先を決める」で止まります
  - 続けてマージすると、前のマージのテストは途中で止まり（Actions では「Cancelled」）、いちばん新しい版だけが反映されます。前のマージの中身は、新しい版に入っています
- **コンテナのキャッシュ**：前に作った部品（GitHub の Actions のキャッシュ。main で作ったものだけ）を使って速く作ります。週が変わると、はじめの1回は全部作り直すので、少し長くかかります。すぐに全部作り直したいときは、Actions →「Caches」でキャッシュを消してから反映します
- **本番環境**：Actions →「反映」→「Run workflow」→ target に `production` → 承認
  - 反映の前に、データベースのバックアップが自動で取られます
  - 同じコミットが、main へのマージで動いた反映でテストと検証への反映の両方に通っていれば、テストは省きます（根拠にした実行の番号が、実行結果のまとめに出ます）。確かめられないときは、テストを最初から流します
  - マイグレーションは、まだ流していないものだけが流れます（`app/scripts/migrate.mjs`）
- 反映は業務時間外に行います（仕様書 8章）

## 手順9　最初の代表を登録する（環境ごとに1回）

データベースは空なので、ログインできる人がまだいません。Cloud Shell で、代表の Google アカウントを登録します。

```
gcloud run jobs execute zerobit-migrate --region=asia-northeast1 --wait \
  --args=scripts/bootstrap-owner.mjs,代表のメールアドレス,代表
```

これで `https://app.自社ドメイン` から「Googleでログイン」できます。代表がもういれば何もしません。2人目からは画面で足します。

## 手順10　本番で使い始める

1. 「設定 → 機種と構成表」で機種・構成表・Amazon の出品を登録する（部品の型番・仕入先も）
2. 自社出荷の画面で「Amazon からの取り込み」の最後に成功した時刻が5分ごとに進むことを確かめる。FBA の画面の「FBA の在庫と、組立を始める期限」の取り込みの時刻は1時間ごとに、「売上・入金」の画面の取り込みの時刻は毎日進む（あとから足した定期の取り込みは、`setup.sh` をもう一度動かすと作られる）
3. 事務所の PC で動かしていた `npm run amazon:watch` は**止める**（本番が取り込むので二重にしない）

## 手順11　データベースのバックアップ（1時間ごと・大阪）を動かす

データベースを1時間ごとに書き出し、**age** という方式で暗号化して、大阪リージョンのバケット（`プロジェクトID-backup`）に置きます。書類・写真のファイルも、同じバケットの `files/` に1時間ごとに写します（Storage Transfer Service。消さない・上書きしない）。

- 暗号化に使うのは「公開鍵」だけで、クラウドには公開鍵だけを置きます。戻すときに使う「復号の鍵」は、**パスワード管理ツールと紙の2か所**にだけ控えます（仕様書8章）。なくすと戻せません。
- 置いたものは、本番では14日間、誰も消せません（検証は1日）。そのあと、1時間ごとのものは15日、日ごとのもの（その日の最初の1つ）は91日、月ごとは約13か月、年ごとは約10年で自動で消えます。
- バックアップのジョブ（`zb-backup` アカウント）は、データベースを読むだけで、バケットには足すだけです（消す権限がありません）。
- 1時間半以上成功していないとき、または大きさが急に変わったとき（2倍以上・半分以下）は、ホームに赤い警告が出ます（代表・管理する人だけに見えます）。

**検証から先に**やり、うまくいったら本番も同じようにします。

1. Cloud Shell で `setup.sh` をもう一度動かす（GitHub から新しい `infra/setup.sh` を保存し直してアップロード）。作ってあるものは飛ばし、バックアップの分だけ足します
   ```
   bash setup.sh stg zerobit-stg stg.自社ドメイン
   ```
2. 途中で **復号の鍵**（`AGE-SECRET-KEY-1…`）が1回だけ表示されます
   - パスワード管理ツールに「ZERO-BIT バックアップの鍵（stg／prod）」として保存する
   - 本番の鍵は、紙にも書き写して（印刷でも可）、パスワード管理ツールとは別の場所に保管する
   - 確かめのために、控えた鍵をもう一度貼るよう聞かれます（画面には出ません）。合うまで先に進みません
   - 鍵はチャットや GitHub には貼らないでください
3. 最後に出る `ZB_BACKUP_BUCKET` と `GCP_BACKUP_SA` を、GitHub の Environment（`staging`／`production`）の Variables に足す
4. 反映する（検証は Actions →「反映」→「Run workflow」→ `staging`）。反映の最後に、バックアップを1回とって確かめます
5. 次の毎時7分から、1時間ごとに動きます。Google Cloud の「Cloud Run」→「ジョブ」→「zerobit-backup」で、実行の記録が見られます

ファイルの写し（`files/`）は、あとから `setup.sh` に足しました。前に手順11を済ませた環境でも、新しい `setup.sh` をもう一度動かせば足されます（ほかは作ってあるので飛ばします。鍵も聞かれません）。

## 手順12　毎月の復元の試験

大阪のバックアップから**本当に戻せるか**を、毎月1回試します（仕様書8章）。ホームに「今月の復元の試験がまだです」と出たら、その月の分をやります。10分ほどかかります。業務時間外にやってください（本番のデータベースで少し重い処理をします）。

- 戻す先は、本番の Cloud SQL の中に一時的に作るデータベース（`zerobit_restore_test_日時`）です。本物のデータを検証環境には入れません（ルール1）。終わったら、途中で止まった場合も含めて、必ず消します。
- 復号の鍵は貼るだけで、画面にもファイルにも残りません（メモリの上で使って消します）。

1. Cloud Shell で、最新のスクリプトを取ってくる
   ```
   curl -fsSL -o restore-test.sh https://raw.githubusercontent.com/ZEROCRAFT13/project-LEIBNIZ01/main/infra/restore-test.sh
   ```
2. 動かす（大阪のいちばん新しいバックアップで試します）
   ```
   bash restore-test.sh prod 本番のプロジェクトID
   ```
3. 途中で、パスワード管理ツールの「ZERO-BIT バックアップの鍵（prod）」を貼る（画面には出ません）
4. 最後に「合格：表 ○個の行数がすべて控えと合いました」と出れば終わりです。結果は記録され、ホームの知らせが消えます
   - 「不合格」や「✗」が出たら、表示をそのまま相談してください（鍵の取り違え、バックアップの破損など）
   - 検証でも同じように試せます（`bash restore-test.sh stg 検証のプロジェクトID` と、検証の鍵）

四半期に1回の「自宅のバックアップから戻す訓練」は、自宅サーバーを用意してから足します。

---

## 手順13　freee とつなぐ

ZERO-BIT から freee の明細を読み、仕訳を登録するための接続です（仕様書 F8）。**検証は freee のテスト用の事業所、本番は本番の事業所**につなぎます。freee のアプリのコールバック URL は1つしか入れられないので、**アプリを環境ごとに1つずつ**作ります（本番用 `ZERO-BIT 基幹`、検証用 `ZERO-BIT 基幹（検証）`。権限は同じにする）。

- 鍵（Client Secret）は Secret Manager にだけ置きます。freee から受け取るトークンは、ZERO-BIT が暗号化して DB に保存します（暗号の鍵 `freee-token-key` は `setup.sh` が作り、Secret Manager にだけ置きます）。
- freee のリフレッシュトークンは90日使わないと切れるので、毎日 4:41 に1回更新します。切れたとき・解除されたときは、代表に ToDo が出ます。
- 同じ 4:41 の呼び出しで、freee の口座・カードの明細（過去60日分）も読みます。読めなかったときは代表に ToDo が出ます。freee のアプリの権限に、口座と明細（wallet_txns）の読み取りが要ります。
- 「売上・入金」→「freee への記帳」で国内の仕入れを freee の取引として登録します（1件ずつ、人が押したときだけ）。freee のアプリの権限に、取引の読み書きと、勘定科目・税区分・部門の読み取りが要ります。

1. freee のアプリ（freee アプリストア →「開発者向け」→ 作ったアプリ）の「コールバックURL」に、その環境の URL を入れて保存する
   | アプリ | コールバックURL |
   | --- | --- |
   | 本番用 | `https://app.自社ドメイン/settings/freee/callback` |
   | 検証用 | `https://stg.自社ドメイン/settings/freee/callback` |
2. Cloud Shell で `setup.sh` をもう一度動かし（GitHub から新しい `infra/setup.sh` を保存し直してアップロード）、聞かれたら**その環境のアプリの** **Client ID** と **Client Secret** を入れる（Secret は画面に出ません。チャットには貼らない）。検証は検証用、本番は本番用
3. GitHub の Environment（`staging`／`production`）の Variables に `FREEE_ENABLED` = `true` と、`FREEE_COMPANY_ID` = その環境でつなぐ事業所の ID を足す（検証はテスト用の事業所、本番は本番の事業所。ID は「freee との接続」の画面か、freee の API リファレンスの事業所一覧で分かる）。違う事業所を選ぶと ZERO-BIT が断る
4. 反映する（検証は main に入ると自動。本番は「Run workflow」→ `production` → 承認）
5. ZERO-BIT に代表か管理する人でログイン →「売上・入金」→「freee との接続 →」→「freee に接続」→ freee で事業所を選んで許可する
6. 「接続を確かめる」を押し、勘定科目と口座の数が出れば完了

つなぎ直すときも5と同じです（前の接続は自動で解除されます）。freee 側でアプリの連携を解除したときは、ZERO-BIT の画面に「つなぎ直してください」と出ます。

## 手順14　毎日の見回り

毎日 7:13 に `/api/jobs/daily-checks` を呼び、注文から10日を過ぎても在庫反映済みにならない仕入れを ToDo（工場長）で、読んでから3日以上照合していない口座・カードの出金を ToDo（代表）で知らせます（仕様書 F3・F8）。毎月1〜3日には、前の月の在庫の評価をその時点の数字で締めます（仕様書 F7）。在庫反映済み・取消になった仕入れの ToDo は、次の見回りで自動で閉じます。

この呼び出しは `setup.sh` が作ります。足された版の `setup.sh` を、検証・本番それぞれでもう一度動かしてください（作ってあるものは飛ばし、聞かれることはありません）。

## 手順15　Gmail（仕入れの注文確認メール）とつなぐ

仕入れ用のアドレス（Google Workspace）に届く注文確認メール（ドスパラ・Joshin web・Amazon.co.jp・ソフマップ・アプライドネットは決まった形で、ほかのショップは AI で）を10分ごとに読み、仕入れの下書きを作ります（仕様書 F3）。Gmail は読むだけ（`gmail.readonly`）で、メールの本文は保存しません。読めた注文は自動で確定して仕入れになります（手で確定することもできます）。

1. Google Cloud（その環境のプロジェクト）→「API とサービス」→「認証情報」→ ログインに使っている OAuth クライアントを開き、「承認済みのリダイレクト URI」に次を足して保存する
   ```
   https://app.自社ドメイン/settings/gmail/callback      （本番）
   https://stg.自社ドメイン/settings/gmail/callback      （検証）
   ```
2. 同じ「API とサービス」→「OAuth 同意画面」（Google Auth Platform）のユーザーの種類が「内部」になっていることを確かめる（会社のアカウントだけが使え、Google の審査が要らない）
3. Cloud Shell で新しい `setup.sh` を検証・本番で動かし直す（Gmail API を有効にし、鍵 `gmail-token-key` と10分ごとの呼び出しを作る。聞かれることはない）
4. GitHub の Environment（`staging`／`production`）の Variables に `GMAIL_ENABLED` = `true` と `GMAIL_ADDRESS` = 受信箱のアカウントを足して、反映する。仕入れに Workspace の別名のアドレス（エイリアス）を使っているときも、`GMAIL_ADDRESS` は別名が届く受信箱のアカウント（例：`info@…`）にする。`GMAIL_TO` は空のままにする（入れると、別名あてのメールが漏れることがある。手順7の表）
5. 仕入れ →「下書き」の説明の「Gmail の設定」→「Gmail につなぐ」→ 仕入れ用のアドレスの Google アカウントで「メールの表示」を許可する
6. 「最近3日のメールを今すぐ読む」で、下書きができるか確かめる

検証と本番で同じアドレスを読むと、同じ注文の下書きが両方にできます（検証の下書きは確定しなければ本物の帳簿には影響しません）。検証で試すときだけつなぎ、試し終わったら解除してください。

## 手順16　事務所のローカルLLM（worker）とつなぐ

個人情報を含む AI の仕事は、事務所の GPU サーバーの worker が ZERO-BIT に HTTPS で仕事を取りに来て、サーバーの中の Ollama で動かします（仕様書 7章）。サーバーに外から入る口は作りません。

1. ZERO-BIT の「設定」→「ローカルLLM」で、サーバーの名前（例：`zc-llm01`）を入れて「登録して合言葉を出す」を押す。合言葉（`zbw_…`）はこの1回しか出ないので、サーバーの worker の設定ファイルに入れる（worker の置き方は `worker/README.md`）。チャットやメールには貼らない
2. worker を動かすと、使っているモデルの名前と ID を報告しに来る。「サーバー（worker）」の一覧で、ID が `ollama list` の ID と同じことを確かめてから「このモデルに固定する」を押す。固定したモデルとちがう worker には仕事を渡さない
3. 「動作確認の仕事を積む」を押し、結果が「配送（正しい）」になれば、取りに来る・呼ぶ・返すまで動いている
4. 検証環境と本番で、worker は別々に登録する（合言葉もちがう）。1台のサーバーで両方を取りに行くなら、worker を2つ動かす

- 仕事が10分以上待っているのに worker が10分以上来ていなければ、ホームに「事務所のローカルLLMが止まっているようです」と出る（停電のあとのパスフレーズ待ちなど）
- 合言葉をなくしたり漏れたりしたら、「止める」を押してから、別の名前で登録し直す
- モデルを替えるときは、サーバーで新しいモデルを入れて worker を動かし、「固定とちがう」と出た worker で「このモデルに固定する」を押す。替える前に、過去の問い合わせで答えを比べる（仕様書 7章）

## 手順17　Amazon 広告 API とつなぐ（本番だけ）

スポンサープロダクトのキャンペーンごとの実績を3時間おきに読み、売上サマリーに広告費・ACOS・ROAS とキャンペーン別の数字を出します（仕様書 F14）。読むだけで、入札や予算は変えません。

1. Amazon 広告 API の申請が通ったら、その申請に使った Login with Amazon のセキュリティプロファイル（developer.amazon.com →「Login with Amazon」）の「ウェブ設定」→「許可された返信 URL」に次を足す
   ```
   https://app.自社ドメイン/settings/amazon-ads/callback
   ```
2. 同じ画面の「クライアント ID」（`amzn1.application-oa2-client.…`）と「クライアントシークレット」を控える（チャットには貼らない）
3. Cloud Shell で新しい `setup.sh` を**本番で**動かし直す。広告 API の Client ID・Secret を聞かれるので入れる（鍵 `ads-token-key` と3時間ごとの呼び出しも作られる）
4. GitHub の Environment `production` の Variables に `ADS_ENABLED` = `true` を足して、本番に反映する
5. 本番の「設定 → Amazon 広告」で「Amazon 広告につなぐ」→ 広告を出しているセラーセントラルのアカウントでログインして許可する。日本の出品者のプロファイルが2つ以上あれば選ぶ
6. 「今すぐ読み込む」を押す（1回目はレポートを頼むだけ。数分〜数十分後にもう一度押すか、3時間ごとの読み込みを待つと、売上サマリーに出る）

## 手順18　個人情報の窓口を用意する（受信箱の前に）

問い合わせの本文・件名・相手は個人情報なので、暗号化して `pii` の区画にだけ置き、アプリ本体とは別の利用者（`zb_pii`）で読み書きします（CLAUDE.md ルール2）。そのためのパスワードと鍵を作ります。

1. Cloud Shell で新しい `setup.sh` を、**検証と本番の両方で**動かし直す。次が自動で作られる（何も聞かれない。値は誰も見なくてよい）
   - `zb-pii-password`・`database-url-pii`（個人情報の窓口の接続）
   - `pii-enc-key`（暗号の鍵）・`pii-hash-key`（検索用のハッシュの鍵）
2. GitHub の **リポジトリの** Variables（Settings → Secrets and variables → Actions → Variables）に `PII_ENABLED` = `true` を足す（検証・本番の両方で使う）
3. 検証に反映し、マイグレーションのジョブが成功するのを確かめてから、本番に反映する

> **`pii-enc-key` と `pii-hash-key` は作り直さない。** 作り直すと、それまでの問い合わせの本文が読めなくなります。消えると戻せないので、Secret Manager の権限は代表だけにしておきます。データベースのバックアップは暗号文のまま取られるので、戻すときもこの鍵が要ります。

## 手順19　受信箱に問い合わせのメールを取り込む

問い合わせ用のアドレス（Workspace の別名。例：`info@`・`support@`）に届いたメールを5分ごとに読み、受信箱の会話にします（仕様書 F2）。Amazon の購入者のメッセージ（`@marketplace.amazon.co.jp` から届く）は「Amazon」の会話になり、24時間の返信期限が付きます。件名・相手・本文は暗号化して個人情報の区画にだけ置きます。社内・Amazon からのお知らせ・仕入れ先のショップ・自動送信のメールは取り込みません。

前提：手順15（Gmail をつなぐ）と手順18（個人情報の窓口）が済んでいること。別名は、手順15でつないだアカウントに届くものであること。

1. Cloud Shell で新しい `setup.sh` を本番で動かし直す（5分ごとの呼び出し `gmail-inbox` が作られる。聞かれることはない）
2. GitHub の Environment `production` の Variables に `GMAIL_INBOX_TO` = `info@自社ドメイン support@自社ドメイン`（空白で区切る） を足して、本番に反映する
3. セラーセントラルの「購入者とのメッセージ」の通知先を、`GMAIL_INBOX_TO` に入れたアドレス（例：`support@`）にする

> **検証には `GMAIL_INBOX_TO` を入れない。** 入れると本物のお客様のメールが検証のデータベースに入ります（CLAUDE.md ルール1）。検証で試すときは、ダミーしか届かない試し用の別名（例：`inbox-test@`）を作ってそれだけを入れ、自分で作った文面のメールを送って確かめます。

## 手順21　受信箱から返信を送れるようにする（本番だけ）

受信箱で書いた返信を「承認して送る」で、受け取ったアドレスから Gmail で送ります（仕様書 F2。押した人の承認つき：CLAUDE.md ルール4）。Amazon の購入者メッセージは、通知メールの中継アドレスへ登録アドレスから返します。`setup.sh` の動かし直しは要りません。

前提：手順19が済んでいること。

1. 本番の ZERO-BIT で「設定」→「Gmail」を開き、「Gmail につなぎ直す」を押す。Google の同意の画面で、「メールの送信」も含めて**すべてにチェックを入れて**許可する。戻った画面の「受信箱の返信」が「送れる」になれば完了
2. `GMAIL_INBOX_TO` に入れたアドレスが、Gmail で送信元に使えることを確かめる：手順15でつないだアカウントで Gmail を開き、右上の歯車 →「すべての設定を表示」→「アカウント」→「名前：」に、そのアドレス（例：`support@`）があること。なければ「他のメールアドレスを追加」で足す（Workspace の別名なら確認のメールは来ず、すぐ使えます）
3. 試すときは、自分の個人のアドレスから問い合わせ用のアドレスへ作った文面のメールを送り、5分待って受信箱に出たら、返信を書いて「承認して送る」。個人のアドレスに、問い合わせ用のアドレスから届けば完了

> 会社の Google の「内部」アプリなので、送信の許可（gmail.send）を足しても Google の審査は要りません。

> 返信の下書きは、ローカルLLM（worker）が動いていてモデルを固定してあれば、新しく届いた会話に自動で作られます（worker の入れ直しは要りません）。下書きは返信の欄に入るだけで、送るのは人です。

## 手順22　広告の自動運用（時間帯で入札を上げ下げ。本番だけ）

広告の毎時の処理（予算の使い具合を読んで残す・代表が承認した自動運用で入札を変える）を、Cloud Scheduler から毎時3分に呼びます（仕様書 F14、CLAUDE.md ルール4の例外）。

1. Cloud Shell で新しい `setup.sh` を本番で動かし直す（「`setup.sh` を動かし直すとき」の手順。毎時の呼び出し `amazon-ads-hourly` が作られる。聞かれることはない）
2. 本番の「広告の運用」で、先に「広告の1日の上限」を決める
3. 「時間帯の自動運用」で対象のキャンペーン・夜の時間帯・幅を選び、「この内容で自動運用を始める（承認）」を押す。次の毎時3分から入札が変わる。止めるときは「自動運用を止める」（入札を基本に戻す）

> 予算の使い具合の記録は、自動運用を始めなくても毎時たまります。検証には広告 API がないので、何もしません。

## 手順20　Claude API をつなぐ（本番だけ）

個人情報を含まない分析・改善案に Claude API を使います（いまは広告の変更案への補足）。送る前に必ず伏せ字の確認を通し、呼び出しは `core.ai_calls` に記録します（CLAUDE.md ルール3）。

1. [Claude Console](https://platform.claude.com/) にログインし、支払い方法を登録する。「Limits」で月の使用上限（例：3,000円ぶん）を決めておくと安心
2. 「API keys」→「Create key」。名前は `zerobit-prod` など。表示されたキー（`sk-ant-…`）をコピーする（**チャットには貼らない**）
3. Cloud Shell で新しい `setup.sh` を本番で動かし直す（「`setup.sh` を動かし直すとき」の手順）。「Claude API の API キー」と聞かれたら貼って Enter（画面には出ません）
4. GitHub の Environment `production` の Variables に `CLAUDE_ENABLED` = `true` を足して、本番に反映する

> 使うモデルは `claude-sonnet-5-5`（版まで固定）。広告の補足は1日1回で、費用は1回数円ほどです。

## 手順23　スマホへの至急の知らせ（Web プッシュ）とセールの見張り

セールの至急の ToDo（予算の上乗せの承認・始まったのに上乗せがまだ・終わったら戻す案・始められなかった）を、スマホに5分以内に知らせます。セールの始まり・終わりも、毎時を待たずに5分以内に入札へ反映します。知らせの中身は ToDo の題名だけです。

1. Cloud Shell で新しい `setup.sh` を検証 → 本番の順で動かし直す（「`setup.sh` を動かし直すとき」の手順）。鍵 `push-vapid-key` は自動で作り、本番で広告 API をつないでいれば5分ごとの呼び出し `amazon-ads-sale` も作る。聞かれることはない
2. GitHub の Environment（`staging`・`production`。ブランド2なら、その環境）の Variables に `PUSH_ENABLED` = `true` を足して、反映し直す
3. スマホで「広告の運用」を開き、「スマホへの至急の知らせ」の「この端末で受け取る」を押して、通知を許可する。「試しに送る」で届けば終わり
   - iPhone は、Safari で開いて共有 →「ホーム画面に追加」したアプリから開いて押す（iOS 16.4 以降。Safari のタブのままでは受け取れない）
   - Android は Chrome のままで受け取れる

> 検証には広告 API がないので、セールの見張りは動きません（「試しに送る」は動きます）。

## 手順24　受信箱に LINE をつなぐ

LINE 公式アカウントの1対1のトークを受信箱で受け、「承認して送る」で返します（仕様書 F2）。アカウントはブランドごとに別です。

**1つのアカウントの知らせの送り先（Webhook URL）は1つだけ**なので、お客様に案内する前に検証につないで自分のスマホで試し、よければ同じアカウントを本番につなぎ替えます。お客様に案内したあとは、検証につながない（CLAUDE.md ルール1）。

1. **LINE の設定**：[LINE Official Account Manager](https://manager.line.biz/) で、アカウントを開く →「設定」→「Messaging API」→「Messaging API を利用する」。プロバイダーはブランドごとに新しく作る（あとから変えられない）
2. **鍵を控える**：[LINE Developers](https://developers.line.biz/console/) でそのチャネルを開き、「チャネル基本設定」の**チャネルシークレット**と、「Messaging API 設定」のいちばん下の**チャネルアクセストークン（長期）**（「発行」を押すと出る）。チャットには貼らない
3. **鍵を入れる**：Cloud Shell で新しい `setup.sh` を動かし直す（「`setup.sh` を動かし直すとき」の手順。新しい版なら `grep -c line-channel-secret setup.sh` が 1 以上）。「LINE のチャネルシークレット」と「チャネルアクセストークン」を聞かれたら貼る
4. GitHub のその環境（`staging`・`production`・`brand2-staging`・`brand2-production`）の Variables に `LINE_ENABLED` = `true` を足して、反映し直す
5. **知らせの送り先**：LINE Developers の「Messaging API 設定」→「Webhook URL」に `https://その環境のドメイン/api/line/webhook` を入れて「更新」→「検証」で「成功」と出たら、「Webhook の利用」と「Webhook の再送」をオンにする

   | 環境 | Webhook URL |
   | --- | --- |
   | ZERO-BIT 検証 | `https://stg.zerocraft.studio/api/line/webhook` |
   | ZERO-BIT 本番 | `https://app.zerocraft.studio/api/line/webhook` |
   | ブランド2 検証 | `https://stg.luxgaming.co.jp/api/line/webhook` |
   | ブランド2 本番 | `https://app.luxgaming.co.jp/api/line/webhook` |

6. **応答の設定**：LINE Official Account Manager の「設定」→「応答設定」で、「チャット」をオン（写真や動画を見るため）、「応答メッセージ」をオフ（二重に返さないため）
7. **試す**：自分のスマホで友だち追加して文を送る。受信箱の「LINE」に出たら、返信を書いて「承認して送る」。トークに届けば完了
8. 自動の案内を使うなら、「設定 → 受信箱」の「LINE の自動の案内」に文を入れて、「この文を承認して保存」を押す（空のあいだは何も返さない）

鍵を替えるときは、LINE Developers で発行し直し、`gcloud secrets versions add line-channel-token --data-file=-`（シークレットは `line-channel-secret`）で入れて、反映し直す。

## 別の会社のブランドの環境（ブランド2）

同じコードを、別の会社のブランドの環境にも反映できます。データ・鍵・つなぎ先はすべて別で、共有するのはコード・事務所のローカルLLMサーバー・手順だけです。

1. **アカウント**：ブランド2の会社の Workspace の代表のアカウントで、Google Cloud の請求先・プロジェクト2つ（検証・本番）・ログインの OAuth（「内部」。リダイレクト URI はブランド2の URL）を作る。SP-API のアプリ・広告 API・freee のアプリ・Claude Console も、ブランド2の会社で用意する
2. **`setup.sh`**：Cloud Shell でブランド2のアカウントになっていることを確かめてから（`gcloud config get-value account`）、`bash setup.sh stg ブランド2の検証のプロジェクトID stg.ブランド2のドメイン`、続けて `prod` で本番。バックアップの鍵は「ブランド2」と分かる名前で控える
3. **GitHub の Environment**：`brand2-staging` と `brand2-production` を作る（設定は手順7の3と同じ。`brand2-production` は `production` と、`brand2-staging` は `staging` とそろえる）。Variables は手順7と同じ名前で、ブランド2の値を入れる。さらに次を足す
   - `ZB_BRAND_NAME`：画面の左上・ブラウザのタブ・管理番号シールの印字に出す名前（30文字まで）。**ブランド2の環境には必ず入れ、ZERO-BIT の環境には入れない**（反映の前に確かめ、取り違えていれば止まる）
   - `ZB_BRAND_LOGO`：`none` にすると、商品画像の既定のロゴ（Zero-Craft）を使わない。ブランドのロゴは「出品台帳 → 素材と共通の文言」に上げて選ぶ
4. **反映**：Actions →「反映」→「Run workflow」→ `brand2-staging`、確かめてから `brand2-production`。名前が `production` で終わる行き先は本番として扱う（反映の前のバックアップ・SP-API・広告・Claude の鍵）
5. **自動の反映**：ブランド2の検証ができたら、**リポジトリの** Variables に `BRAND2_AUTO_DEPLOY` = `true` を足す。main に入ると、`staging` と `brand2-staging` の両方に自動で反映する（本番はどちらも手で）
6. **最初の代表**：手順9のコマンドに `--project=ブランド2のプロジェクトID` を付けて、ブランド2の代表のアドレスで動かす
7. **つなぎ先**：手順13〜22・24をブランド2の URL・アカウントで行う。Variables はすべて `brand2-*` の Environment に入れる。worker は事務所のサーバーに `/etc/zerobit-worker/brand2-production.env` を作り、`sudo systemctl enable --now zerobit-worker@brand2-production`（モデルは ZERO-BIT と同じものに固定する）

Variables を足したあとは、もう一度反映します（画面の題はコンテナを作るときに決まるため）。

## 困ったとき

### 「Error: Forbidden … does not have permission to get URL」と出る

Cloud Run が「ログインしていない人は通さない」設定のままになっています。会社の Google Workspace の下にプロジェクトを作ると、組織のポリシーで「誰でも（allUsers）」に権限を付けられないため、昔の `--allow-unauthenticated` では外せませんでした（反映のログに `Setting IAM policy failed` と出ます）。

今の「反映」は `--no-invoker-iam-check`（Cloud Run 側の確認を切る）を使うので、反映し直せば直ります。急ぐときは Cloud Shell で：

```
gcloud run services update zerobit --project=プロジェクトID --region=asia-northeast1 --no-invoker-iam-check
```

これで誰でも入れるようになるわけではありません。外からはロードバランサ（自社ドメイン）経由でしか届かず（`--ingress=internal-and-cloud-load-balancing`）、画面はアプリの Google ログインで守っています。

### 1つ前の版に戻す（画面）

Cloud Shell で：

```
gcloud run revisions list --service=zerobit --region=asia-northeast1     # 版の一覧（新しい順）
gcloud run services update-traffic zerobit --region=asia-northeast1 --to-revisions=1つ前の版の名前=100
```

マイグレーションは戻りません。データベースも戻すときは次へ。

### ホームに「データベースのバックアップが止まっています」と出る

1. Google Cloud（本番のプロジェクト）→「Cloud Run」→「ジョブ」→「zerobit-backup」→ 最後の実行の「ログ」を見る
2. よくある原因
   - 反映をまだしていない（ジョブがない）→ 手順11の4
   - `backup-age-recipient` や `db-backup-url` がない → `setup.sh` をもう一度動かす
   - データベースが止まっている・メンテナンス中 → 次の回で戻るか、1時間後にもう一度ホームを見る
3. 手で1回動かす：`gcloud run jobs execute zerobit-backup --region=asia-northeast1 --wait`

### 書類・写真の大阪への写しを確かめる

Google Cloud →「Storage Transfer Service」→「zerobit-files-to-osaka」で、1時間ごとの実行が「成功」になっているかを見ます。はじめの1回は、権限が行き渡る前に動いて失敗することがあります（次の回で成功すれば問題ありません）。

### ホームに「バックアップの大きさが急に変わりました」と出る

大量の登録や取り込みをしたあとなら問題ありません（次の回から、その大きさが「ふだん」になっていきます）。
覚えがないときは、データが暗号化されたり消されたりしていないかを、画面で確かめてください。おかしければ、**データベースに手を入れる前に**相談してください。大阪のバックアップは消せない期間があるので、残っています。

### バックアップから戻す（データベース）

まずは Cloud SQL の自動バックアップ（次の「データベースを過去の時点に戻す」）を使います。大阪のバックアップを使うのは、東京のリージョンが止まったときや、Cloud SQL のバックアップごと壊されたときです。

1. 大阪のバケット（`プロジェクトID-backup`）の `db/hourly/年/月/日/` から、戻したい時刻の `.dump.age` と、同じ名前の `.json`（控え）を落とす
2. パスワード管理ツール（または紙）の復号の鍵を、ファイル `key.txt` に1行で保存する
3. 復号して、中身の一覧が出るか確かめる
   ```
   age --decrypt -i key.txt -o db.dump 時分秒.dump.age
   pg_restore --list db.dump | head
   ```
4. 新しい空のデータベースに戻す（管理者で）。`.json` の `tables` に、表ごとの行数が書いてあるので、戻したあとの行数と比べる
   ```
   pg_restore --no-owner --role=postgres -d 新しいデータベース db.dump
   ```
5. 終わったら `key.txt`・`db.dump` を消す（`shred -u key.txt db.dump`）

毎月の試験（手順12）の `infra/restore-test.sh` が、1〜4を自動でやります（戻す先は一時的なデータベースで、最後に消します）。本番を戻すときも、まず試験と同じように一時的なデータベースに戻して中身を確かめてから切り替えます。

### データベースを過去の時点に戻す

- 反映の直前のバックアップ：Cloud SQL →「zerobit-db」→「バックアップ」で「反映の前 …」を選んで復元
- 任意の時点（本番は7日以内）：「バックアップ」→「ポイントインタイム リカバリ」で新しいインスタンスに複製して、中身を確かめてから切り替える
- どちらも、操作の前に必ず今の状態のバックアップを取る

### キーを替える

```
printf %s '新しい値' | gcloud secrets versions add sp-api-client-secret --data-file=-
```

そのあと Actions で本番を反映し直すと、新しい値が読まれます。SP-API のクライアントシークレットは**180日ごと**に替える決まりです。

#### 定期の取り込みの合言葉（zb-job-secret）を替える

Cloud Scheduler が注文の取り込みを呼ぶときの合言葉です。画面やチャットに出てしまったら、すぐ替えます。

1. Cloud Shell で本番のプロジェクトを選び、新しい値を作って入れる（値は画面に出ません）
   ```
   gcloud config set project 本番のプロジェクトID
   openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48 | gcloud secrets versions add zb-job-secret --data-file=-
   ```
2. Actions →「反映」→ `production` で反映し直す（画面が新しい合言葉を読む）
3. `bash setup.sh prod 本番のプロジェクトID app.自社ドメイン` をもう一度動かす（Cloud Scheduler が新しい合言葉を使うようになる）
4. 古い合言葉を使えなくする（`versions list` で一番新しいもの以外の番号を確かめて、`disable`）
   ```
   gcloud secrets versions list zb-job-secret
   gcloud secrets versions disable 1 --secret=zb-job-secret
   ```

2と3の間の数分は、取り込みが失敗します（次の回で戻ります）。

### 書類の保存期間のロック

本番のファイル置き場は「7年は消せない」設定にしてあります（`--retention-period=7y`）。運用が固まったら、取り消せないように**ロック**します（ロックすると期間を短くできなくなります）。

```
gcloud storage buckets update gs://本番のプロジェクトID-files --lock-retention-period
```

## まだ作っていないもの（使い始めてから）

- 自宅サーバーへのバックアップ（自宅から大阪のバケットを取りに行く）と、四半期の復元の訓練
- 設定画面の「今の版・最後のバックアップ・次の更新予定」
