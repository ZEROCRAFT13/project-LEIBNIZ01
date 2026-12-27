import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PrepaymentForm } from "@/components/imports/import-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { todayJst, yen, ymd } from "@/lib/format";
import { agentBalances, listAgents, listImports, listPrepayments } from "@/lib/imports";
import { label, purchaseStatusLabel } from "@/lib/labels";

export const metadata: Metadata = { title: "輸入" };

export default function ImportsPage() {
  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">輸入（代行業者の買い付けと前払い）</h1>
        <div className="flex gap-2">
          <Link href="/purchases" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            ← 仕入れ
          </Link>
          <Link href="/imports/new" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            手で登録
          </Link>
          <Link href="/imports/upload" className="flex h-11 items-center rounded-md bg-blue-800 px-4 font-bold text-white">
            書類から登録
          </Link>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <Imports />
      </Suspense>
    </main>
  );
}

async function Imports() {
  await requirePurchaser("/imports");
  const [balances, prepayments, imports, agents] = await Promise.all([agentBalances(), listPrepayments(), listImports(), listAgents()]);
  return (
    <>
      <Card title="前払いの残高" aside="前払いの合計 − 前払いで払った買い付け（商品代＋諸費用）">
        <div className="flex flex-col gap-4 px-5 py-4">
          {balances.length === 0 ? (
            <p className="text-sm text-stone-600">輸入代行の仕入先がまだありません。設定 → 仕入先で、種類を「輸入代行」にして登録してください。</p>
          ) : (
            <ul className="flex flex-col divide-y divide-stone-100 rounded-md border border-stone-200">
              {balances.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-3 py-2">
                  <span className="font-medium">{b.name}</span>
                  <span className="text-sm text-stone-600">前払い {yen(b.prepaid)}</span>
                  <span className="text-sm text-stone-600">使った {yen(b.used)}</span>
                  <span className={`ml-auto font-mono font-bold ${b.balance < 0 ? "text-red-800" : ""}`}>残高 {yen(b.balance)}</span>
                </li>
              ))}
            </ul>
          )}
          <PrepaymentForm agents={agents} today={todayJst()} />
          {prepayments.length > 0 && (
            <table className="w-full text-sm">
              <thead className="text-left text-stone-600">
                <tr>
                  <th className="py-1 font-medium">振り込んだ日</th>
                  <th className="py-1 font-medium">代行業者</th>
                  <th className="py-1 text-right font-medium">額</th>
                  <th className="py-1 font-medium">メモ</th>
                </tr>
              </thead>
              <tbody>
                {prepayments.map((p) => (
                  <tr key={p.id} className="border-t border-stone-100">
                    <td className="py-1">{ymd(p.paidOn)}</td>
                    <td className="py-1">{p.agent}</td>
                    <td className="py-1 text-right font-mono">{yen(p.amount)}</td>
                    <td className="py-1 text-stone-600">{p.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card title="買い付け" aside="新しい順">
        {imports.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだ買い付けがありません。</p>
        ) : (
          <ul>
            {imports.map((i) => (
              <li key={i.id} className="border-b border-stone-100 last:border-0">
                <Link href={`/purchases/${i.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-blue-50">
                  <span className="text-sm text-stone-700">{ymd(i.orderedOn)}</span>
                  <span className="font-medium">{i.agent}</span>
                  <span className="font-mono text-sm text-stone-600">{i.orderNo ?? "—"}</span>
                  <span className="ml-auto font-mono">{yen(i.total)}</span>
                  <Tag tone={i.status === "received" ? "green" : "blue"}>{label(purchaseStatusLabel, i.status)}</Tag>
                  {i.confirmed ? <Tag tone="green">原価確定</Tag> : <Tag tone="amber">原価未確定</Tag>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
