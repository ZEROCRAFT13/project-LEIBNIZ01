import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { shipDirectAction } from "@/app/direct/actions";
import { MailCard, NoticeCard } from "@/components/direct/cards";
import { ConfirmButton, DirectOrderForm, EmailForm } from "@/components/direct/forms";
import { InfoForm, LinkCandidateButton, LinkUnitForm, ShipControls, TrackingForm, UnlinkButton } from "@/components/fbm/forms";
import { ProgressCard } from "@/components/fbm/progress-card";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getDirectOrder, listDirectSkus, type DirectOrderDetail } from "@/lib/direct";
import { fbmStatusLabel, missingForFbmShip } from "@/lib/fbm-calc";
import { yen, ymdHm } from "@/lib/format";
import { label, unitStatusLabel } from "@/lib/labels";
import { orderMailBlocker } from "@/lib/pii/order-mail";
import { getOrderContact } from "@/lib/pii/order-contact";

export const metadata: Metadata = { title: "直販の注文" };

export default function DirectOrderPage({ params }: PageProps<"/direct/[id]">) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/direct" className="text-sm text-blue-800 hover:underline">
        ← 直販の注文
      </Link>
      <Suspense fallback={<Loading />}>
        <Order params={params} />
      </Suspense>
    </main>
  );
}

