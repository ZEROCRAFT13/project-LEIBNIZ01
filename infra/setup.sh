#!/usr/bin/env bash
# =====================================================================
# Google Cloud に ZERO-BIT の検証環境・本番環境を用意する（Cloud Shell で、環境ごとに1回動かす）
#
#   bash infra/setup.sh stg  <プロジェクトID> <ドメイン>     例：bash infra/setup.sh stg  zerobit-stg  stg.example.jp
#   bash infra/setup.sh prod <プロジェクトID> <ドメイン>     例：bash infra/setup.sh prod zerobit-prod app.example.jp
#
# 反映の対象（GitHub の Environment の名前）はプロジェクト ID から決める。下の表にないプロジェクトは、4つ目に名前を書く：
#   bash infra/setup.sh stg  <プロジェクトID> <ドメイン> <Environment の名前>
#
# 何度動かしても大丈夫（あるものは作り直さない）。途中で止まったら、直してからもう一度動かす。
# ただし GitHub Actions から入る条件（Workload Identity）だけは、前に作ったものも今の条件に直す。
# 直す前の条件に戻すとき（条件と結び付けだけを変えて終わる）は、最後に --restore-old-wif を付ける。
# キー（SP-API・Google ログイン）は、ここで聞かれたときに直接打ち込む（画面に出ない。チャットには貼らない）。
# 作るもの：
#   Cloud SQL（PostgreSQL 16・東京・自動バックアップと任意の時点に戻す設定）、Cloud Storage（書類・写真）、
#   Secret Manager（キーとパスワード）、Artifact Registry（コンテナ）、サービスアカウント、
#   GitHub Actions から鍵なしで反映するための設定（Workload Identity）、
#   独自ドメインのためのロードバランサ（HTTPS の証明書は Google が自動で出す）、Cloud Scheduler（5分ごとの注文の取り込み）、
#   データベースのバックアップ（大阪のバケット・暗号化の鍵・1時間ごとに動かす設定。仕様書8章）
# Cloud Run のサービス（画面）とジョブ（マイグレーション・バックアップ）は、GitHub Actions が反映のときに作る。
# 前に動かした環境でも、もう一度動かせば足りないもの（バックアップなど）だけを足す。
# =====================================================================
set -euo pipefail

ENV_NAME="${1:-}"; PROJECT="${2:-}"; DOMAIN="${3:-}"
if [[ ! "$ENV_NAME" =~ ^(stg|prod)$ || -z "$PROJECT" || -z "$DOMAIN" || "$PROJECT" == -* || "$DOMAIN" == -* ]]; then
  echo "使い方：bash infra/setup.sh stg|prod <プロジェクトID> <ドメイン>"; exit 1
fi
GH_ENV_ARG=""; RESTORE_OLD_WIF=false
for a in "${@:4}"; do
  case "$a" in
    --restore-old-wif) RESTORE_OLD_WIF=true ;;
    -*) echo "✗ 知らない指定です：$a"; exit 1 ;;
    *) GH_ENV_ARG="$a" ;;
  esac
done
# このプロジェクトに反映してよい GitHub の Environment（docs/deploy.md の「環境の一覧」とそろえる）
case "$PROJECT" in
  zerobit-stg)  GH_ENV=staging ;;
  zerobit-prod) GH_ENV=production ;;
  luxarc-stg)   GH_ENV=brand2-staging ;;
  luxarc-prod)  GH_ENV=brand2-production ;;
  *)            GH_ENV="$GH_ENV_ARG" ;;
esac
if [[ ! "$GH_ENV" =~ ^[A-Za-z0-9_-]+$ ]]; then
  echo "✗ プロジェクト $PROJECT は一覧にありません。4つ目に GitHub の Environment の名前を書いてください（何も変えていません）"; exit 1
fi
if [[ -n "$GH_ENV_ARG" && "$GH_ENV_ARG" != "$GH_ENV" ]]; then
  echo "✗ プロジェクト $PROJECT の Environment は $GH_ENV です（$GH_ENV_ARG ではありません。何も変えていません）"; exit 1
fi
if [[ ( "$ENV_NAME" == prod && "$GH_ENV" != *production ) || ( "$ENV_NAME" == stg && "$GH_ENV" == *production ) ]]; then
  echo "✗ 検証と本番を取り違えていませんか：$ENV_NAME・$PROJECT・Environment $GH_ENV（何も変えていません）"; exit 1
fi
REGION=asia-northeast1
BACKUP_REGION=asia-northeast2   # 大阪（東京が止まっても残るように）
GITHUB_REPO="${GITHUB_REPO:-ZEROCRAFT13/project-LEIBNIZ01}"
GITHUB_REPO_ID="${GITHUB_REPO_ID:-1438898518}"   # リポジトリの番号（名前は変えたあとに他人が取れるが、番号は変わらない）
SQL_INSTANCE=zerobit-db
DB_NAME=zerobit
SERVICE=zerobit
BUCKET="${PROJECT}-files"
BACKUP_BUCKET="${PROJECT}-backup"
RUN_SA="zb-run@${PROJECT}.iam.gserviceaccount.com"
DEPLOY_SA="zb-deploy@${PROJECT}.iam.gserviceaccount.com"
MIGRATE_SA="zb-migrate@${PROJECT}.iam.gserviceaccount.com"   # マイグレーションだけ（管理者のパスワードを読めるのはこれだけ）
BACKUP_SA="zb-backup@${PROJECT}.iam.gserviceaccount.com"     # バックアップだけ（DB は読むだけ。置き場所には足すだけで、消せない）

