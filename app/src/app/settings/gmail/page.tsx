import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DisconnectGmailButton, ReadGmailButtons, ReadWithAiButton } from "@/components/gmail/gmail-buttons";
import { Card, Loading, Tag } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { gmailConfigFromEnv, gmailRedirectUri } from "@/lib/gmail/client";
import { getGmailConnection } from "@/lib/gmail/connection";
import { lastScheduledRead, listGmailLog, listNotOrderSenders, listShopMailCounts } from "@/lib/gmail/import";
import { SUPPORTED_SHOPS } from "@/lib/order-mail";
import { listMailEvents, MAIL_EVENT_WAIT_DAYS } from "@/lib/purchase-mail-events";
import { DELIVERED_MAIL_SHOPS, SHIPPING_MAIL_SHOPS } from "@/lib/shipping-mail";

export const metadata: Metadata = { title: "Gmail（仕入れのメール）" };

const ERRORS: Record<string, string> = {
  not_configured: "Gmail の鍵がこの環境に設定されていません（docs/deploy.md 手順15）。",
  cancelled: "Google の画面で取り消されました。",
  expired: "時間が経ちすぎたか、別の画面から戻りました。もう一度「Gmail につなぐ」を押してください。",
  wrong_address: "このアドレスはつなげません（会社のアドレスで、この環境で決めた仕入れ用のアドレスだけ）。Google の画面で正しいアカウントを選んでください。",
  no_scope: "メールを読む権限が許可されませんでした。同意の画面で「メールの表示」にチェックを入れてください。",
  failed: "Gmail につなげませんでした。少し待ってからもう一度押してください。",
};

const CARRIER: Record<string, string> = {
  yamato: "ヤマト",
  sagawa: "佐川",
  japanpost: "日本郵便",
  seino: "西濃",
  amazon: "Amazon",
  other: "その他",
};

const EVENT_STATUS: Record<string, { label: string; tone: "green" | "gray" | "amber" | "red" }> = {
  waiting: { label: "仕入れの確定待ち", tone: "amber" },
  applied: { label: "反映した", tone: "green" },
  skipped: { label: "反映しなかった", tone: "red" },
};

const RESULT: Record<string, { label: string; tone: "green" | "gray" | "amber" | "red" }> = {
  draft: { label: "下書きを作った", tone: "green" },
  shipping: { label: "発送・配達の知らせ", tone: "green" },
  not_order: { label: "注文のメールではない", tone: "gray" },
  duplicate: { label: "もうある", tone: "amber" },
  error: { label: "読めない", tone: "red" },
};

const SHOP_COLUMNS = [
  ["purchased", "仕入れにした"],
  ["open", "確定待ち"],
  ["waiting", "AI 待ち"],
  ["unreadable", "読めない"],
  ["shipping", "発送・配達"],
  ["duplicate", "もうある"],
  ["closed", "経費など"],
  ["notOrder", "注文ではない"],
] as const;

