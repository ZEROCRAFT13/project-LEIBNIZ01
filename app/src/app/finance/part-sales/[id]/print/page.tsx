import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { getCompanyProfile } from "@/lib/company";
import { addDaysYmd, saleDocLines, saleDocNo } from "@/lib/company-calc";
import { yen, ymd } from "@/lib/format";
import { getPartSaleDocument } from "@/lib/part-sales";

// 部品の販売の納品書・請求書（A4 縦）。ブラウザの印刷で紙に刷るか、「PDF に保存」で PDF にする。
// 金額は確定したときに DB に入った値をそのまま使う（ここでは計算しない。明細のまとめの合計は小計と同じになる）。

export const metadata: Metadata = { title: "納品書・請求書 | ZERO-BIT" };

const pageCss = `
@page { size: A4 portrait; margin: 14mm 14mm; }
@media print {
  html, body { background: #fff !important; margin: 0 !important; }
  .doc { border: 0 !important; padding: 0 !important; box-shadow: none !important; }
}
`;

export default function PartSaleDocPage({ params, searchParams }: PageProps<"/finance/part-sales/[id]/print">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6 print:m-0 print:block print:max-w-none print:p-0">
      <style>{pageCss}</style>
      <Suspense fallback={<Loading />}>
        <Doc params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Doc({
  params,
  searchParams,
}: {
  params: PageProps<"/finance/part-sales/[id]/print">["params"];
  searchParams: PageProps<"/finance/part-sales/[id]/print">["searchParams"];
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  await requireFinance(`/finance/part-sales/${encodeURIComponent(id)}`);
  const sale = /^\d{1,15}$/.test(id) ? await getPartSaleDocument(Number(id)) : null;
  if (!sale) notFound();
  const company = await getCompanyProfile();
  const invoice = sp.doc === "invoice";
  const title = invoice ? "請求書" : "納品書";
  const lines = saleDocLines(sale.items);
  const issuedOn = invoice ? sale.confirmedOn : sale.soldOn;
  const dueOn = company ? addDaysYmd(issuedOn, company.paymentTermsDays) : null;

  return (
    <>
      <div className="flex flex-col gap-3 print:hidden">
        <Link href={`/finance/part-sales/${sale.id}`} className="text-sm text-blue-800 hover:underline">
          ← 部品の販売に戻る
        </Link>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href={`?doc=delivery`} className={`rounded-md border px-3 py-2 ${invoice ? "border-stone-400" : "border-blue-800 font-bold text-blue-800"}`}>
            納品書
          </Link>
          <Link href={`?doc=invoice`} className={`rounded-md border px-3 py-2 ${invoice ? "border-blue-800 font-bold text-blue-800" : "border-stone-400"}`}>
            請求書
          </Link>
        </div>
        {!company && (
          <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
            自社の情報（名前・住所・振込先など）がまだ入っていません。設定 →「<Link href="/settings/company" className="underline">自社の情報</Link>」で入れてから刷ってください。
          </p>
        )}
        <p className="text-sm text-stone-700">
          ブラウザの印刷（Ctrl＋P／⌘＋P）で、用紙は A4・倍率は 100% にして刷ってください。PDF にするときは、送り先で「PDF に保存」を選びます。
        </p>
      </div>

      <article className="doc mx-auto w-full max-w-[182mm] border border-stone-300 bg-white p-8 text-[10.5pt] leading-relaxed text-black shadow-sm">
        <h1 className="mb-6 text-center text-2xl font-bold tracking-[0.5em]">{title}</h1>

        <div className="flex items-start justify-between gap-6">
          <div className="flex flex-col gap-3">
            <p className="border-b border-black pb-1 text-lg font-bold">{sale.partner}　御中</p>
            {invoice ? (
              <div className="flex flex-col gap-1">
                <p>下記のとおりご請求申し上げます。</p>
                <p className="text-xl font-bold">
                  ご請求金額　{yen(sale.total)}
                  <span className="ml-1 text-sm font-normal">（税込）</span>
                </p>
                {dueOn && <p>お支払期限　{ymd(dueOn)}</p>}
              </div>
            ) : (
              <p>下記のとおり納品いたします。</p>
            )}
          </div>
          <div className="flex min-w-[60mm] flex-col text-right text-[9.5pt]">
            <p>No. {saleDocNo(sale.id)}</p>
            <p>
              {invoice ? "請求日" : "納品日"}　{ymd(issuedOn)}
            </p>
            {company && (
              <div className="mt-3 flex flex-col">
                <p className="text-[11pt] font-bold">{company.name}</p>
                {company.postalCode && <p>〒{company.postalCode}</p>}
                {company.address && <p>{company.address}</p>}
                {company.phone && <p>TEL {company.phone}</p>}
                {company.email && <p>{company.email}</p>}
                {invoice && company.invoiceRegNo && <p>登録番号 {company.invoiceRegNo}</p>}
              </div>
            )}
          </div>
        </div>

        <table className="mt-6 w-full border-collapse text-[9.5pt]">
          <thead>
            <tr className="border-y border-black">
              <th className="py-1 pr-2 text-left font-bold">品名・型番</th>
              <th className="w-14 py-1 pr-2 text-right font-bold">数量</th>
              <th className="w-24 py-1 pr-2 text-right font-bold">単価（税抜）</th>
              <th className="w-28 py-1 text-right font-bold">金額（税抜）</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-b border-stone-300 align-top">
                <td className="py-1 pr-2">
                  {l.name}
                  <span className="ml-2 text-[8.5pt] text-stone-700">{l.modelNo}</span>
                  {!invoice && l.serials.length > 0 && (
                    <span className="block break-all text-[7.5pt] text-stone-700">S/N：{l.serials.join("、")}</span>
                  )}
                </td>
                <td className="py-1 pr-2 text-right font-mono">{l.qty}</td>
                <td className="py-1 pr-2 text-right font-mono">{yen(l.unitPrice)}</td>
                <td className="py-1 text-right font-mono">{yen(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <table className="mt-4 ml-auto w-[80mm] border-collapse text-[9.5pt]">
          <tbody>
            <tr className="border-b border-stone-300">
              <td className="py-1 pr-2">小計（10%対象・税抜）</td>
              <td className="py-1 text-right font-mono">{yen(sale.subtotal)}</td>
            </tr>
            <tr className="border-b border-stone-300">
              <td className="py-1 pr-2">消費税（10%）</td>
              <td className="py-1 text-right font-mono">{yen(sale.tax)}</td>
            </tr>
            {sale.fee > 0 && (
              <tr className="border-b border-stone-300">
                <td className="py-1 pr-2">振込手数料（不課税）</td>
                <td className="py-1 text-right font-mono">{yen(sale.fee)}</td>
              </tr>
            )}
            <tr className="border-b border-black font-bold">
              <td className="py-1 pr-2">合計（税込）</td>
              <td className="py-1 text-right font-mono">{yen(sale.total)}</td>
            </tr>
          </tbody>
        </table>

        {invoice && company?.bankAccount && (
          <div className="mt-6 border border-stone-400 p-3 text-[9.5pt]">
            <p className="font-bold">お振込先</p>
            <p>{company.bankAccount}</p>
          </div>
        )}
        {sale.memo && <p className="mt-4 text-[9pt]">備考：{sale.memo}</p>}
        <p className="mt-4 text-[8pt] text-stone-700">消費税は小計に10%をかけ、円未満を切り捨てています。</p>
      </article>
    </>
  );
}
