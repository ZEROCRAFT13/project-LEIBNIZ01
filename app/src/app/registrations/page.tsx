import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireInbox } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { customerEmails } from "@/lib/pii/customer-login";
import { REQUEST_REASON_LABEL } from "@/lib/registration-calc";
import { listOpenRequests } from "@/lib/registration-requests";
import { DecisionForm } from "./form";

export const metadata: Metadata = { title: "製品登録" };

// 人が確かめる製品登録（仕様書 F4）。お客様のメールアドレスが出るので、受信箱と同じ人（代表・サポート担当）だけ

export default function RegistrationsPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">製品登録</h1>
      <p className="text-sm leading-7 text-stone-700">
        注文番号だけでは登録できなかったお客様の申し込みです。足りないことは、メールで写真（本体のシール、納品書など）を送ってもらって確かめてください。認めると保証が延びます。結果は自動ではお知らせしません（お客様は、QR のページで見られます）。
      </p>
      <Suspense fallback={<Loading />}>
        <Requests />
      </Suspense>
    </main>
  );
}

async function Requests() {
  await requireInbox("/registrations");
  const list = await listOpenRequests();
  const emails = await customerEmails(list.map((q) => q.customerId));
  if (list.length === 0) {
    return (
      <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
        確かめる申し込みはありません。
      </p>
    );
  }
  return list.map((q) => (
    <Card key={q.id} title={REQUEST_REASON_LABEL[q.reason]} aside={`申し込み ${ymdHm(q.createdAt)}`}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="flex flex-wrap gap-2 empty:hidden">
          {q.registeredByOther && <Tag tone="amber">別の人が登録済み・確認中</Tag>}
          {q.oldLabel && <Tag tone="amber">製品シリアルのない古いシール</Tag>}
        </div>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-x-6 gap-y-3 text-sm [&_dt]:text-xs [&_dt]:text-stone-500">
          <div>
            <dt>製品</dt>
            <dd>
              <Link href={`/trace/${q.mgmtNo}`} className="font-mono text-blue-800 hover:underline">
                {q.mgmtNo}
              </Link>
              <span className="block">{q.productName}</span>
            </dd>
          </div>
          <div>
            <dt>お客様のメールアドレス</dt>
            <dd className="break-all">{emails.get(q.customerId) ?? "—"}</dd>
          </div>
          <div>
            <dt>お客様への発送日</dt>
            <dd>{q.shippedOn ?? "まだ分からない"}</dd>
          </div>
          <div>
            <dt>注文番号</dt>
            <dd className="font-mono">{q.linkedOrderNo ?? (q.orderNo ? `${q.orderNo}（お客様の入力）` : "—")}</dd>
          </div>
        </dl>
        {q.registeredByOther && (
          <p className="text-sm leading-6 text-amber-900">認めると、登録がこのお客様に移ります。延びた保証の期限は変わりません。前に登録した方の情報は、このお客様に伝えないでください。</p>
        )}
        <DecisionForm id={q.id} orderNo={q.orderNo} needsShipping={q.shippedOn === null} />
      </div>
    </Card>
  ));
}