async function Order({ params }: { params: PageProps<"/direct/[id]">["params"] }) {
  const { id } = await params;
  await requireManager(`/direct/${encodeURIComponent(id)}`);
  const o = /^\d{1,15}$/.test(id) ? await getDirectOrder(Number(id)) : null;
  if (!o) notFound();
  const [contact, blocker] = await Promise.all([getOrderContact(o.id), orderMailBlocker(o.id)]);
  const open = o.status === "open";
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono text-2xl font-bold">{o.orderNo}</h1>
        <Tag tone={open ? "amber" : o.status === "shipped" ? "blue" : "gray"}>{fbmStatusLabel[o.status]}</Tag>
        {open && !o.confirmedAt && <Tag tone="red">確定がまだ</Tag>}
      </div>
      <p className="text-sm text-stone-700">
        注文 {ymdHm(o.orderedAt)}
        {o.shipBy && `・発送予定日 ${o.shipBy}`}・合計 {yen(o.totalAmount)}
        {o.createdBy && `・登録 ${o.createdBy}`}
        {o.confirmedAt && `・確定 ${ymdHm(o.confirmedAt)}（${o.confirmedBy ?? ""}）`}
        {o.shippedAt && `・発送 ${ymdHm(o.shippedAt)}`}
      </p>
      {o.cancelReason && <p className="rounded-md bg-stone-200 px-4 py-3 text-sm">取り消しの理由：{o.cancelReason}</p>}

      <Card title="商品">
        <ul>
          {o.lines.map((l) => (
            <li key={l.skuId} className="flex flex-wrap items-center gap-x-4 px-5 py-3 text-sm">
              <span className="font-mono font-medium">{l.skuCode}</span>
              <span>{l.skuName}</span>
              <span className="font-mono">× {l.qty}</span>
              <span className="ml-auto font-mono">1台 {yen(l.unitPrice)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="お客様への連絡先">
        <div className="p-5">
          {o.status === "cancelled" ? (
            <p className="text-sm">{contact?.email ?? "—"}</p>
          ) : (
            <EmailForm key={contact?.email ?? ""} orderId={o.id} email={contact?.email ?? null} />
          )}
          {contact && o.confirmedAt && (
            <a href={`/r/order#k=${contact.token}`} target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-blue-800 underline">
              お客様に見えるページを開く
            </a>
          )}
        </div>
      </Card>

      {open && !o.confirmedAt && <Confirm o={o} blocker={blocker} />}
      {o.confirmedAt && o.status !== "cancelled" && <ProgressCard orderId={o.id} open={open} />}
      {open && o.confirmedAt && o.linked < o.qty && (
        <Card title="個体を結びつける">
          <div className="flex flex-col gap-4 p-5">
            <LinkUnitForm orderId={o.id} />
            {o.candidates.length === 0 ? (
              <p className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">出荷待ちの個体がありません。</p>
            ) : (
              <ul>
                {o.candidates.map((c) => (
                  <li key={c.mgmtNo} className="flex items-center gap-4 border-b border-stone-100 py-2 last:border-0">
                    <span className="font-mono">{c.mgmtNo}</span>
                    <span className="ml-auto">
                      <LinkCandidateButton orderId={o.id} mgmtNo={c.mgmtNo} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {o.confirmedAt && (
        <Card title={`出荷する個体 ${o.linked} / ${o.qty}台`}>
          {o.units.length === 0 ? (
            <p className="px-5 py-4 text-sm text-stone-600">まだ結びついていません。</p>
          ) : (
            <ul>
              {o.units.map((u) => (
                <li key={u.mgmtNo} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-stone-100 px-5 py-3 last:border-0">
                  <Link href={`/trace/${u.mgmtNo}`} className="font-mono font-medium text-blue-800 hover:underline">
                    {u.mgmtNo}
                  </Link>
                  <Tag>{label(unitStatusLabel, u.status)}</Tag>
                  <span className="ml-auto flex items-center gap-3">
                    <TrackingForm orderId={o.id} mgmtNo={u.mgmtNo} trackingNo={u.trackingNo} />
                    {open && <UnlinkButton orderId={o.id} mgmtNo={u.mgmtNo} />}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {o.confirmedAt && <NoticeCard orderId={o.id} open={open} direct />}
      {o.confirmedAt && <MailCard orderId={o.id} kinds={open ? ["confirmed"] : o.status === "shipped" ? ["shipped"] : []} blocker={blocker} />}

      {o.status !== "cancelled" && (
        <Card title="運送会社と社内のメモ">
          <div className="p-5">
            <InfoForm orderId={o.id} carrier={o.carrier} note={o.note} editable={open} />
          </div>
        </Card>
      )}

      {open && (
        <Card title={o.confirmedAt ? "発送" : "発送・取り消し"}>
          <div className="p-5">
            <ShipControls
              orderId={o.id}
              direct={{ overdue: o.daysLeft !== null && o.daysLeft < 0, mail: blocker === null, action: shipDirectAction }}
              missing={[
                ...(o.confirmedAt ? [] : ["注文を確定してください"]),
                ...missingForFbmShip({ qty: o.qty, linked: o.linked, withoutTracking: o.units.filter((u) => !u.trackingNo).length, carrier: o.carrier }),
              ]}
            />
          </div>
        </Card>
      )}
    </>
  );
}

async function Confirm({ o, blocker }: { o: DirectOrderDetail; blocker: string | null }) {
  const line = o.lines[0];
  return (
    <Card title="注文の確定">
      <div className="flex flex-col gap-4 p-5">
        <p className="text-sm text-stone-700">上の内容が販売サイトの注文と合っているか確かめてから、確定してください。確定したあとは、内容を直せません。</p>
        {blocker && <p className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">確定しても、注文確定メールは送れません：{blocker}。あとから送ることもできます。</p>}
        <ConfirmButton orderId={o.id} mail={blocker === null} />
        <details className="text-sm">
          <summary className="cursor-pointer text-stone-700">登録した内容を直す</summary>
          <div className="mt-3">
            <DirectOrderForm
              orderId={o.id}
              skus={await listDirectSkus()}
              initial={{
                orderNo: o.orderNo,
                orderedAt: o.orderedLocal,
                shipBy: o.shipBy ?? "",
                skuId: String(line.skuId),
                qty: String(line.qty),
                totalAmount: String(o.totalAmount),
                note: o.note ?? "",
              }}
            />
          </div>
        </details>
      </div>
    </Card>
  );
}