if [[ "$ENV_NAME" == prod ]]; then
  SQL_TIER=db-custom-1-3840; BACKUPS_KEPT=30; LOG_DAYS=7
  # 大阪のバックアップを残す日数（1時間ごと・日・月・年）と、消せない期間
  KEEP_HOURLY=15; KEEP_DAILY=91; KEEP_MONTHLY=400; KEEP_YEARLY=3700; BACKUP_LOCK=14d
else
  SQL_TIER=db-f1-micro;      BACKUPS_KEPT=7;  LOG_DAYS=3
  KEEP_HOURLY=3;  KEEP_DAILY=14; KEEP_MONTHLY=60;  KEEP_YEARLY=400;  BACKUP_LOCK=1d
fi

say() { printf '\n\033[1m→ %s\033[0m\n' "$*"; }
ok()  { printf '  ✓ %s\n' "$*"; }
rand() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c "${1:-40}"; }

gcloud config set project "$PROJECT" >/dev/null
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')

# ---- GitHub Actions から入る条件（Workload Identity）。main の、決めた Environment を通ったジョブだけを通す ----
WIF_AT=(github --location=global --workload-identity-pool=github)
WIF_SET="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github"
WIF_MAPPING_OLD="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref"
WIF_CONDITION_OLD="assertion.repository == '${GITHUB_REPO}'"
WIF_MEMBER_OLD="${WIF_SET}/attribute.repository/${GITHUB_REPO}"
WIF_MAPPING="${WIF_MAPPING_OLD},attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment"
WIF_CONDITION="${WIF_CONDITION_OLD} && assertion.repository_id == '${GITHUB_REPO_ID}' && assertion.ref == 'refs/heads/main' && assertion.environment == '${GH_ENV}'"
WIF_MEMBER="${WIF_SET}/attribute.environment/${GH_ENV}"

wif_is() { # 項目の対応 条件 … 今の設定が、このとおりか
  local now; now=$(gcloud iam workload-identity-pools providers describe "${WIF_AT[@]}" --format=json) || exit 1
  printf '%s' "$now" | python3 -c 'import json, sys
p = json.load(sys.stdin)
want = dict(x.split("=", 1) for x in sys.argv[1].split(","))
sys.exit(0 if p.get("attributeMapping") == want and p.get("attributeCondition") == sys.argv[2] else 1)' "$1" "$2"
}
wif_set() { # 項目の対応 条件 … 違うときだけ直す
  wif_is "$1" "$2" && return 0
  gcloud iam workload-identity-pools providers update-oidc "${WIF_AT[@]}" --attribute-mapping="$1" --attribute-condition="$2" >/dev/null
}
wif_members() { # zb-deploy になれるもの（1行に1つ）
  gcloud iam service-accounts get-iam-policy "$DEPLOY_SA" --flatten='bindings[].members' \
    --filter='bindings.role=roles/iam.workloadIdentityUser' --format='value(bindings.members)'
}
wif_has() { local m; m=$(wif_members) || exit 1; grep -qxF -- "$1" <<<"$m"; }
wif_bind() { # 相手 … なければ足す
  wif_has "$1" || gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --role=roles/iam.workloadIdentityUser --member="$1" >/dev/null
}
wif_unbind() { # 相手 … あれば消す
  if wif_has "$1"; then
    gcloud iam service-accounts remove-iam-policy-binding "$DEPLOY_SA" --role=roles/iam.workloadIdentityUser --member="$1" >/dev/null
  fi
}
wif_check() { # 項目の対応 条件 相手 … 読み直して、このとおりでなければ止まる
  local m i
  for i in 1 2 3; do
    m=$(wif_members)
    if [[ "$m" == "$3" ]] && wif_is "$1" "$2"; then return 0; fi
    [[ "$i" == 3 ]] || sleep 10
  done
  echo "  ✗ GitHub Actions から入る条件が、決めたとおりになっていません。ここで止めました（この先の用意はまだです）"
  echo "    zb-deploy になれるもの（1つだけのはず：$3）："
  printf '%s\n' "${m:-（なし）}" | sed 's/^/      /'
  exit 1
}

if [[ "$RESTORE_OLD_WIF" == true ]]; then
  say "GitHub Actions から入る条件を、前の「リポジトリ全体」に戻す（ほかは何も変えない）"
  wif_bind "$WIF_MEMBER_OLD"
  wif_set "$WIF_MAPPING_OLD" "$WIF_CONDITION_OLD"
  wif_unbind "$WIF_MEMBER"
  wif_check "$WIF_MAPPING_OLD" "$WIF_CONDITION_OLD" "$WIF_MEMBER_OLD"
  ok "戻しました。行き渡るまで10分ほど待ってから、反映してください"
  echo "  ！ 別のブランチからも入れる状態です。原因を直したら、--restore-old-wif を付けずにもう一度動かしてください"
  exit 0
fi

