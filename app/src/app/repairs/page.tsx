import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireInbox } from "@/lib/auth/session";
import { getCompanyProfile } from "@/lib/company";
import { todayJst, ymdHm, yen } from "@/lib/format";
import { carrierLabel, label, repairCoverageLabel, repairStatusLabel } from "@/lib/labels";
import { returnAddresses } from "@/lib/pii/customer-address";
import type { ReturnAddress } from "@/lib/pii/customer-address-calc";
import { customerEmails } from "@/lib/pii/customer-login";
import { repairSteps } from "@/lib/repair-calc";
import { listRepairs, repairDefaults, type RepairRow } from "@/lib/repairs";
import { repairParts, repairSwaps } from "@/lib/repair-parts";
import { CreateForm, Steps, type StepDefaults } from "./form";
import { Swaps } from "./swaps";

export const metadata: Metadata = { title: "修理" };

// 修理の受付から返送まで（仕様書 F3・F4）。お客様のメールアドレスが出るので、受信箱と同じ人（代表・サポート担当）だけ

export default function RepairsPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-2xl font-bold">修理</h1>
        <Link href="/repairs/rma" className="text-sm text-blue-800 hover:underline">
          メーカー保証（RMA）に出した部品
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <Repairs />
      </Suspense>
    </main>
  );
}

async function Repairs() {
  const viewer = await requireInbox("/repairs");
  const [open, closed, base, company] = await Promise.all([listRepairs("open"), listRepairs("closed"), repairDefaults(), getCompanyProfile()]);
  const [parts, swaps] = await Promise.all([repairParts(open.filter((r) => r.status === "repairing").map((r) => r.id)), repairSwaps(open.map((r) => r.id))]);
  const customers = [...new Set(open.flatMap((r) => (r.customerId ? [r.customerId] : [])))];
  const [emails, addresses] = await Promise.all([customerEmails(customers), returnAddresses(customers)]);
  const address = [company?.postalCode && `〒${company.postalCode}`, company?.address, company?.name].filter(Boolean).join("\n");
  const defaults = (r: RepairRow): StepDefaults => ({
    instructions: base.instructions ?? `次の住所へお送りください。\n\n${address || "（送り先の住所を書く）"}\n\n・送る前に、大切なデータの控えをお取りください。\n・製品が動かないように、緩衝材を入れて箱に詰めてください。`,
    estimate: r.estimate ?? `修理の内容：\n\nお振込先：${company?.bankAccount ?? "（振込先を書く）"}`,
    staff: base.staff,
    me: viewer.user.id,
    repairedBy: r.repairedBy,
  });
  return (
    <>
      <details className="rounded-lg border border-stone-300 bg-white px-5 py-3.5">
        <summary className="cursor-pointer font-medium">メールや Amazon のメッセージで受けた修理を登録する</summary>
        <div className="mt-4">
          <CreateForm />
        </div>
      </details>
      {open.length === 0 && (
        <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
          進んでいる修理はありません。
        </p>
      )}
      {open.map((r) => (
        <Card key={r.id} title={`${r.mgmtNo}　${r.symptom}`} aside={<Tag tone="amber">{label(repairStatusLabel, r.status)}</Tag>}>
          <div className="flex flex-col gap-4 px-5 py-4">
            <Facts r={r} email={r.customerId ? (emails.get(r.customerId) ?? null) : null} to={r.customerId ? (addresses.get(r.customerId) ?? null) : null} />
            <Swaps id={r.id} parts={parts.filter((p) => p.ticketId === r.id)} swaps={swaps.filter((w) => w.ticketId === r.id)} repairing={r.status === "repairing"} />
            <Steps version={`${r.status}-${r.approved}-${r.paid}-${r.amount}`} id={r.id} steps={repairSteps(r)} diagnosing={r.status === "diagnosing"} canNotify={r.customerId !== null && emails.has(r.customerId)} defaults={defaults(r)} />
          </div>
        </Card>
      ))}
      {closed.length > 0 && (
        <Card title="終わった修理" aside="新しい30件">
          <ul className="divide-y divide-stone-200 text-sm">
            {closed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                <Link href={`/trace/${r.mgmtNo}`} className="font-mono text-blue-800 hover:underline">
                  {r.mgmtNo}
                </Link>
                <span>{r.symptom}</span>
                <Tag>{label(repairStatusLabel, r.status)}</Tag>
                <span className="text-stone-600">
                  {r.returnedAt ? ymdHm(r.returnedAt) : ""}
                  {r.trackingNo && `　${label(carrierLabel, r.carrier ?? "")} ${r.trackingNo}`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function Facts({ r, email, to }: { r: RepairRow; email: string | null; to: ReturnAddress | null }) {
  const inWarranty = r.warrantyEnd !== null && r.warrantyEnd >= todayJst(r.receivedAt);
  return (
    <>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-x-6 gap-y-3 text-sm [&_dt]:text-xs [&_dt]:text-stone-500">
        <div>
          <dt>製品</dt>
          <dd>
            <Link href={`/trace/${r.mgmtNo}`} className="font-mono text-blue-800 hover:underline">
              {r.mgmtNo}
            </Link>
            <span className="block">{r.productName}</span>
          </dd>
        </div>
        <div>
          <dt>保証（申し込んだ日で見る）</dt>
          <dd>{r.warrantyEnd ? `${r.warrantyEnd} まで・${inWarranty ? "期間内" : "期間が過ぎている"}` : "発送日が分からない"}</dd>
        </div>
        <div>
          <dt>無償・有償</dt>
          <dd>
            {r.coverage ? label(repairCoverageLabel, r.coverage) : "まだ決めていない"}
            {r.amount !== null && `　${yen(r.amount)}（税込）`}
          </dd>
        </div>
        <div>
          <dt>お客様</dt>
          <dd className="break-all">
            {email ?? "ページを使っていない方（連絡は受けた窓口で）"}
            {r.onPage && r.conversationId && (
              <Link href={`/inbox?ch=page&id=${r.conversationId}`} className="block text-blue-800 hover:underline">
                くわしい様子とやり取り
              </Link>
            )}
          </dd>
        </div>
        <div>
          <dt>受付</dt>
          <dd>{ymdHm(r.receivedAt)}</dd>
        </div>
        {r.status !== "received" && (
          <div>
            <dt>返送先</dt>
            <dd>{to ? `〒${to.postalCode} ${to.address}　${to.name} 様　${to.phone}` : email ? "まだ届いていない（お客様のページで聞いています）" : "届いた荷物の送り状を見る"}</dd>
          </div>
        )}
      </dl>
      {(r.approved || r.declined) && (
        <p className="text-sm">
          お客様の返事：{r.approved ? "修理する" : "修理しない"}
          {r.replyNote && `（${r.replyNote}）`}
          {r.approved && !r.paid && "。入金を確かめてから、修理を始めてください。"}
        </p>
      )}
      {r.result && <p className="whitespace-pre-line text-sm">直した内容：{r.result}</p>}
    </>
  );
}
