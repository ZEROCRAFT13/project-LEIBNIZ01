import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { SyncFinanceButton } from "@/components/finance/sync-finance-button";
import { Card, Loading, Tag } from "@/components/ui";
import { FINANCE_CATEGORY_LABELS, type FinanceCategory } from "@/lib/amazon/finance-calc";
import { getFinanceSyncHealth } from "@/lib/amazon/finance-sync";
import { spApiConfigFromEnv } from "@/lib/amazon/sp-api";
import { listOtherLabels, listSettlements, listTransactionKinds, type SettlementRow } from "@/lib/amazon-finance";
import { requireFinance } from "@/lib/auth/session";
import { ymd, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "売上・入金 | ZERO-BIT" };

export default function FinancePage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">売上・入金（Amazon）</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/finance/profit" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            機種ごとの粗利 →
          </Link>
          <Link href="/finance/inventory" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            在庫の評価 →
          </Link>
          <Link href="/finance/freee-deals" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            freee への記帳 →
          </Link>
          <Link href="/finance/statements" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            口座・カードの明細 →
          </Link>
          <Link href="/finance/expenses" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            経費 →
          </Link>
          <Link href="/finance/part-sales" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            部品の販売 →
          </Link>
          <Link href="/settings/freee" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            freee との接続 →
          </Link>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <Settlements />
      </Suspense>
    </main>
  );
}

