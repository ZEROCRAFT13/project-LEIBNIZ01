import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { SyncStatementsButton, WalletableToggle } from "@/components/statements/statement-buttons";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { getFreeeConnection } from "@/lib/freee/connection";
import { getStatementSyncHealth, listStatementLines, listWalletables } from "@/lib/freee/statements";
import { yen, ymd, ymdHm } from "@/lib/format";
import { label, purchaseStatusLabel } from "@/lib/labels";
import type { StatementRow } from "@/lib/freee/statements";

export const metadata: Metadata = { title: "口座・カードの明細 | ZERO-BIT" };

const TYPE_LABEL = { bank_account: "銀行", credit_card: "カード", wallet: "その他" } as const;

export default function StatementsPage({ searchParams }: PageProps<"/finance/statements">) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">口座・カードの明細</h1>
        <Link href="/finance" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
          ← 売上・入金
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <Statements searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Statements({ searchParams }: { searchParams: PageProps<"/finance/statements">["searchParams"] }) {
  await requireFinance("/finance/statements");
  const { account, status } = await searchParams;
  const accountId = typeof account === "string" && /^\d{1,15}$/.test(account) ? Number(account) : null;
  const statusFilter = status === "unmatched" || status === "matched" || status === "ignored" || status === "expense" ? status : null;
  const configured = freeeConfigFromEnv() !== null;
  const [connection, health, walletables, lines] = await Promise.all([
    getFreeeConnection(),
    getStatementSyncHealth(),
    listWalletables(),
    listStatementLines(accountId, statusFilter),
  ]);
  const reason = !configured
    ? "この環境には freee の鍵がありません。"
    : !connection
      ? "freee につないでいません（設定の「freee との接続」から）。"
      : connection.status === "needs_reauth"
        ? "freee につなぎ直してください（設定の「freee との接続」から）。"
        : null;

  return (
    <>
      <Card
        title="freee の口座"
        aside={`最終データ取得：${health.lastSuccessAt ? ymdHm(health.lastSuccessAt) : "まだ読んでいません"}`}
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-700">
            freee が銀行・カードから取り込んだ明細を、毎日 4:41 に読みます（過去60日分を読み直します）。カードはすべて、銀行は出金だけを読みます（入金は振込人の名前が入るので読みません）。
            銀行の出金は、仕入先の「明細に出る名前」・デビット・
            <Link href="/settings/expenses" className="text-blue-800 underline">
              経費のルール
            </Link>
            のどれかに当たるものだけを残します（振込の相手の名前は残しません）。
          </p>
          {health.lastError && (
            <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
              最後の読み込みに失敗しました：{health.lastError}
            </p>
          )}
          {walletables.length === 0 ? (
            <p className="text-sm text-stone-600">まだ口座を読んでいません。「freee から今すぐ読む」を押すと、freee の口座が並びます。</p>
          ) : (
            <ul className="flex flex-col divide-y divide-stone-100 rounded-md border border-stone-200">
              {walletables.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
                  <Tag tone={w.type === "credit_card" ? "blue" : w.type === "bank_account" ? "green" : "gray"}>{TYPE_LABEL[w.type]}</Tag>
                  <Link href={`/finance/statements?account=${w.id}`} className="font-medium text-blue-800 underline">
                    {w.name}
                  </Link>
                  <span className="text-sm text-stone-600">明細 {w.lines}件</span>
                  {!w.enabled && <span className="text-sm text-stone-500">読まない</span>}
                  <span className="ml-auto">
                    <WalletableToggle id={w.id} enabled={w.enabled} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <SyncStatementsButton disabled={reason !== null} reason={reason} />
        </div>
      </Card>

      <Card
        title={accountId ? `明細（${walletables.find((w) => w.id === accountId)?.name ?? "口座"}）` : "明細（すべての口座）"}
        aside={<Filters accountId={accountId} status={statusFilter} />}
      >
        {lines.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">明細はまだありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-stone-600">
                <tr>
                  <th className="px-4 py-2 font-medium">日付</th>
                  <th className="px-4 py-2 font-medium">口座</th>
                  <th className="px-4 py-2 font-medium">摘要</th>
                  <th className="px-4 py-2 text-right font-medium">出金</th>
                  <th className="px-4 py-2 text-right font-medium">入金・返金</th>
                  <th className="px-4 py-2 font-medium">照合</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id} className="border-t border-stone-100">
                    <td className="whitespace-nowrap px-4 py-2">{ymd(l.txnDate)}</td>
                    <td className="whitespace-nowrap px-4 py-2">{l.account}</td>
                    <td className="px-4 py-2">{l.description || "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right font-mono">{l.entrySide === "expense" ? yen(l.amount) : ""}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right font-mono text-green-800">
                      {l.entrySide === "income" ? yen(l.amount) : ""}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <MatchCell row={l} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

const STATUS_FILTERS = [
  [null, "すべて"],
  ["unmatched", "未照合"],
  ["matched", "照合済み"],
  ["expense", "経費"],
  ["ignored", "対象外"],
] as const;

function Filters({ accountId, status }: { accountId: number | null; status: string | null }) {
  const href = (st: string | null) => {
    const q = new URLSearchParams();
    if (accountId) q.set("account", String(accountId));
    if (st) q.set("status", st);
    const qs = q.toString();
    return qs ? `/finance/statements?${qs}` : "/finance/statements";
  };
  return (
    <span className="flex flex-wrap items-center gap-3 text-sm">
      {STATUS_FILTERS.map(([st, text]) =>
        st === status ? (
          <span key={text} className="font-bold">
            {text}
          </span>
        ) : (
          <Link key={text} href={href(st)} className="text-blue-800 underline">
            {text}
          </Link>
        ),
      )}
      {accountId && (
        <Link href={status ? `/finance/statements?status=${status}` : "/finance/statements"} className="text-blue-800 underline">
          すべての口座
        </Link>
      )}
    </span>
  );
}

/** 照合の状態。照合済みは仕入先とモノ・支払いの状態。開くと何を買ったかが見える */
function MatchCell({ row }: { row: StatementRow }) {
  const open = (
    <Link href={`/finance/statements/${row.id}`} className="text-blue-800 underline">
      開く
    </Link>
  );
  if (row.matchStatus === "matched") {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Tag tone="green">照合済み</Tag>
        <span>{row.supplier}</span>
        <Tag tone={row.goodsStatus === "received" ? "green" : "blue"}>{label(purchaseStatusLabel, row.goodsStatus ?? "")}</Tag>
        {row.paidSource === "statement" ? <Tag tone="green">支払い済み</Tag> : <Tag tone="amber">残りの明細待ち</Tag>}
        {open}
      </span>
    );
  }
  if (row.matchStatus === "expense") {
    return (
      <span className="flex items-center gap-2">
        <Tag tone="blue">経費</Tag>
        <span>{row.expenseCategory}</span>
        {open}
      </span>
    );
  }
  if (row.matchStatus === "ignored") {
    return (
      <span className="flex items-center gap-2">
        <Tag tone="gray">対象外</Tag>
        {open}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <Tag tone="amber">未照合</Tag>
      {open}
    </span>
  );
}
