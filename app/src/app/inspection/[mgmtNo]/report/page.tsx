import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { requireInspector } from "@/lib/auth/session";
import type { ReportRow } from "@/lib/benchmark-calc";
import { customerBrandName } from "@/lib/brand";
import { ymd } from "@/lib/format";
import { getInspectionReport } from "@/lib/inspection-report";
import { label, partCategoryLabel } from "@/lib/labels";
import "@/components/customer-paper.css";

// 検査成績書（A4 縦1枚）。箱に入れてお客様に渡す紙なので、載せるものは lib/inspection-report で選んだものだけ。

export const metadata: Metadata = { title: "検査成績書" };

const pageCss = `
@page { size: A4 portrait; margin: 10mm 14mm; }
@media print {
  html, body { background: #fff !important; margin: 0 !important; }
  .doc { border: 0 !important; padding: 0 !important; box-shadow: none !important; }
}
`;

export default function InspectionReportPage({ params }: PageProps<"/inspection/[mgmtNo]/report">) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8 print:m-0 print:block print:max-w-none print:p-0">
      <style>{pageCss}</style>
      <Suspense fallback={<Loading />}>
        <Report params={params} />
      </Suspense>
    </main>
  );
}

async function Report({ params }: { params: PageProps<"/inspection/[mgmtNo]/report">["params"] }) {
  const { mgmtNo } = await params;
  await requireInspector(`/inspection/${mgmtNo}/report`);
  const report = await getInspectionReport(decodeURIComponent(mgmtNo));

  return (
    <>
      <div className="flex flex-col gap-3 print:hidden">
        <Link href={`/inspection/${mgmtNo}`} className="text-sm text-blue-800 hover:underline">
          ← 検品に戻る
        </Link>
        {report ? (
          <p className="text-sm text-stone-700">ブラウザの印刷（Ctrl＋P／⌘＋P）で、用紙は A4・倍率は 100% にして刷り、箱に入れてください。</p>
        ) : (
          <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
            検査成績書は、② Windows とベンチマーク に合格すると刷れます。
          </p>
        )}
      </div>

      {report && (
        <article className="doc customer-paper mx-auto w-full max-w-[182mm] border border-stone-300 bg-white p-8 text-[10.5pt] leading-normal text-black shadow-sm">
          <p className="text-center text-[11pt] font-bold">{customerBrandName()}</p>
          <h1 className="mb-3 text-center text-2xl font-bold tracking-[0.3em]">検査成績書</h1>
          <p className="mb-3">お届けするパソコンは、出荷前に1台ずつ次の検査を行い、合格したものです。</p>

          <dl className="grid grid-cols-[28mm_1fr] gap-y-0.5 border-y border-black py-1.5">
            <dt>機種</dt>
            <dd className="font-bold">{report.name}</dd>
            <dt>管理番号</dt>
            <dd className="font-mono">{report.mgmtNo}</dd>
            <dt>検査日</dt>
            <dd>{ymd(report.inspectedAt)}</dd>
          </dl>

          <Rows title="検査の結果" rows={report.checks} />
          <Rows title="性能の測定" rows={report.scores} />

          {report.baselineUnits !== null && (
            <p className="mt-1 text-[8.5pt] text-stone-700">
              基準は、当社の出荷前検査で同じ CPU のパソコン{report.baselineUnits}台を測った中央値です。1台ごとの点数は、室温や個体差で基準の上にも下にもなります。
            </p>
          )}

          {report.parts.length > 0 && (
            <section className="mt-3">
              <h2 className="mb-0.5 font-bold">部品の構成とシリアル番号</h2>
              <table className="w-full border-collapse text-[9.5pt]">
                <tbody>
                  {report.parts.map((p, i) => (
                    <tr key={i} className="border-b border-stone-300 align-top">
                      <td className="w-[32mm] py-0.5 pr-2">{label(partCategoryLabel, p.category)}</td>
                      <td className="py-0.5 pr-2">
                        {p.maker} {p.name}
                        <span className="ml-2 text-[8.5pt] text-stone-700">{p.modelNo}</span>
                      </td>
                      <td className="w-[52mm] break-all py-0.5 pr-2 font-mono text-[8.5pt]">{p.serials.join("、")}</td>
                      <td className="w-10 py-0.5 text-right">{p.qty > 1 ? `× ${p.qty}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <p className="mt-3 text-[8.5pt] text-stone-700">
            数値は、この1台を検査したときの実測値です。室温や設定、ソフトウェアの版などによって変わるため、性能を保証するものではありません。
          </p>
        </article>
      )}
    </>
  );
}

function Rows({ title, rows }: { title: string; rows: ReportRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="mt-3">
      <h2 className="mb-0.5 font-bold">{title}</h2>
      <table className="w-full border-collapse text-[9.5pt]">
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-b border-stone-300 align-top">
              <td className="py-0.5 pr-2">
                {r.label}
                {r.note && <span className="ml-2 text-[8pt] text-stone-700">{r.note}</span>}
              </td>
              <td className="w-[62mm] py-0.5 text-right font-bold">
                {r.value}
                {r.baseline && <span className="ml-2 text-[8.5pt] font-normal">（基準 {r.baseline}）</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
