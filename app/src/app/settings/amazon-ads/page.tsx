import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdsDisconnectButton, AdsProfileForm, AdsSyncButton } from "@/components/amazon-ads/ads-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { adsConfigFromEnv, adsRedirectUri, jpSellerProfiles } from "@/lib/amazon-ads/calc";
import { listAdsProfiles } from "@/lib/amazon-ads/client";
import { getAdsAccess, getAdsConnection } from "@/lib/amazon-ads/connection";
import { AD_PRODUCT_LABEL } from "@/lib/amazon-ads/calc";
import { adLatestDate, adsUnavailable } from "@/lib/amazon-ads/summary";
import { requireFinance } from "@/lib/auth/session";
import { ymd, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "Amazon 広告 | ZERO-BIT" };

const ERRORS: Record<string, string> = {
  not_configured: "広告 API の鍵がこの環境に設定されていません（docs/deploy.md 手順17）。",
  cancelled: "Amazon の画面で取り消されました。",
  expired: "時間が経ちすぎたか、別の画面から戻りました。もう一度「Amazon 広告につなぐ」を押してください。",
  no_profile: "このアカウントには、日本のマーケットプレイスの出品者の広告プロファイルがありません。広告を出しているセラーセントラルのアカウントでログインしてください。",
  failed: "Amazon 広告につなげませんでした。少し待ってからもう一度押してください。",
};

export default function AdsPage({ searchParams }: PageProps<"/settings/amazon-ads">) {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">Amazon 広告</h1>
      <Suspense fallback={<Loading />}>
        <Ads searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Ads({ searchParams }: { searchParams: PageProps<"/settings/amazon-ads">["searchParams"] }) {
  const [, q] = await Promise.all([requireFinance("/settings/amazon-ads"), searchParams]);
  const config = adsConfigFromEnv();
  const [conn, latest, unavailable] = await Promise.all([getAdsConnection(), adLatestDate(), adsUnavailable()]);
  // プロファイルがまだ決まっていなければ、選べるものを Amazon に聞く
  let profiles: { profileId: string; name: string }[] = [];
  if (config && conn && !conn.profileId && conn.status === "active") {
    const access = await getAdsAccess(config);
    if (access.ok) profiles = jpSellerProfiles(await listAdsProfiles({ accessToken: access.accessToken, clientId: config.clientId }).catch(() => []));
  }
  const error = typeof q.error === "string" ? ERRORS[q.error] : undefined;

  return (
    <>
      <p className="text-sm text-stone-700">
        スポンサープロダクト（SP）・スポンサーブランド（SB）・スポンサーディスプレイ（SD）のキャンペーンごとの実績（表示・クリック・広告費・広告経由の売上）を数時間おきに読み、売上サマリーに広告費・ACOS・ROAS を出します。
        読むだけで、入札や予算は変えません（変えるときは、変更案を承認してから。あとで足します）。
      </p>
      {error && (
        <p role="alert" className="rounded-md bg-red-100 px-4 py-3 text-sm text-red-900">
          {error}
        </p>
      )}
      {q.connected === "1" && !error && (
        <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-sm text-green-950">
          Amazon 広告につなぎました。
        </p>
      )}

      <Card title="接続">
        <div className="flex flex-col gap-4 px-5 py-4">
          {!config ? (
            <p className="text-sm text-stone-700">この環境には広告 API の鍵（ADS_CLIENT_ID・ADS_CLIENT_SECRET・ADS_TOKEN_KEY）がありません。docs/deploy.md の手順17で入れてください。</p>
          ) : !conn ? (
            <div className="flex flex-col gap-2">
              <a href="/settings/amazon-ads/start" className="flex h-11 items-center self-start rounded-md bg-blue-800 px-5 font-bold text-white">
                Amazon 広告につなぐ
              </a>
              <p className="text-xs text-stone-600">
                Amazon の開発者の画面（Login with Amazon のセキュリティプロファイル）の「許可された返信 URL」に <span className="font-mono">{adsRedirectUri(config)}</span> を入れておいてください。
              </p>
            </div>
          ) : (
            <>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
                <dt className="text-stone-600">状態</dt>
                <dd>{conn.status === "active" ? <Tag tone="green">つないでいる</Tag> : <Tag tone="red">つなぎ直しが要る</Tag>}</dd>
                <dt className="text-stone-600">プロファイル</dt>
                <dd>{conn.profileId ? `${conn.accountName ?? ""}（${conn.profileId}）` : "まだ選んでいません"}</dd>
                <dt className="text-stone-600">つないだ人</dt>
                <dd>
                  {conn.connectedBy}（{ymdHm(conn.connectedAt)}）
                </dd>
                <dt className="text-stone-600">最後に読んだ</dt>
                <dd>{conn.lastSyncedAt ? ymdHm(conn.lastSyncedAt) : "まだ"}</dd>
                <dt className="text-stone-600">実績がある日</dt>
                <dd>{latest ? `${ymd(latest)} まで` : "まだありません"}</dd>
                {unavailable.length > 0 && (
                  <>
                    <dt className="text-stone-600">読めないもの</dt>
                    <dd className="text-stone-700">
                      {unavailable.map((u) => (
                        <div key={`${u.what}-${u.product ?? "all"}`}>
                          {u.product ? AD_PRODUCT_LABEL[u.product] : "すべて"}の{u.what}：{u.error}
                        </div>
                      ))}
                    </dd>
                  </>
                )}
                {conn.lastError && (
                  <>
                    <dt className="text-stone-600">最後のエラー</dt>
                    <dd className="text-red-800">{conn.lastError}</dd>
                  </>
                )}
              </dl>
              {conn.status === "needs_reauth" && (
                <a href="/settings/amazon-ads/start" className="flex h-11 items-center self-start rounded-md bg-blue-800 px-5 font-bold text-white">
                  つなぎ直す
                </a>
              )}
              {!conn.profileId && conn.status === "active" && (
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-medium">広告のプロファイル（日本の出品者）を選んでください。</p>
                  {profiles.length > 0 ? <AdsProfileForm profiles={profiles} /> : <p className="text-sm text-stone-600">選べるプロファイルが見つかりません。</p>}
                </div>
              )}
              {conn.profileId && conn.status === "active" && <AdsSyncButton>今すぐ読み込む</AdsSyncButton>}
              <div className="border-t border-stone-100 pt-4">
                <AdsDisconnectButton />
              </div>
            </>
          )}
        </div>
      </Card>
    </>
  );
}
