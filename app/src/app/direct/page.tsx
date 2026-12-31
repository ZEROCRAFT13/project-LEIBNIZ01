import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { MailTextCard } from "@/components/direct/cards";
import { DirectOrderForm } from "@/components/direct/forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { listDirectOrders, listDirectSkus } from "@/lib/direct";
import { nowLocalMinute } from "@/lib/fbm";
import { fbmStatusLabel } from "@/lib/fbm-calc";
import { mailTextApproved } from "@/lib/order-notices";
import { yen, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "直販の注文" };

export default function DirectPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">直販の注文</h1>
      <p className="text-sm text-stone-600">販売サイトの注文を登録し、内容を確かめて確定してから、個体を結びつけて発送します。</p>
      <Suspense fallback={<Loading />}>
        <Orders />
      </Suspense>
    </main>
  );
}

async function Orders() {
  const viewer = await requireManager("/direct");
  const [orders, skus, nowLocal, approved] = await Promise.all([listDirectOrders(), listDirectSkus(), nowLocalMinute(), mailTextApproved()]);
  return (
    <>
      <Card title="注文">
        {orders.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">直販の注文はまだありません。</p>
        ) : (
          <ul>
            {orders.map((o) => (
              <li key={o.id} className="border-b border-stone-100 last:border-0">
                <Link href={`/direct/${o.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-blue-50">
                  {o.status === "open" && !o.confirmedAt ? (
                    <Tag tone="red">確定がまだ</Tag>
                  ) : (
                    <Tag tone={o.status === "open" ? "amber" : o.status === "shipped" ? "blue" : "gray"}>{fbmStatusLabel[o.status]}</Tag>
                  )}
                  <span className="font-mono font-medium">{o.orderNo}</span>
                  <span className="font-mono text-sm text-stone-600">
                    {o.skuCode} × {o.qty}
                  </span>
                  <span className="font-mono text-sm">{yen(o.totalAmount)}</span>
                  <span className={`ml-auto text-xs ${o.status === "open" && o.daysLeft !== null && o.daysLeft <= 0 ? "font-bold text-red-800" : "text-stone-600"}`}>
                    {o.status === "open" && o.shipBy ? `発送予定日 ${o.shipBy}` : o.shippedAt ? `発送 ${ymdHm(o.shippedAt)}` : `注文 ${ymdHm(o.orderedAt)}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="注文を登録する">
        <div className="p-5">
          <DirectOrderForm
            skus={skus}
            initial={{ orderNo: "", orderedAt: nowLocal, shipBy: "", skuId: skus.length === 1 ? String(skus[0].id) : "", qty: "1", totalAmount: "", note: "" }}
          />
        </div>
      </Card>
      <MailTextCard approved={approved} ceo={viewer.roles.includes("ceo")} />
    </>
  );
}