/** 円（マイナスは −¥1,000） */
function money(n: number): string {
  if (n === 0) return "¥0";
  return `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
}

const COLUMNS: FinanceCategory[] = ["sales", "promotion", "tax", "refund", "amazon_fees", "fba_fees", "ads", "other"];

function StatusTag({ s }: { s: SettlementRow }) {
  if (s.status === "Open") return <Tag tone="amber">締め前</Tag>;
  if (!s.complete) return <Tag tone="gray">取り込み途中</Tag>;
  return <Tag tone="green">締め済み</Tag>;
}

function Check({ s }: { s: SettlementRow }) {
  if (s.diff === null) return <span className="text-stone-500">—</span>;
  if (s.diff === 0) return <Tag tone="green">合う</Tag>;
  return <Tag tone="red">差額 {money(s.diff)}</Tag>;
}

async function Settlements() {
  await requireFinance("/finance");
  const configured = spApiConfigFromEnv() !== null;
  const [rows, health, others] = await Promise.all([listSettlements(12), getFinanceSyncHealth(configured), listOtherLabels()]);
  const kinds = await listTransactionKinds(rows.map((r) => r.id));

  return (
    <>
      <Card
        title="入金ごとの売上と手数料"
        aside={`最終データ取得：${health.lastSuccessAt ? ymdHm(health.lastSuccessAt) : "—"}`}
      >
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-600">
            Amazon の入金（だいたい2週間ごと）ごとに、取引の内訳を区分に分けて足しています。手数料・広告費・返金はマイナスです。
            「検算」は、Amazon が示す入金額と、取り込んだ取引の合計が合うかどうかです（締まった入金だけ）。毎日自動で取り込みます。
          </p>
          {health.stale && (
            <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">
              取り込みが30時間以上成功していません。数字が古いかもしれません。{health.lastError ? `最後のエラー：${health.lastError}` : ""}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="text-sm text-stone-600">まだ入金の記録がありません。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[68rem] text-sm">
                <thead>
                  <tr className="border-b border-stone-300 text-left text-stone-600">
                    <th className="py-1 pr-3 font-medium">期間</th>
                    <th className="py-1 pr-3 font-medium">入金日</th>
                    <th className="py-1 pr-3 font-medium">状態</th>
                    {COLUMNS.map((c) => (
                      <th key={c} className="py-1 pr-3 text-right font-medium">
                        {FINANCE_CATEGORY_LABELS[c]}
                      </th>
                    ))}
                    <th className="py-1 pr-3 text-right font-medium">入金額</th>
                    <th className="py-1 font-medium">検算</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.id} className="border-b border-stone-100 align-top last:border-0">
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {ymd(s.periodStart)} 〜 {s.periodEnd ? ymd(s.periodEnd) : "（集計中）"}
                        <div className="text-xs text-stone-500">取引 {s.transactions}件</div>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{s.depositDate ?? "—"}</td>
                      <td className="py-2 pr-3">
                        <StatusTag s={s} />
                      </td>
                      {COLUMNS.map((c) => (
                        <td key={c} className={`py-2 pr-3 text-right whitespace-nowrap ${s.totals[c] < 0 ? "text-red-800" : ""}`}>
                          {s.totals[c] === 0 ? <span className="text-stone-400">—</span> : money(s.totals[c])}
                        </td>
                      ))}
                      <td className="py-2 pr-3 text-right font-bold whitespace-nowrap">
                        {money(s.total)}
                        {s.status === "Open" && <div className="text-xs font-normal text-stone-500">今の時点</div>}
                      </td>
                      <td className="py-2">
                        <Check s={s} />
                        {s.beginningBalance ? (
                          <div className="mt-1 text-xs text-stone-500">前回からの繰越 {money(s.beginningBalance)}</div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <SyncFinanceButton disabled={!configured} />
        </div>
      </Card>

      {kinds.length > 0 && (
        <Card title="取引の種類ごと" aside="検算が合わないときの確認用">
          <div className="flex flex-col gap-2 px-5 py-4">
            <p className="text-sm text-stone-600">
              入金ごとに、取引を種類・説明・状態で分けた件数と合計です。支払い保留になった注文は、保留が解けたときの取引（RELEASED）で数えます（保留された元の取引は取り込みません）。Transfer
              は前回の入金の振込で、検算には入れません。
            </p>
            {rows.map((s) => {
              const list = kinds.filter((k) => k.sid === s.id);
              if (list.length === 0) return null;
              return (
                <details key={s.id} className="rounded-md border border-stone-200">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-3 px-3 py-2 text-sm">
                    <span>
                      {ymd(s.periodStart)} 〜 {s.periodEnd ? ymd(s.periodEnd) : "（集計中）"}
                    </span>
                    <Check s={s} />
                  </summary>
                  <div className="overflow-x-auto px-3 pb-3">
                    <table className="w-full min-w-[36rem] text-sm">
                      <thead>
                        <tr className="border-b border-stone-300 text-left text-stone-600">
                          <th className="py-1 pr-3 font-medium">種類</th>
                          <th className="py-1 pr-3 font-medium">説明</th>
                          <th className="py-1 pr-3 font-medium">状態</th>
                          <th className="py-1 pr-3 text-right font-medium">件数</th>
                          <th className="py-1 text-right font-medium">合計</th>
                        </tr>
                      </thead>
                      <tbody>
                        {list.map((k) => (
                          <tr key={`${k.type}|${k.description}|${k.status}`} className="border-b border-stone-100 last:border-0">
                            <td className="py-1.5 pr-3 font-mono text-xs">{k.type}</td>
                            <td className="py-1.5 pr-3 font-mono text-xs">{k.description ?? "—"}</td>
                            <td className="py-1.5 pr-3 font-mono text-xs">{k.status ?? "—"}</td>
                            <td className="py-1.5 pr-3 text-right">{k.count}件</td>
                            <td className="py-1.5 text-right whitespace-nowrap">{money(k.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              );
            })}
          </div>
        </Card>
      )}

      {others.length > 0 && (
        <Card title="区分が決まらなかった内訳（直近90日）" aside="「その他」に入れたもの">
          <div className="flex flex-col gap-2 px-5 py-4">
            <p className="text-sm text-stone-600">
              Amazon の内訳の名前から区分を決めています。ここに出る名前は、どの区分にするかを決めてプログラムに足します。
            </p>
            <table className="w-full text-sm">
              <tbody>
                {others.map((o) => (
                  <tr key={o.label} className="border-b border-stone-100 last:border-0">
                    <td className="py-1.5 pr-3 font-mono text-xs">{o.label}</td>
                    <td className="py-1.5 pr-3 text-right text-stone-600">{o.lines}件</td>
                    <td className="py-1.5 text-right whitespace-nowrap">{money(o.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