say "使う機能（API）を有効にする（数分かかることがある）"
gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  cloudscheduler.googleapis.com artifactregistry.googleapis.com iam.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com compute.googleapis.com storage.googleapis.com storagetransfer.googleapis.com gmail.googleapis.com
ok "有効にしました"

say "コンテナの置き場所（Artifact Registry）"
gcloud artifacts repositories describe zerobit --location="$REGION" >/dev/null 2>&1 ||
  gcloud artifacts repositories create zerobit --repository-format=docker --location="$REGION" --description="ZERO-BIT"
ok "asia-northeast1/zerobit"

say "サービスアカウント（画面が動くとき用・GitHub から反映するとき用）"
gcloud iam service-accounts describe "$RUN_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create zb-run --display-name="ZERO-BIT 画面（Cloud Run）"
gcloud iam service-accounts describe "$DEPLOY_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create zb-deploy --display-name="ZERO-BIT 反映（GitHub Actions）"
gcloud iam service-accounts describe "$MIGRATE_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create zb-migrate --display-name="ZERO-BIT マイグレーション（Cloud Run ジョブ）"
gcloud iam service-accounts describe "$BACKUP_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create zb-backup --display-name="ZERO-BIT バックアップ（Cloud Run ジョブ）"
ok "zb-run・zb-deploy・zb-migrate・zb-backup"

say "データベース（Cloud SQL・PostgreSQL 16）。はじめては10分ほどかかる"
if ! gcloud sql instances describe "$SQL_INSTANCE" >/dev/null 2>&1; then
  gcloud sql instances create "$SQL_INSTANCE" --database-version=POSTGRES_16 --edition=ENTERPRISE \
    --region="$REGION" --tier="$SQL_TIER" --storage-type=SSD --storage-size=10 --storage-auto-increase \
    --backup-start-time=18:00 --enable-point-in-time-recovery --retained-backups-count="$BACKUPS_KEPT" \
    --retained-transaction-log-days="$LOG_DAYS" --maintenance-window-day=SUN --maintenance-window-hour=19 \
    --deletion-protection --database-flags=timezone=UTC
fi
gcloud sql databases describe "$DB_NAME" --instance="$SQL_INSTANCE" >/dev/null 2>&1 ||
  gcloud sql databases create "$DB_NAME" --instance="$SQL_INSTANCE"
CONN=$(gcloud sql instances describe "$SQL_INSTANCE" --format='value(connectionName)')
ok "$CONN（毎日 3:00 にバックアップ、$BACKUPS_KEPT 日分。任意の時点に戻せる）"

say "秘密情報（Secret Manager）"
secret_exists() { gcloud secrets describe "$1" >/dev/null 2>&1; }
put_secret() { # 名前 値
  if secret_exists "$1"; then printf %s "$2" | gcloud secrets versions add "$1" --data-file=- >/dev/null
  else printf %s "$2" | gcloud secrets create "$1" --replication-policy=user-managed --locations="$REGION" --data-file=- >/dev/null; fi
}
ask_secret() { # 名前 説明
  if secret_exists "$1"; then ok "$1（もうある。変えるときは gcloud secrets versions add）"; return; fi
  local v; read -r -s -p "  $2： " v; echo
  [[ -n "$v" ]] || { echo "  空のままにはできません"; exit 1; }
  put_secret "$1" "$v"; ok "$1"
}
# データベースのパスワードは、ここで作って Secret Manager にだけ置く（誰も見なくてよい）
if ! secret_exists db-admin-url; then
  ADMIN_PW=$(rand 40)
  gcloud sql users set-password postgres --instance="$SQL_INSTANCE" --password="$ADMIN_PW" >/dev/null
  put_secret db-admin-url "postgres://postgres:${ADMIN_PW}@localhost/${DB_NAME}?host=/cloudsql/${CONN}"
fi
if ! secret_exists zb-app-password; then
  APP_PW=$(rand 40)
  put_secret zb-app-password "$APP_PW"
  put_secret database-url "postgres://zb_app:${APP_PW}@localhost/${DB_NAME}?host=/cloudsql/${CONN}"
fi
if ! secret_exists zb-backup-password; then
  # バックアップ用のロール zb_backup のパスワード（マイグレーションのジョブが設定する）
  BACKUP_PW=$(rand 40)
  put_secret zb-backup-password "$BACKUP_PW"
  put_secret db-backup-url "postgres://zb_backup:${BACKUP_PW}@localhost/${DB_NAME}?host=/cloudsql/${CONN}"
fi
if ! secret_exists zb-pii-password; then
  # 個人情報の窓口（ロール zb_pii）のパスワード（マイグレーションのジョブが設定する）。受信箱などが使う
  PII_PW=$(rand 40)
  put_secret zb-pii-password "$PII_PW"
  put_secret database-url-pii "postgres://zb_pii:${PII_PW}@localhost/${DB_NAME}?host=/cloudsql/${CONN}"
