import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrivalScan } from "@/components/purchases/arrival-scan";
import { MismatchList } from "@/components/purchases/mismatch-list";
import { Card, Loading, Tag } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { yen, ymd } from "@/lib/format";
import { label, purchaseStatusLabel } from "@/lib/labels";
import { OPEN_GOODS_STATUSES } from "@/lib/purchase-calc";
import { countOpenDrafts } from "@/lib/purchase-drafts";
import { listMismatchedPurchases } from "@/lib/purchase-mismatch";
import { listPurchases, type PurchaseRow } from "@/lib/purchasing";

export const metadata: Metadata = { title: "仕入れ" };

export default function PurchasesPage() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">仕入れ・入荷</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/imports" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            輸入（買い付け・前払い） →
          </Link>
          <Link href="/purchases/stock" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            仕入れの記録なしで在庫に入れる →
          </Link>
          <Link
            href="/purchases/new"
            className="flex h-11 items-center rounded-md bg-blue-800 px-5 font-bold text-white hover:bg-blue-900"
          >
            ＋ 仕入れを登録する
          </Link>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <PurchaseList />
      </Suspense>
    </main>
  );
}

const statusTone = {
  ordered: "amber",
  in_transit: "blue",
  arrived: "blue",
  partially_received: "blue",
  received: "green",
  cancelled: "gray",
} as const;

async function PurchaseList() {
  await requirePurchaser("/purchases");
  const [rows, drafts, mismatched] = await Promise.all([listPurchases(), countOpenDrafts(), listMismatchedPurchases()]);
  const waiting = rows.filter((r) => OPEN_GOODS_STATUSES.includes(r.status));

  return (
    <>
      <MismatchList rows={mismatched} />
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <span>
            <span className="font-bold">メールから仕入れの下書き</span>
            <span className="ml-2 text-sm text-stone-600">
              仕入れ用のアドレスに届いた注文確認メールから自動で作ります（貼り付けても作れます）。
              <Link href="/settings/gmail" className="text-blue-800 underline">
                Gmail の設定
              </Link>
            </span>
          </span>
          <Link
            href="/purchases/drafts"
            className="flex h-11 items-center gap-2 rounded-md border border-blue-800 px-4 font-bold text-blue-800"
          >
            下書き{drafts > 0 && <Tag tone="amber">確定待ち {drafts}</Tag>}
          </Link>
        </div>
      </Card>
      <Card>
        <div className="p-5">
          <ArrivalScan />
        </div>
      </Card>
      <Card title={`在庫反映待ち ${waiting.length}件`} aside="在庫反映待ちを上に、新しい順">
        {rows.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだ仕入れがありません。</p>
        ) : (
          <ul>
            {rows.map((r) => (
              <li key={r.id} className="border-b border-stone-100 last:border-0">
                <Row row={r} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Row({ row }: { row: PurchaseRow }) {
  return (
    <Link
      href={`/purchases/${row.id}`}
      className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-blue-50 sm:grid-cols-[6.5rem_10rem_1fr_7rem_15rem]"
    >
      <span className="text-sm text-stone-700">{ymd(row.orderedOn)}</span>
      <span className="font-medium">{row.supplier}</span>
      <span className="hidden font-mono text-sm text-stone-600 sm:block">{row.orderNo ?? "—"}</span>
      <span className="text-right font-mono">{yen(row.total)}</span>
      <span className="col-span-3 flex items-center gap-2 sm:col-span-1 sm:justify-end">
        <Tag tone={statusTone[row.status as keyof typeof statusTone] ?? "gray"}>
          {label(purchaseStatusLabel, row.status)}
        </Tag>
        {row.status !== "cancelled" && <Tag tone={row.paidOn ? "green" : "amber"}>{row.paidOn ? "支払い済み" : "未払い"}</Tag>}
        <span className="text-xs text-stone-600">
          {row.received}/{row.expected}点
        </span>
      </span>
    </Link>
  );
}
