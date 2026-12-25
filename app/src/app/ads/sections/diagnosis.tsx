import Link from "next/link";
import type { DiagnosisRow } from "@/lib/amazon-ads/diagnosis";

/** 週1回の診断：広告かページか（追加設計書 9章。読むだけ） */
export function DiagnosisSection({ d }: { d: { week: string; rows: DiagnosisRow[] } | null }) {
  const p = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v}%`);
  const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("ja-JP"));
  return (
    <section aria-labelledby="diag-h" className="flex flex-col gap-3">
      <h2 id="diag-h" className="text-lg font-bold">
        週1回の診断（広告かページか）
        {d && <span className="ml-2 text-sm font-normal text-stone-600">{d.week} の週（直近4週とその前の4週）</span>}
      </h2>
      {!d ? (
        <p className="text-sm text-stone-600">毎週月曜に作ります。広告した商品の実績とビジネスレポートがたまると出ます。</p>
      ) : (
        <div className="flex flex-col gap-3">
          {d.rows.map((r) => (
            <article key={r.seriesKey} className="flex flex-col gap-2 rounded-lg border border-stone-300 bg-white px-4 py-3">
              <h3 className="font-bold">{r.seriesName}</h3>
              <p className="text-xs leading-6 text-stone-700 tabular-nums">
                クリック率 {p(r.metrics.prev.ctrPct)} → {p(r.metrics.now.ctrPct)}　広告の成約率 {p(r.metrics.prev.adCvrPct)} → {p(r.metrics.now.adCvrPct)}　ページ全体の成約率{" "}
                {p(r.metrics.prev.pageCvrPct)} → {p(r.metrics.now.pageCvrPct)}　広告を除いた流入（目安） {n(r.metrics.prev.organicSessions)} → {n(r.metrics.now.organicSessions)}　TACoS{" "}
                {p(r.metrics.prev.tacosPct)} → {p(r.metrics.now.tacosPct)}
                {r.metrics.now.irrelevantCostPct != null && <>　関係ない語句の広告費 {p(r.metrics.now.irrelevantCostPct)}</>}
                {r.metrics.now.inBudgetPct != null && <>　予算内で配信できた時間 {p(r.metrics.now.inBudgetPct)}</>}
                {r.metrics.targetTacosPct !== null && `（目標 ${r.metrics.targetTacosPct}%）`}
              </p>
              {(r.adFixes.length > 0 || r.pageFixes.length > 0) && (
                <div className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-bold text-[#1a44b8]">広告で直すこと（Claude）</p>
                    <ul className="list-disc pl-5 leading-6">{r.adFixes.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-[#1a44b8]">ページで直すこと（Claude）</p>
                    <ul className="list-disc pl-5 leading-6">{r.pageFixes.map((x, i) => <li key={i}>{x}</li>)}</ul>
                    <Link href="/listing" className="text-xs underline">出品台帳を開く</Link>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
