import Link from "next/link";
import { AD_PRODUCT_LABEL } from "@/lib/amazon-ads/calc";
import { LIMITS } from "@/lib/amazon-ads/create-calc";
import type { RouteCandidate } from "@/lib/amazon-ads/component-route-calc";
import { AUTO_RULE, type RateWeek } from "@/lib/amazon-ads/relevance-calc";
import type { SearchTermRow } from "@/lib/amazon-ads/summary";
import { yen } from "./yen";

/** 関連性の除外を自動にするかの材料（追加設計書 11章）。読むだけ。自動にするかは代表が決める（CLAUDE.md ルール4の書き換えが要る） */
export function RelevanceRateSection({ r }: { r: { weeks: RateWeek[]; ready: boolean; streak: number } }) {
  if (r.weeks.length === 0) return null;
  return (
    <section aria-labelledby="rel-rate-h" className="flex flex-col gap-3">
      <h2 id="rel-rate-h" className="text-lg font-bold">関連性の除外：承認した割合（週ごと）</h2>
      <p className="text-sm leading-6 text-stone-700">
        Claude が「関係ない」と仕分けた語句の除外の案を、どれだけ承認したか。承認した割合 ＝ 承認 ÷（承認＋却下）。目安：終わった週が{AUTO_RULE.weeks}週続けて、決めた案が{AUTO_RULE.minDecided}件以上・承認した割合が{AUTO_RULE.overPct}%を超えたら、自動にするかを決める。
      </p>
      <p className={`text-sm font-medium ${r.ready ? "text-[#1d5b2a]" : "text-stone-700"}`}>
        {r.ready ? `目安を${AUTO_RULE.weeks}週続けて満たしました。自動にするかを決められます。` : `目安を満たした週：${r.streak}／${AUTO_RULE.weeks}週（続けて）`}
      </p>
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[32rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">週（月曜から）</th>
              <th className="px-4 py-2 text-right font-medium">承認</th>
              <th className="px-4 py-2 text-right font-medium">却下</th>
              <th className="px-4 py-2 text-right font-medium">期限切れ</th>
              <th className="px-4 py-2 text-right font-medium">承認した割合</th>
            </tr>
          </thead>
          <tbody>
            {r.weeks.map((w) => (
              <tr key={w.week} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2 font-mono text-xs">{w.week}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.approved}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.rejected}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.expired}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.ratePct === null ? "—" : `${w.ratePct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 「マニュアルを作る」案（追加設計書 8章）。新しい広告の下書きへつなぐだけで、作るのは承認してから */
export function ManualNeededSection({ rows }: { rows: { seriesKey: string; name: string; listingIds: number[]; terms: { term: string; bid: number | null }[] }[] }) {
  const list = rows.filter((r) => r.listingIds.length > 0 && r.terms.length > 0);
  if (list.length === 0) return null;
  return (
    <section aria-labelledby="manual-needed-h" className="flex flex-col gap-3">
      <h2 id="manual-needed-h" className="text-lg font-bold">マニュアルを作る案</h2>
      <p className="text-sm leading-6 text-stone-700">
        オートの広告で売れた語句を昇格させたいのに、同じシリーズのマニュアルの広告がありません。「下書きを作る」で、出品とキーワード（完全一致・入札の案）を入れた新しい広告の画面を開きます。保存して承認するまで、Amazon には何も作りません。
      </p>
      <ul className="flex flex-col gap-2">
        {list.map((r) => {
          const qs = new URLSearchParams();
          for (const id of r.listingIds.slice(0, LIMITS.listingsMax)) qs.append("listing", String(id));
          qs.set("kw", r.terms.map((t) => [t.term.replaceAll(",", " "), "完全一致", t.bid ?? ""].filter((x) => x !== "").join(", ")).join("\n"));
          return (
            <li key={r.seriesKey} className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-300 bg-white px-4 py-3 text-sm">
              <span className="font-medium">{r.name}</span>
              <span className="text-stone-700">昇格させたい語句 {r.terms.length}件（{r.terms.slice(0, 3).map((t) => t.term).join("、")}{r.terms.length > 3 ? " など" : ""}）</span>
              <Link href={`/ads/new?${qs.toString()}`} className="ml-auto font-medium text-[#1a44b8] underline">下書きを作る</Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 部品の名前だけの検索語句 → 小物の広告のキーワード候補（追加設計書 14章）。見せるだけで、自動では足さない */
export function ComponentTermsSection({ rows }: { rows: RouteCandidate[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="comp-terms-h" className="flex flex-col gap-3">
      <h2 id="comp-terms-h" className="text-lg font-bold">小物の広告のキーワード候補</h2>
      <p className="text-sm leading-6 text-stone-700">PC の広告に来た、部品の名前だけの検索語句（直近90日）です。PC では除外を提案しています。同じ型番の小物を広告するときのキーワードに使えます。自動では足しません。</p>
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">検索語句</th>
              <th className="px-4 py-2 text-right font-medium">表示</th>
              <th className="px-4 py-2 text-right font-medium">クリック</th>
              <th className="px-4 py-2 font-medium">回せる小物</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.term} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2">
                  {r.term}
                  {r.already && <span className="ml-2 text-xs text-stone-600">（キーワードにあり）</span>}
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{r.impressions.toLocaleString("ja-JP")}</td>
                <td className="px-4 py-2 text-right tabular-nums">{r.clicks.toLocaleString("ja-JP")}</td>
                <td className="px-4 py-2">
                  {r.skus.map((k) => (
                    <span key={k.id} className="mr-2 inline-block">
                      <span className="font-mono text-xs">{k.code}</span> {k.name}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 検索語句（広告費の多い順） */
export function SearchTermsSection({ terms }: { terms: { periodStart: string | null; periodEnd: string | null; rows: SearchTermRow[] } }) {
  return (
    <section aria-labelledby="terms-h" className="flex flex-col gap-3">
      <h2 id="terms-h" className="text-lg font-bold">
        検索語句（広告費の多い順）
        {terms.periodStart && (
          <span className="ml-2 text-sm font-normal text-stone-600">
            {terms.periodStart} 〜 {terms.periodEnd}
          </span>
        )}
      </h2>
      {terms.rows.length === 0 ? (
        <p className="text-sm text-stone-600">まだ読んでいません。広告の実績を読むついでに、1日1回読みます。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
          <table className="w-full min-w-[52rem] text-sm tabular-nums">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-4 py-2 font-medium">検索語句</th>
                <th className="px-4 py-2 font-medium">キーワード・ターゲット</th>
                <th className="px-4 py-2 font-medium">キャンペーン</th>
                <th className="px-4 py-2 text-right font-medium">クリック</th>
                <th className="px-4 py-2 text-right font-medium">広告費</th>
                <th className="px-4 py-2 text-right font-medium">売上</th>
                <th className="px-4 py-2 text-right font-medium">注文</th>
                <th className="px-4 py-2 text-right font-medium">ACOS</th>
              </tr>
            </thead>
            <tbody>
              {terms.rows.map((t, i) => (
                <tr key={i} className="border-b border-stone-200 last:border-b-0">
                  <td className="px-4 py-2 font-medium">{t.searchTerm}</td>
                  <td className="px-4 py-2 text-stone-700">
                    {t.targetText}
                    {t.matchType && <span className="ml-1 font-mono text-xs text-stone-500">{t.matchType}</span>}
                  </td>
                  <td className="px-4 py-2 text-stone-700">
                    <span className="font-mono text-xs text-stone-500">{AD_PRODUCT_LABEL[t.adProduct]}</span> {t.campaignName ?? "—"}
                  </td>
                  <td className="px-4 py-2 text-right">{t.clicks}</td>
                  <td className="px-4 py-2 text-right">{yen(t.cost)}</td>
                  <td className="px-4 py-2 text-right">{yen(t.sales)}</td>
                  <td className="px-4 py-2 text-right">{t.orders}</td>
                  <td className="px-4 py-2 text-right">{t.acosPct === null ? "—" : `${t.acosPct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
