import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DeliveryNoteGuide, DeliveryNoteMain, DeliveryNoteSheet } from "@/components/delivery-note";
import { Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getCompanyProfile } from "@/lib/company";
import { fbmDeliveryNote } from "@/lib/delivery-note-calc";
import { getFbmOrder } from "@/lib/fbm";
import { ymd } from "@/lib/format";

// 自社出荷の PC に同梱する納品書（金額入り）。1つの注文で1枚。

export const metadata: Metadata = { title: "納品書" };

export default function FbmDeliveryNotePage({ params }: PageProps<"/fbm/[id]/print">) {
  return (
    <DeliveryNoteMain>
      <Suspense fallback={<Loading />}>
        <Doc params={params} />
      </Suspense>
    </DeliveryNoteMain>
  );
}

async function Doc({ params }: { params: PageProps<"/fbm/[id]/print">["params"] }) {
  const { id } = await params;
  await requireManager(`/fbm/${encodeURIComponent(id)}/print`);
  const order = /^\d{1,15}$/.test(id) ? await getFbmOrder(Number(id)) : null;
  if (!order) notFound();
  const company = await getCompanyProfile();
  const r = fbmDeliveryNote(order, new Date());

  return (
    <>
      <DeliveryNoteGuide back={{ href: `/fbm/${order.id}`, label: "自社出荷の注文に戻る" }} refused={r.ok ? null : r.message} company={company} />
      {r.ok && (
        <DeliveryNoteSheet
          company={company}
          facts={[
            { label: "注文番号", value: r.note.orderNo },
            { label: "注文日", value: ymd(r.note.orderedAt) },
            { label: "発行日", value: ymd(r.note.issuedAt) },
          ]}
          lines={r.note.lines}
          total={r.note.total}
          notes={[
            "金額は商品の代金です。送料・割引・ポイントのご利用分は含みません。お支払い額は、Amazon の注文履歴でご確認ください。",
            "この納品書は、領収書・適格請求書（インボイス）ではありません。必要な場合は、Amazon の注文履歴をご確認ください。",
          ]}
        />
      )}
    </>
  );
}
