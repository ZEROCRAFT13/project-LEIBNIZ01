import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireInbox } from "@/lib/auth/session";
import { ymd, yen } from "@/lib/format";
import { label, rmaStatusLabel } from "@/lib/labels";
import { listRmaClosed, listRmaOpen, rmaSuppliers } from "@/lib/rma";
import { ResolveForm, SendForm } from "./form";

export const metadata: Metadata = { title: "メーカー保証（RMA）" };

export default function RmaPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/repairs" className="text-sm text-blue-800 hover:underline">
        ← 修理
      </Link>
      <h1 className="text-2xl font-bold">メーカー保証（RMA）</h1>
      <p className="text-sm leading-7 text-stone-700">修理で外して「メーカー保証に出す」にした部品です。送るのと連絡は、代理店・メーカーの窓口で行ってください。ここでは記録だけをします。</p>
      <Suspense fallback={<Loading />}>
        <Rma />
      </Suspense>
    </main>
  );
}

async function Rma() {
  await requireInbox("/repairs/rma");
  const [open, closed, suppliers] = await Promise.all([listRmaOpen(), listRmaClosed(), rmaSuppliers()]);
  return (
    <>
      {open.length === 0 && (
        <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
          メーカー保証に出している部品はありません。
        </p>
      )}
      {open.map((r) => {
        const sent = r.status === "sent" && r.caseId !== null;
        const send = <SendForm itemId={r.itemId} sent={sent} suppliers={suppliers} initial={{ supplierId: r.supplierId ? String(r.supplierId) : "", rmaNo: r.rmaNo ?? "", reason: r.reason ?? "" }} />;
        return (
          <Card key={`${r.itemId}-${sent}`} title={r.name} aside={<Tag tone="amber">{sent ? `${ymd(r.sentAt)} に送った` : "まだ送っていない"}</Tag>}>
            <div className="flex flex-col gap-4 px-5 py-4">
              <p className="text-sm leading-6">
                {r.modelNo}　シリアル {r.serialNo ?? "なし"}　原価（税抜）{yen(r.cost)}
                {r.mgmtNo && (
                  <>
                    　外した製品 <Link href={`/trace/${r.mgmtNo}`} className="font-mono text-blue-800 hover:underline">{r.mgmtNo}</Link>
                  </>
                )}
                {sent && (
                  <span className="block">
                    {r.supplier}　受付番号 {r.rmaNo ?? "まだない"}　{r.reason}
                  </span>
                )}
              </p>
              {sent ? (
                <>
                  <ResolveForm caseId={r.caseId!} />
                  <details>
                    <summary className="cursor-pointer text-sm text-blue-800 underline">送り先・受付番号を直す</summary>
                    <div className="mt-3">{send}</div>
                  </details>
                </>
              ) : (
                send
              )}
            </div>
          </Card>
        );
      })}
      {closed.length > 0 && (
        <Card title="結果の出たもの" aside="新しい30件">
          <ul className="divide-y divide-stone-200 text-sm">
            {closed.map((r) => (
              <li key={r.caseId} className="flex flex-wrap gap-x-4 gap-y-1 px-5 py-3">
                <span>{r.name}</span>
                <span className="font-mono">{r.serialNo}</span>
                <Tag>{label(rmaStatusLabel, r.status!)}</Tag>
                <span className="text-stone-600">
                  {ymd(r.resolvedAt)}
                  {r.refundAmount !== null && `　${yen(r.refundAmount)}`}
                  {r.replacementSerial && `　届いたシリアル ${r.replacementSerial}`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
