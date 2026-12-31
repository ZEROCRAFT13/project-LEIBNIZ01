import type { Metadata } from "next";
import { Suspense } from "react";
import { DeliveryNoteGuide, DeliveryNoteMain, DeliveryNoteSheet } from "@/components/delivery-note";
import { Loading } from "@/components/ui";
import { requireInspector } from "@/lib/auth/session";
import { getCompanyProfile } from "@/lib/company";
import { getFbaDeliveryNote } from "@/lib/delivery-note";

// FBA で売る PC に同梱する納品書（注文番号・金額なし）。1台で1枚。

export const metadata: Metadata = { title: "納品書（FBA用）" };

export default function FbaDeliveryNotePage({ params }: PageProps<"/inspection/[mgmtNo]/delivery">) {
  return (
    <DeliveryNoteMain>
      <Suspense fallback={<Loading />}>
        <Doc params={params} />
      </Suspense>
    </DeliveryNoteMain>
  );
}

async function Doc({ params }: { params: PageProps<"/inspection/[mgmtNo]/delivery">["params"] }) {
  const { mgmtNo } = await params;
  await requireInspector(`/inspection/${mgmtNo}/delivery`);
  const [note, company] = await Promise.all([getFbaDeliveryNote(decodeURIComponent(mgmtNo)), getCompanyProfile()]);

  return (
    <>
      <DeliveryNoteGuide
        back={{ href: `/inspection/${mgmtNo}`, label: "検品に戻る" }}
        refused={
          note
            ? null
            : "FBA 用の納品書は、FBA で売る機種の個体が ② Windows とベンチマーク に合格すると刷れます。Amazon の自社出荷の注文に結びつけた個体は、注文の画面から金額入りの納品書を刷ってください。"
        }
        company={company}
      />
      {note && (
        <DeliveryNoteSheet
          company={company}
          facts={[]}
          lines={[{ name: note.name, qty: 1, mgmtNos: [note.mgmtNo] }]}
          total={null}
          notes={["ご注文番号・ご注文日・お支払い額は、Amazon の注文履歴でご確認ください。", "この納品書は、領収書・適格請求書（インボイス）ではありません。"]}
        />
      )}
    </>
  );
}