fi
# 個人情報（問い合わせの本文・件名・相手）を暗号化する鍵と、検索用のハッシュの鍵。別々の値にする
secret_exists pii-enc-key  || put_secret pii-enc-key  "$(openssl rand -base64 32)"
secret_exists pii-hash-key || put_secret pii-hash-key "$(openssl rand -base64 32)"
secret_exists zb-job-secret || put_secret zb-job-secret "$(rand 48)"
ok "db-admin-url・zb-app-password・database-url・zb-backup-password・db-backup-url・zb-pii-password・database-url-pii・pii-enc-key・pii-hash-key・zb-job-secret（自動で作った）"
ask_secret google-client-id     "Google ログインのクライアント ID（docs/deploy.md の手順4で作ったもの）"
ask_secret google-client-secret "Google ログインのクライアント シークレット"
# freee（検証環境は freee のテスト用の事業所、本番は本番の事業所につなぐ。コールバック URL は1つのアプリに1つだけなので、環境ごとにアプリを作り、その環境のアプリの ID・Secret を入れる）。
# 空のまま Enter で飛ばせる（あとでもう一度動かせば聞かれる）。トークンを暗号化する鍵はここで作る
FREEE_READY=false
if secret_exists freee-client-id && secret_exists freee-client-secret; then
  ok "freee-client-id・freee-client-secret（もうある。変えるときは gcloud secrets versions add）"
  FREEE_READY=true
else
  read -r -p "  freee のアプリの Client ID（まだなら空のまま Enter）： " FREEE_ID
  if [[ -n "$FREEE_ID" ]]; then
    read -r -s -p "  freee のアプリの Client Secret： " FREEE_SECRET; echo
    [[ -n "$FREEE_SECRET" ]] || { echo "  空のままにはできません"; exit 1; }
    put_secret freee-client-id "$FREEE_ID"; put_secret freee-client-secret "$FREEE_SECRET"
    unset FREEE_SECRET
    ok "freee-client-id・freee-client-secret"
    FREEE_READY=true
  else
    ok "freee は飛ばしました（あとで setup.sh をもう一度動かせば聞かれます）"
  fi
fi
# Amazon 広告 API（本番だけ。広告の実績を読む）。Amazon の審査が通ってからの Client ID・Secret を入れる。空のまま Enter で飛ばせる
ADS_READY=false
if [[ "$ENV_NAME" == prod ]]; then
  if secret_exists ads-client-id && secret_exists ads-client-secret; then
    ok "ads-client-id・ads-client-secret（もうある。変えるときは gcloud secrets versions add）"
    ADS_READY=true
  else
    read -r -p "  Amazon 広告 API の Client ID（amzn1.application-oa2-client.… まだなら空のまま Enter）： " ADS_ID
    if [[ -n "$ADS_ID" ]]; then
      read -r -s -p "  Amazon 広告 API の Client Secret： " ADS_SECRET; echo
      [[ -n "$ADS_SECRET" ]] || { echo "  空のままにはできません"; exit 1; }
      put_secret ads-client-id "$ADS_ID"; put_secret ads-client-secret "$ADS_SECRET"
      unset ADS_SECRET
      ok "ads-client-id・ads-client-secret"
      ADS_READY=true
    else
      ok "Amazon 広告 API は飛ばしました（あとで setup.sh をもう一度動かせば聞かれます）"
    fi
  fi
  if [[ "$ADS_READY" == true ]]; then
    secret_exists ads-token-key || put_secret ads-token-key "$(openssl rand -base64 32)"
    ok "ads-token-key（広告 API のトークンを暗号化する鍵。自動で作った）"
  fi
fi
# Claude API（本番だけ。個人情報を含まない分析・改善案。いまは広告の変更案の補足）。Claude Console で作った API キーを入れる。空のまま Enter で飛ばせる
CLAUDE_READY=false
if [[ "$ENV_NAME" == prod ]]; then
  if secret_exists anthropic-api-key; then
    ok "anthropic-api-key（もうある。変えるときは gcloud secrets versions add）"
    CLAUDE_READY=true
  else
    read -r -s -p "  Claude API の API キー（sk-ant-… 画面には出ません。まだなら空のまま Enter）： " CLAUDE_KEY; echo
    if [[ -n "$CLAUDE_KEY" ]]; then
      [[ "$CLAUDE_KEY" == sk-ant-* ]] || { echo "  sk-ant- で始まるキーを入れてください"; exit 1; }
      put_secret anthropic-api-key "$CLAUDE_KEY"
      unset CLAUDE_KEY
      ok "anthropic-api-key"
      CLAUDE_READY=true
    else
      ok "Claude API は飛ばしました（あとで setup.sh をもう一度動かせば聞かれます）"
    fi
  fi
fi
# LINE 公式アカウント（受信箱）。環境ごとに別のチャネルをつなぐ（1つのチャネルの知らせの送り先は1つだけなので）。空のまま Enter で飛ばせる
LINE_READY=false
if secret_exists line-channel-secret && secret_exists line-channel-token; then
  ok "line-channel-secret・line-channel-token（もうある。変えるときは gcloud secrets versions add）"
  LINE_READY=true