export default function GmailPage({ searchParams }: PageProps<"/settings/gmail">) {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/purchases" className="text-sm text-blue-800 hover:underline">
        ← 仕入れ
      </Link>
      <h1 className="text-2xl font-bold">Gmail（仕入れのメール）</h1>
      <Suspense fallback={<Loading />}>
        <Gmail searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

/** 読めなかったメールの、ローカルLLMの読み取りの様子 */
function AiReadState({ row }: { row: Awaited<ReturnType<typeof listGmailLog>>[number] }) {
  const job = row.aiJob;
  if (job && (job.status === "queued" || job.status === "claimed")) {
    return <span className="text-stone-600">ローカルLLMが読む順番を待っています{job.error ? `（${job.error}）` : ""}</span>;
  }
  return (
    <span className="flex flex-col gap-1">
      {job?.status === "failed" && job.error && <span className="text-amber-800">ローカルLLMでも読めませんでした：{job.error}</span>}
      {!row.aiReadAt && <ReadWithAiButton id={row.id} again={Boolean(job)} />}
    </span>
  );
}

async function Gmail({ searchParams }: { searchParams: PageProps<"/settings/gmail">["searchParams"] }) {
  const [, q] = await Promise.all([requirePurchaser("/settings/gmail"), searchParams]);
  const config = gmailConfigFromEnv();
  const [conn, log, events, shops, others, lastRead] = await Promise.all([
    getGmailConnection(),
    listGmailLog(),
    listMailEvents(),
    listShopMailCounts(),
    listNotOrderSenders(),
    lastScheduledRead(),
  ]);
  const error = typeof q.error === "string" ? ERRORS[q.error] : undefined;

  return (
    <>
      <Card title="接続の状態" aside={conn?.lastReadAt ? `最終データ取得：${ymdHm(conn.lastReadAt)}` : undefined}>
        <div className="flex flex-col gap-4 px-5 py-4">
          {q.connected === "1" && (
            <p role="status" className="rounded-md bg-green-100 px-3 py-2 text-sm text-green-950">
              Gmail につなぎました。10分ごとに新しいメールを読みます。
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
              {error}
            </p>
          )}
          <p className="text-sm text-stone-700">
            仕入れ用のアドレスに届いた注文確認メール（{SUPPORTED_SHOPS.join("・")}）を10分ごとに読み、仕入れの下書きを作ります。まだ読んでいないメールが多いときは、60日前の分まで、150通ずつ自動で読み進めます。Gmail は読むだけで、送ったり消したりはしません。メールの本文は保存しません（宛名・住所が入るため）。下書きは、仕入れ →「下書き」で確かめて確定してください。
          </p>
          <p className="text-sm text-stone-700">
            発送のお知らせ（{SHIPPING_MAIL_SHOPS.join("・")}）からは注文番号と追跡番号を読み、その仕入れを「輸送中」にします。配達済みのメール（{DELIVERED_MAIL_SHOPS.join("・")}）からは、その仕入れを「到着済み」にします。仕入れがまだ下書きのときは、確定したときに反映します（{MAIL_EVENT_WAIT_DAYS}日まで待ちます）。
          </p>
          {conn ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
              <dt className="text-stone-600">アドレス</dt>
              <dd className="font-bold">{conn.email}</dd>
              <dt className="text-stone-600">状態</dt>
              <dd>{conn.status === "active" ? <Tag tone="green">つながっている</Tag> : <Tag tone="red">つなぎ直しが必要</Tag>}</dd>
              <dt className="text-stone-600">つないだ人</dt>
              <dd>
                {conn.connectedBy}（{ymdHm(conn.connectedAt)}）
              </dd>
              <dt className="text-stone-600">受信箱の返信</dt>
              <dd>
                {conn.canSend ? (
                  <Tag tone="green">送れる</Tag>
                ) : (
                  <span className="text-[#7a2e05]">送信の許可がありません。受信箱から返信を送るには「Gmail につなぎ直す」を押し、同意の画面ですべてにチェックを入れてください。</span>
                )}
              </dd>
              {conn.lastError && (
                <>
                  <dt className="text-stone-600">最後のエラー</dt>
                  <dd className="text-red-800">{conn.lastError}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="text-sm text-stone-600">まだ Gmail につないでいません。</p>
          )}
          {config && (
            <p className="text-sm text-stone-600">
              {config.allowedAddress ? `この環境でつなげるアドレス：${config.allowedAddress}` : `この環境でつなげるアドレス：@${config.domain} のアドレス（GitHub の Variables の GMAIL_ADDRESS で1つに決められます）`}
              {config.toAddress ? `。読むのは ${config.toAddress} あてに届いたメールだけです（GMAIL_TO）` : ""}
            </p>
          )}
          {config ? (
            <a href="/settings/gmail/start" className="flex h-11 items-center self-start rounded-md bg-blue-800 px-4 font-bold text-white">
              {conn ? "Gmail につなぎ直す" : "Gmail につなぐ"}
            </a>
          ) : (
            <p className="text-sm text-red-900">{ERRORS.not_configured}</p>
          )}
          {config && <p className="text-xs text-stone-500">Google の OAuth クライアントに登録する戻り先：{gmailRedirectUri(config)}</p>}
          {conn?.status === "active" && <ReadGmailButtons />}
          {conn && <DisconnectGmailButton />}
        </div>
      </Card>

      <Card title="ショップごとの結果" aside="最近60日に受け取ったメールの数">
        {shops.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <div className="overflow-x-auto px-5 py-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-300 text-left text-stone-600">
                  <th className="py-1 pr-3 font-medium">ショップ</th>
                  {SHOP_COLUMNS.map(([key, label]) => (
                    <th key={key} className="px-2 py-1 text-right font-medium whitespace-nowrap">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shops.map((s) => (
                  <tr key={s.shop} className="border-b border-stone-100 last:border-0">
                    <td className="py-2 pr-3">{s.shop}</td>
                    {SHOP_COLUMNS.map(([key]) => (
                      <td key={key} className={`px-2 py-2 text-right font-mono ${key === "unreadable" && s[key] > 0 ? "font-bold text-red-800" : ""}`}>
                        {s[key]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-col gap-2 border-t border-stone-200 px-5 py-3 text-sm text-stone-600">
          {lastRead && (
            <p>
              10分ごとの読み込み（{ymdHm(lastRead.at)}）：60日分で {lastRead.listed}通、まだ読んでいないメール <b>{lastRead.remaining}通</b>
            </p>
          )}
          {others.length > 0 && (
            <details>
              <summary className="cursor-pointer">注文のメールではないと判断した {others.reduce((n, o) => n + o.n, 0)}通の送り主</summary>
              <p className="pt-2 break-words">{others.map((o) => `${o.sender ?? "個人のアドレス・不明"} ${o.n}通${o.empty > 0 ? `（本文なし ${o.empty}通）` : ""}`).join("、")}</p>
            </details>
          )}
        </div>
      </Card>

      <Card title="発送・配達の知らせ" aside="新しい順、30件">
        {events.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul>
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 px-5 py-2 text-sm last:border-0">
                <span className="text-stone-600">{ymdHm(e.occurredAt)}</span>
                <span>
                  {e.supplierName} {e.orderNo}
                </span>
                <span>{e.event === "shipped" ? `発送 ${CARRIER[e.carrier ?? "other"] ?? e.carrier} ${e.trackingNo}` : "配達済み"}</span>
                <Tag tone={EVENT_STATUS[e.status].tone}>{EVENT_STATUS[e.status].label}</Tag>
                {e.purchaseId && (
                  <Link href={`/purchases/${e.purchaseId}`} className="text-blue-800 underline">
                    仕入れ #{e.purchaseId}
                  </Link>
                )}
                {e.byAi && <Tag tone="gray">ローカルLLMが読んだ</Tag>}
                {e.note && <span className="text-stone-600">{e.note}</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="最近読んだメール" aside="新しい順、30件（本文・件名は持っていません）">
        {log.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul>
            {log.map((m) => (
              <li key={m.messageId} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 px-5 py-2 text-sm last:border-0">
                <span className="text-stone-600">{m.receivedAt ? ymdHm(m.receivedAt) : "—"}</span>
                <Tag tone={RESULT[m.result]?.tone ?? "gray"}>{RESULT[m.result]?.label ?? m.result}</Tag>
                {m.draftId ? (
                  <Link href={`/purchases/drafts/${m.draftId}`} className="text-blue-800 underline">
                    下書き #{m.draftId}
                  </Link>
                ) : (
                  <span className="text-stone-600">{m.detail}</span>
                )}
                {m.aiReadAt && <Tag tone="gray">ローカルLLMが読んだ</Tag>}
                {m.result === "error" && <AiReadState row={m} />}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
