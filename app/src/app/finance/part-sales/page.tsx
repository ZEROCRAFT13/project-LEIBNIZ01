import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { NewPartSaleForm } from "@/components/part-sales/part-sale-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { todayJst, yen, ymd } from "@/lib/format";
import { listPartners, listPartSales } from "@/lib/part-sales";

export const metadata: Metadata = { title: "部品の販売 | ZERO-BIT" };

export default function PartSalesPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">部品の販売</h1>
        <Link href="/finance" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
          ← 売上・入金
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <PartSales />
      </Suspense>
    </main>
  );
}

const STATUS = { draft: ["下書き", "amber"], confirmed: ["確定", "blue"], cancelled: ["取り消し", "gray"] } as const;

async function PartSales() {
  await requireFinance("/finance/part-sales");
  const [partners, sales] = await Promise.all([listPartners(), listPartSales()]);
  return (
    <>
      <p className="text-sm text-stone-700">
        別の会社（取引先）へ、在庫の部品を原価＋振込手数料で売ります。請求額は「部品の原価（税抜）の合計 ＋ 消費税10% ＋ 振込手数料（税なし）」です。
        取引先は、設定 →「
        <Link href="/settings/suppliers" className="text-blue-800 underline">
          仕入先
        </Link>
        」で種類を「他社（取引先）」にして登録します（取引先から買うときは、ふつうの仕入れとして入れます）。
      </p>
      <Card title="新しい販売">
        <div className="px-5 py-4">
          {partners.length === 0 ? (
            <p className="text-sm text-stone-700">まだ取引先がありません。仕入先に種類「他社（取引先）」で登録してください。</p>
          ) : (
            <NewPartSaleForm partners={partners} today={todayJst()} />
          )}
        </div>
      </Card>
      <Card title="販売の一覧" aside="新しい順">
        {sales.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <div className="overflow-x-auto px-5 py-4">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-stone-300 text-left text-stone-600">
                  <th className="py-1 pr-3 font-medium">日付</th>
                  <th className="py-1 pr-3 font-medium">取引先</th>
                  <th className="py-1 pr-3 text-right font-medium">部品</th>
                  <th className="py-1 pr-3 text-right font-medium">請求額</th>
                  <th className="py-1 pr-3 font-medium">状態</th>
                  <th className="py-1 font-medium">入金</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((s) => (
                  <tr key={s.id} className="border-b border-stone-100 last:border-0">
                    <td className="py-2 pr-3">
                      <Link href={`/finance/part-sales/${s.id}`} className="text-blue-800 underline">
                        {ymd(s.soldOn)}
                      </Link>
                    </td>
                    <td className="py-2 pr-3">{s.partner}</td>
                    <td className="py-2 pr-3 text-right">{s.items}個</td>
                    <td className="py-2 pr-3 text-right font-mono">{s.total === null ? "—" : yen(s.total)}</td>
                    <td className="py-2 pr-3">
                      <Tag tone={STATUS[s.status][1]}>{STATUS[s.status][0]}</Tag>
                    </td>
                    <td className="py-2">{s.status === "confirmed" ? (s.paidOn ? `入金済み（${ymd(s.paidOn)}）` : <Tag tone="amber">入金待ち</Tag>) : "—"}</td>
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