else
  read -r -s -p "  LINE のチャネルシークレット（画面には出ません。まだなら空のまま Enter）： " LINE_SECRET; echo
  if [[ -n "$LINE_SECRET" ]]; then
    [[ "$LINE_SECRET" =~ ^[0-9a-f]{32}$ ]] || { echo "  チャネルシークレットは、0〜9 と a〜f の32文字です"; exit 1; }
    read -r -s -p "  LINE のチャネルアクセストークン（長期）： " LINE_TOKEN; echo
    [[ ${#LINE_TOKEN} -ge 40 && "$LINE_TOKEN" =~ ^[A-Za-z0-9+/=_.-]+$ ]] || { echo "  チャネルアクセストークンの形がちがいます（コピーし直してください）"; exit 1; }
    put_secret line-channel-secret "$LINE_SECRET"; put_secret line-channel-token "$LINE_TOKEN"
    unset LINE_SECRET LINE_TOKEN
    ok "line-channel-secret・line-channel-token"
    LINE_READY=true
  else
    ok "LINE は飛ばしました（あとで setup.sh をもう一度動かせば聞かれます）"
  fi
fi
# Gmail（仕入れ用のアドレスの注文確認メールを読む）のトークンを暗号化する鍵。いつも作っておく（使うのは GMAIL_ENABLED のとき）
secret_exists gmail-token-key || put_secret gmail-token-key "$(openssl rand -base64 32)"
ok "gmail-token-key（Gmail のトークンを暗号化する鍵。自動で作った）"
# スマホへの至急の知らせ（Web プッシュ）の鍵（P-256 の秘密鍵）。いつも作っておく（使うのは PUSH_ENABLED のとき）
secret_exists push-vapid-key || put_secret push-vapid-key "$(openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt)"
ok "push-vapid-key（スマホへの知らせの鍵。自動で作った）"
if [[ "$FREEE_READY" == true ]]; then
  secret_exists freee-token-key || put_secret freee-token-key "$(openssl rand -base64 32)"
  ok "freee-token-key（トークンを暗号化する鍵。自動で作った）"
fi
if [[ "$ENV_NAME" == prod ]]; then
  # 検証環境には入れない（本物の注文を検証に入れないため。ルール1）
  ask_secret sp-api-client-id     "SP-API のクライアント ID（amzn1.application-oa2-client.…）"
  ask_secret sp-api-client-secret "SP-API のクライアント シークレット"
  ask_secret sp-api-refresh-token "SP-API のリフレッシュトークン（Atzr|…）"
fi

say "書類・写真の置き場所（Cloud Storage）"
if ! gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  if [[ "$ENV_NAME" == prod ]]; then
    # 帳簿・証憑の保存期間（7年）は消せない。ロック（取り消せなくする）は、運用が決まってから docs/deploy.md の手順で行う
    gcloud storage buckets update "gs://$BUCKET" --retention-period=7y
  fi
fi
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$RUN_SA" --role=roles/storage.objectCreator >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$RUN_SA" --role=roles/storage.objectViewer >/dev/null
ok "gs://$BUCKET（画面は書く・読むだけ。消せない）"

say "バックアップの置き場所（大阪の Cloud Storage）"
if ! gcloud storage buckets describe "gs://$BACKUP_BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BACKUP_BUCKET" --location="$BACKUP_REGION" --uniform-bucket-level-access \
    --public-access-prevention --retention-period="$BACKUP_LOCK"
fi
LIFECYCLE=$(mktemp)
cat > "$LIFECYCLE" <<JSON
{"rule": [
  {"action": {"type": "Delete"}, "condition": {"age": ${KEEP_HOURLY},  "matchesPrefix": ["db/hourly/"]}},
  {"action": {"type": "Delete"}, "condition": {"age": ${KEEP_DAILY},   "matchesPrefix": ["db/daily/"]}},
  {"action": {"type": "Delete"}, "condition": {"age": ${KEEP_MONTHLY}, "matchesPrefix": ["db/monthly/"]}},
  {"action": {"type": "Delete"}, "condition": {"age": ${KEEP_YEARLY},  "matchesPrefix": ["db/yearly/"]}}
]}
JSON
gcloud storage buckets update "gs://$BACKUP_BUCKET" --lifecycle-file="$LIFECYCLE" >/dev/null
rm -f "$LIFECYCLE"
gcloud storage buckets add-iam-policy-binding "gs://$BACKUP_BUCKET" --member="serviceAccount:$BACKUP_SA" --role=roles/storage.objectCreator >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$BACKUP_BUCKET" --member="serviceAccount:$BACKUP_SA" --role=roles/storage.objectViewer >/dev/null
ok "gs://$BACKUP_BUCKET（大阪。1時間ごと ${KEEP_HOURLY}日・日 ${KEEP_DAILY}日・月 ${KEEP_MONTHLY}日・年 ${KEEP_YEARLY}日。${BACKUP_LOCK}は誰も消せない）"

say "書類・写真のファイルを大阪へ写す（Storage Transfer Service・1時間ごと）"
# 写すだけ（元にないものを消さない・同じ名前は上書きしない）。ファイルは中身のハッシュの名前なので、同じ名前なら同じ中身
# 転送サービスのアカウント（Google が作る）を調べる。API を有効にした直後は数分使えないことがあるので、待って試し直す
STS_SA=""
for i in $(seq 1 12); do
  STS_JSON=$(curl -sS -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "x-goog-user-project: ${PROJECT}" \
    "https://storagetransfer.googleapis.com/v1/googleServiceAccounts/${PROJECT}" || true)
  STS_SA=$(printf '%s' "$STS_JSON" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("accountEmail", ""))
except Exception: print("")')
  [[ -n "$STS_SA" ]] && break
  echo "  …転送サービスの準備を待っています（${i}/12）"
  sleep 15
done
if [[ -z "$STS_SA" ]]; then
  echo "  ✗ 転送サービスのアカウントを調べられませんでした。数分おいて、もう一度 setup.sh を動かしてください"
  printf '%s' "$STS_JSON" | python3 -c 'import json,sys
try: print("    （" + json.load(sys.stdin)["error"]["message"][:200] + "）")
except Exception: pass'
  exit 1
fi
# できたばかりのアカウントは、数分「ない」と言われることがあるので、待って試し直す
sts_bind() { # バケット 役割
  local i
  for i in $(seq 1 12); do
    gcloud storage buckets add-iam-policy-binding "gs://$1" --member="serviceAccount:$STS_SA" --role="$2" >/dev/null 2>&1 && return 0
    echo "  …転送サービスのアカウントができるのを待っています（${i}/12）"
    sleep 15
  done
  gcloud storage buckets add-iam-policy-binding "gs://$1" --member="serviceAccount:$STS_SA" --role="$2" >/dev/null
}
sts_bind "$BUCKET" roles/storage.objectViewer
sts_bind "$BUCKET" roles/storage.legacyBucketReader
sts_bind "$BACKUP_BUCKET" roles/storage.legacyBucketWriter
if ! gcloud transfer jobs describe zerobit-files-to-osaka >/dev/null 2>&1; then
  gcloud transfer jobs create "gs://$BUCKET" "gs://$BACKUP_BUCKET/files/" --name=zerobit-files-to-osaka \
    --description="ZERO-BIT 書類・写真を大阪へ（消さない・上書きしない）" \
    --schedule-repeats-every=1h --overwrite-when=never >/dev/null
fi
ok "gs://$BUCKET → gs://$BACKUP_BUCKET/files/（1時間ごと。はじめの1回は権限が行き渡るまで失敗することがある）"

say "バックアップの暗号化の鍵（age）"
if ! secret_exists backup-age-recipient; then
  command -v age-keygen >/dev/null || sudo apt-get install -y -qq age >/dev/null
  KEYDIR=$(mktemp -d -p /dev/shm 2>/dev/null || mktemp -d); chmod 700 "$KEYDIR"
  age-keygen -o "$KEYDIR/key.txt" 2>/dev/null
  RECIPIENT=$(age-keygen -y "$KEYDIR/key.txt")
  SECRET_KEY=$(grep '^AGE-SECRET-KEY-' "$KEYDIR/key.txt")
  cat <<KEY

  ───────────────────────────────────────────────────────────────────
  バックアップを戻すときに使う「復号の鍵」です（${ENV_NAME}）。この画面にしか出ません。
  クラウドには置きません。なくすと、バックアップから戻せなくなります。

    ${SECRET_KEY}

  1. パスワード管理ツールに「ZERO-BIT バックアップの鍵（${ENV_NAME}）」として保存する
  2. 紙に書き写して（または印刷して）、パスワード管理ツールとは別の場所に保管する（本番は必ず）
  ───────────────────────────────────────────────────────────────────
KEY
  while :; do
    read -r -s -p "  控えた鍵を、確かめのためにもう一度貼ってください（画面に出ません）： " AGAIN; echo
    [[ "$AGAIN" == "$SECRET_KEY" ]] && break
    echo "  違います。控えた鍵を見直して、もう一度貼ってください"
  done
  shred -u "$KEYDIR/key.txt" 2>/dev/null || rm -f "$KEYDIR/key.txt"
  rmdir "$KEYDIR"; unset SECRET_KEY AGAIN
  put_secret backup-age-recipient "$RECIPIENT"
  clear 2>/dev/null || true
  ok "鍵を控えたことを確かめました。クラウドには公開鍵（暗号化だけできる）だけを置きました"
else
  ok "backup-age-recipient（もうある）"
fi

say "権限"
RUN_SECRETS=(database-url database-url-pii pii-enc-key pii-hash-key google-client-id google-client-secret zb-job-secret gmail-token-key push-vapid-key)
[[ "$ENV_NAME" == prod ]] && RUN_SECRETS+=(sp-api-client-id sp-api-client-secret sp-api-refresh-token)
[[ "$FREEE_READY" == true ]] && RUN_SECRETS+=(freee-client-id freee-client-secret freee-token-key)
[[ "$ADS_READY" == true ]] && RUN_SECRETS+=(ads-client-id ads-client-secret ads-token-key)
[[ "$CLAUDE_READY" == true ]] && RUN_SECRETS+=(anthropic-api-key)
[[ "$LINE_READY" == true ]] && RUN_SECRETS+=(line-channel-secret line-channel-token)
for s in "${RUN_SECRETS[@]}"; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$RUN_SA" --role=roles/secretmanager.secretAccessor >/dev/null
done
for s in db-admin-url zb-app-password zb-backup-password zb-pii-password; do # マイグレーションのジョブだけが使う（画面からは管理者で入れない：ルール2）
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$MIGRATE_SA" --role=roles/secretmanager.secretAccessor >/dev/null
done
for s in db-backup-url backup-age-recipient; do # バックアップのジョブだけが使う
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$BACKUP_SA" --role=roles/secretmanager.secretAccessor >/dev/null
done
for sa in "$RUN_SA" "$MIGRATE_SA" "$BACKUP_SA"; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$sa" --role=roles/cloudsql.client --condition=None >/dev/null
done
for r in roles/run.admin roles/artifactregistry.writer roles/cloudsql.editor; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$DEPLOY_SA" --role="$r" --condition=None >/dev/null
done
for sa in "$RUN_SA" "$MIGRATE_SA" "$BACKUP_SA"; do
  gcloud iam service-accounts add-iam-policy-binding "$sa" --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser >/dev/null
done
ok "zb-run：アプリ用のDB・秘密情報・ファイル／zb-migrate：管理者でDB／zb-backup：DB を読んで大阪に置く／zb-deploy：反映・反映前のバックアップ"

say "GitHub Actions から鍵なしで反映する設定（Workload Identity）"
gcloud iam workload-identity-pools describe github --location=global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers describe github --location=global --workload-identity-pool=github >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools providers create-oidc github --location=global --workload-identity-pool=github \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="$WIF_MAPPING" --attribute-condition="$WIF_CONDITION"
# 前に作った環境は、今の条件に直す。結び付けは、新しいものを足し、行き渡るのを待ってから、古い「リポジトリ全体」を消す（反映を止めないため）
wif_set "$WIF_MAPPING" "$WIF_CONDITION"
wif_bind "$WIF_MEMBER"
if wif_has "$WIF_MEMBER_OLD"; then
  echo "  新しい結び付けが行き渡るまで10分待ちます（この1回だけ。この間は、マージも反映もしないでください）"
  for i in $(seq 10 -1 1); do echo "  …あと${i}分"; sleep 60; done
  wif_unbind "$WIF_MEMBER_OLD"
fi
wif_check "$WIF_MAPPING" "$WIF_CONDITION" "$WIF_MEMBER"
WIF_PROVIDER="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/providers/github"
ok "${GITHUB_REPO} の main の、Environment「${GH_ENV}」を通ったジョブだけが反映できる"

say "独自ドメイン（ロードバランサと HTTPS の証明書）"
gcloud compute addresses describe zerobit-ip --global >/dev/null 2>&1 || gcloud compute addresses create zerobit-ip --global
IP=$(gcloud compute addresses describe zerobit-ip --global --format='value(address)')
gcloud compute network-endpoint-groups describe zerobit-neg --region="$REGION" >/dev/null 2>&1 ||
  gcloud compute network-endpoint-groups create zerobit-neg --region="$REGION" --network-endpoint-type=serverless --cloud-run-service="$SERVICE"
gcloud compute backend-services describe zerobit-backend --global >/dev/null 2>&1 || {
  gcloud compute backend-services create zerobit-backend --global --load-balancing-scheme=EXTERNAL_MANAGED
  gcloud compute backend-services add-backend zerobit-backend --global --network-endpoint-group=zerobit-neg --network-endpoint-group-region="$REGION"
}
gcloud compute url-maps describe zerobit-https --global >/dev/null 2>&1 || gcloud compute url-maps create zerobit-https --global --default-service=zerobit-backend
gcloud compute ssl-certificates describe zerobit-cert --global >/dev/null 2>&1 ||
  gcloud compute ssl-certificates create zerobit-cert --global --domains="$DOMAIN"
gcloud compute target-https-proxies describe zerobit-https-proxy --global >/dev/null 2>&1 ||
  gcloud compute target-https-proxies create zerobit-https-proxy --global --url-map=zerobit-https --ssl-certificates=zerobit-cert
gcloud compute forwarding-rules describe zerobit-https-rule --global >/dev/null 2>&1 ||
  gcloud compute forwarding-rules create zerobit-https-rule --global --load-balancing-scheme=EXTERNAL_MANAGED \
    --address=zerobit-ip --target-https-proxy=zerobit-https-proxy --ports=443
# http:// で来たら https:// へ
if ! gcloud compute url-maps describe zerobit-http-redirect --global >/dev/null 2>&1; then
  cat > /tmp/zerobit-redirect.yaml <<YAML
name: zerobit-http-redirect
defaultUrlRedirect:
  httpsRedirect: true
  redirectResponseCode: MOVED_PERMANENTLY_DEFAULT
YAML
  gcloud compute url-maps import zerobit-http-redirect --global --source=/tmp/zerobit-redirect.yaml --quiet
fi
gcloud compute target-http-proxies describe zerobit-http-proxy --global >/dev/null 2>&1 ||
  gcloud compute target-http-proxies create zerobit-http-proxy --global --url-map=zerobit-http-redirect
gcloud compute forwarding-rules describe zerobit-http-rule --global >/dev/null 2>&1 ||
  gcloud compute forwarding-rules create zerobit-http-rule --global --load-balancing-scheme=EXTERNAL_MANAGED \
    --address=zerobit-ip --target-http-proxy=zerobit-http-proxy --ports=80
ok "$DOMAIN → $IP"

say "1時間ごとのバックアップ（Cloud Scheduler → Cloud Run ジョブ zerobit-backup）"
# ジョブは反映（GitHub Actions）のときにできる。それまでは動かしても「ない」と失敗するだけ
BACKUP_ARGS=(--location="$REGION" --schedule="7 * * * *" --time-zone="Asia/Tokyo" --http-method=POST
  --uri="https://run.googleapis.com/v2/projects/${PROJECT}/locations/${REGION}/jobs/zerobit-backup:run"
  --oauth-service-account-email="$BACKUP_SA" --oauth-token-scope="https://www.googleapis.com/auth/cloud-platform"
  --attempt-deadline=60s)
if gcloud scheduler jobs describe zerobit-backup --location="$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http zerobit-backup "${BACKUP_ARGS[@]}" >/dev/null
else
  gcloud scheduler jobs create http zerobit-backup "${BACKUP_ARGS[@]}" >/dev/null
fi
ok "毎時7分"

say "定期の処理の呼び出し（Cloud Scheduler → /api/jobs/…）"
JOB_SECRET=$(gcloud secrets versions access latest --secret=zb-job-secret)
make_job() { # 名前 スケジュール 呼ぶ先（/api/jobs/… のあと）
  # 合言葉（Bearer）を入れる引数は、作るときは --headers、直すときは --update-headers（名前が違う）。
  # 引数の間違いで gcloud が合言葉を画面に出さないよう、エラーの表示は捨てて、こちらの文だけを出す
  local args=(--location="$REGION" --schedule="$2" --time-zone="Asia/Tokyo" --http-method=POST
    --uri="https://${DOMAIN}/api/jobs/$3" --attempt-deadline=300s)
  local header="Authorization=Bearer ${JOB_SECRET}"
  if gcloud scheduler jobs describe "$1" --location="$REGION" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "$1" "${args[@]}" --update-headers="$header" >/dev/null 2>&1 ||
      { echo "  ✗ $1 を直せませんでした（gcloud scheduler jobs update http）"; exit 1; }
  else
    gcloud scheduler jobs create http "$1" "${args[@]}" --headers="$header" >/dev/null 2>&1 ||
      { echo "  ✗ $1 を作れませんでした（gcloud scheduler jobs create http）"; exit 1; }
  fi
}
make_job daily-checks "13 7 * * *" "daily-checks"
make_job gmail-purchases "*/10 * * * *" "gmail-purchases"
make_job gmail-inbox "*/5 * * * *" "gmail-inbox"   # 受信箱（GMAIL_INBOX_TO がなければ何もしない）
ok "仕入れの注文確認メールを読む（Gmail）：10分ごと（Gmail につなぐまでは何もしない）"
ok "毎日の見回り（在庫反映が遅れている仕入れの ToDo）：毎日 7:13"
if [[ "$FREEE_READY" == true ]]; then
  make_job freee-keepalive "41 4 * * *" "freee-keepalive"
  ok "freee のトークンの更新：毎日 4:41"
fi

if [[ "$ENV_NAME" == prod ]]; then
  say "Amazon からの定期の取り込み（Cloud Scheduler：注文は5分ごと、FBA の在庫と販売は1時間ごと、入金は毎日）"
  make_job amazon-orders "*/5 * * * *" "amazon-orders?mode=incremental"
  make_job amazon-orders-reconcile "40 4 * * *" "amazon-orders?mode=reconcile"
  make_job amazon-fba "17 * * * *" "amazon-fba"
  make_job amazon-finance "52 5 * * *" "amazon-finance"
  ok "注文：5分ごと・毎日 4:40 の照合／FBA の在庫と販売：毎時17分／入金と売上・手数料：毎日 5:52"
  if [[ "$ADS_READY" == true ]]; then
    make_job amazon-ads "23 */3 * * *" "amazon-ads"
    ok "Amazon 広告の実績：3時間ごと（23分。つなぐまでは何もしない）"
    make_job amazon-ads-hourly "3 * * * *" "amazon-ads-hourly"   # 予算の使い具合の記録と、承認した自動運用（入札だけ）
    ok "Amazon 広告の毎時の処理（予算の使い具合を残す・承認した自動運用で入札を変える）：毎時3分"
    make_job amazon-ads-sale "*/5 * * * *" "amazon-ads-sale"   # セールの始まり・終わりを毎時を待たずに反映し、至急の ToDo をスマホに知らせる
    ok "セールの見張りとスマホへの至急の知らせ：5分ごと"
  fi
fi

cat <<DONE

=====================================================================
✓ ${ENV_NAME} の用意ができました。次の値を docs/deploy.md の手順どおり GitHub に入れてください（秘密ではありません）

  GCP_PROJECT_ID     = ${PROJECT}
  GCP_WIF_PROVIDER   = ${WIF_PROVIDER}
  GCP_DEPLOY_SA      = ${DEPLOY_SA}
  GCP_RUN_SA         = ${RUN_SA}
  GCP_MIGRATE_SA     = ${MIGRATE_SA}
  GCP_SQL_CONNECTION = ${CONN}
  ZB_DOMAIN          = ${DOMAIN}
  ZB_STORAGE_BUCKET  = ${BUCKET}
  ZB_BACKUP_BUCKET   = ${BACKUP_BUCKET}
  GCP_BACKUP_SA      = ${BACKUP_SA}

そしてドメインの DNS に、次の A レコードを足してください（HTTPS の証明書は、足してから 15〜60 分で自動で出ます）

  ${DOMAIN}.   A   ${IP}
=====================================================================
DONE
