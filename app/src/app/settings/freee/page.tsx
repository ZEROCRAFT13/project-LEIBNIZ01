import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CheckFreeeButton, DisconnectFreeeButton } from "@/components/freee/freee-buttons";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { freeeConfigFromEnv, freeeConfigProblem, freeeRedirectUri, shownCompanyId } from "@/lib/freee/client";
import { getFreeeConnection } from "@/lib/freee/connection";
import { brandName } from "@/lib/brand";

export const metadata: Metadata = { title: "freee との接続" };

const ERRORS: Record<string, string> = {
  not_configured: "freee の鍵（クライアント ID・シークレット）がこの環境に設定されていません。",
  cancelled: "freee の画面で取り消されました。",
  expired: "時間が経ちすぎたか、別の画面から戻りました。もう一度「freee に接続」を押してください。",
  no_company: "事業所が選ばれていません。freee の画面で事業所を選んでください。",
  failed: "freee につなげませんでした。少し待ってからもう一度押してください。",
  wrong_company:
    "この環境でつないでよい事業所ではありません（検証はテスト用の事業所、本番は本番の事業所）。freee の画面で正しい事業所を選んでください。つながずに戻りました。",
};

const BAD_COMPANY_ID =
  "GitHub の Variables の FREEE_COMPANY_ID の書き方が正しくないため、つなげません。半角の数字だけで書いてください（ハイフン・空白・文字は入れない）。分からなければ空にして反映し、一度つなごうとすると、選んだ事業所の ID が出ます。";

export default function FreeePage({ searchParams }: PageProps<"/settings/freee">) {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/finance" className="text-sm text-blue-800 hover:underline">
        ← 売上・入金
      </Link>
      <h1 className="text-2xl font-bold">freee との接続</h1>
      <Suspense fallback={<Loading />}>
        <Connection searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Connection({ searchParams }: { searchParams: PageProps<"/settings/freee">["searchParams"] }) {
  const [, q] = await Promise.all([requireFinance("/settings/freee"), searchParams]);
  const config = freeeConfigFromEnv();
  const problem = freeeConfigProblem();
  const conn = await getFreeeConnection();
  const error =
    q.error === "not_configured" && problem === "bad_company_id"
      ? BAD_COMPANY_ID
      : typeof q.error === "string"
        ? ERRORS[q.error]
        : undefined;
  const chosen = q.error === "wrong_company" ? shownCompanyId(q.chosen) : null;

  return (
    <Card title="接続の状態" aside={conn ? `最終更新：${conn.lastRefreshedAt ? ymdHm(conn.lastRefreshedAt) : "—"}` : undefined}>
      <div className="flex flex-col gap-4 px-5 py-4">
        {q.connected === "1" && (
          <p role="status" className="rounded-md bg-green-100 px-3 py-2 text-sm text-green-950">
            freee につなぎました。
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
            {error}
            {chosen && (
              <>
                <br />
                freee で選ばれた事業所：ID {chosen}。これが正しい事業所なら、GitHub の Variables の FREEE_COMPANY_ID をこの番号にして、反映し直してください。
              </>
            )}
          </p>
        )}

        {conn ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-stone-600">事業所</dt>
            <dd className="font-bold">
              {conn.companyName}（ID {conn.companyId}）
              {config?.allowedCompanyId != null && config.allowedCompanyId !== conn.companyId && (
                <span className="ml-2 font-normal text-red-800">この環境でつないでよい事業所ではありません。解除してください</span>
              )}
            </dd>
            <dt className="text-stone-600">状態</dt>
            <dd>{conn.status === "active" ? <Tag tone="green">つながっている</Tag> : <Tag tone="red">つなぎ直しが必要</Tag>}</dd>
            <dt className="text-stone-600">つないだ人</dt>
            <dd>
              {conn.connectedBy}（{ymdHm(conn.connectedAt)}）
            </dd>
            {conn.lastError && (
              <>
                <dt className="text-stone-600">最後のエラー</dt>
                <dd className="text-red-800">{conn.lastError}</dd>
              </>
            )}
          </dl>
        ) : (
          <p className="text-sm text-stone-600">
            まだ freee につないでいません。つなぐと、{brandName()} が freee の勘定科目・口座の明細を読み、確かめた取引を登録できるようになります。
          </p>
        )}

        {config && (
          <p className="text-sm text-stone-600">
            {config.allowedCompanyId != null
              ? `この環境でつなげる事業所：ID ${config.allowedCompanyId}（それ以外を選ぶと断ります）`
              : "この環境でつなげる事業所が決まっていません（GitHub の Variables の FREEE_COMPANY_ID）。検証と本番で違う事業所にするため、入れておいてください。"}
          </p>
        )}

        {config ? (
          <a
            href="/settings/freee/start"
            className="flex h-11 w-fit items-center rounded-md bg-blue-800 px-5 font-bold text-white"
          >
            {conn ? (conn.status === "active" ? "別の事業所につなぎ直す" : "freee につなぎ直す") : "freee に接続"}
          </a>
        ) : problem === "bad_company_id" ? (
          <p className="text-sm text-stone-600">{BAD_COMPANY_ID}</p>
        ) : (
          <p className="text-sm text-stone-600">
            この環境には freee の鍵がないため、つなげません。手順は「freee API 連携の手順書」を見てください。
          </p>
        )}
        {conn?.status === "active" && <CheckFreeeButton />}
        {conn && <DisconnectFreeeButton />}

        {config && (
          <p className="text-xs text-stone-500">
            freee のアプリのコールバック URL：<span className="font-mono">{freeeRedirectUri(config)}</span>
          </p>
        )}
      </div>
    </Card>
  );
}
