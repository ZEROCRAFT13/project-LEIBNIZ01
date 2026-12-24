import { Tag } from "@/components/ui";
import type { PacingView } from "@/lib/amazon-ads/pacing";
import { PERIOD_LABEL, periodOf } from "@/lib/amazon-ads/pacing-calc";
import { ymdHm } from "@/lib/format";
import { PacingStartForm, PacingStopButton } from "../pacing";
import { yen } from "./yen";

/** 時間帯の自動運用（代表が承認したルールの範囲で、毎時入札を変える。CLAUDE.md ルール4の例外） */
export function PacingSection({ v, capSet, nowHour }: { v: PacingView; capSet: boolean; nowHour: number }) {
  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <section aria-labelledby="pacing-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pacing-h" className="text-lg font-bold">
          時間帯の自動運用
        </h2>
        {v.rule ? <Tag tone="blue">自動運用中（{v.rule.campaignIds.length}件）</Tag> : <Tag tone="gray">自動運用：まだ始めていません</Tag>}
      </div>
      {v.rule ? (
        <>
          <p className="text-sm leading-7 text-stone-700">
            夜 {v.rule.peakStart}〜{v.rule.peakEnd}時は厚く、朝〜昼は控えめ、深夜は絞ります。入札は基本の入札の {v.rule.minPct}〜{v.rule.maxPct}%
            {v.rule.maxBid !== null && <>、1クリックの上限 {yen(v.rule.maxBid)}</>}。予算の額は変えません。承認：{ymdHm(v.rule.approvedAt)}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-left text-stone-600">
                <tr className="border-b border-stone-300">
                  <th className="py-1.5 pr-3 font-medium">キャンペーン</th>
                  <th className="py-1.5 pr-3 text-right font-medium">1日の予算</th>
                  <th className="py-1.5 pr-3 text-right font-medium">今日の使い具合</th>
                  <th className="py-1.5 pr-3 text-right font-medium">今の入札の割合</th>
                  <th className="py-1.5 font-medium">今日の時間ごとの使い具合（%）</th>
                </tr>
              </thead>
              <tbody>
                {v.campaigns.map((c) => {
                  const byHour = new Map(v.hourly.filter((h) => h.campaignId === c.campaignId).map((h) => [h.hour, h.usagePct]));
                  return (
                    <tr key={c.campaignId} className="border-b border-stone-100 last:border-0 align-top">
                      <td className="py-2 pr-3">{c.name}</td>
                      <td className="py-2 pr-3 text-right font-mono">{yen(c.dailyBudget)}</td>
                      <td className="py-2 pr-3 text-right font-mono">{c.usagePct === null ? "—" : `${Math.round(c.usagePct)}%`}</td>
                      <td className="py-2 pr-3 text-right font-mono">{c.lastPct === null ? "—" : `${c.lastPct}%`}</td>
                      <td className="py-2 font-mono text-xs text-stone-600">
                        {hours.filter((h) => byHour.has(h)).map((h) => `${h}時 ${Math.round(byHour.get(h)!)}`).join(" · ") || "まだ読んでいません"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PacingStopButton />
        </>
      ) : (
        <PacingStartForm campaigns={v.spCampaigns} capSet={capSet} />
      )}
      {v.changes.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-stone-700">自動で変えた記録（新しい順に30件）</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {v.changes.map((x, i) => (
              <li key={i} className={x.ok ? "text-stone-700" : "text-[#8a1c12]"}>
                <span className="font-mono text-xs">{ymdHm(x.at)}</span> {x.campaignName}：{x.reason}（{x.targets}件）
                {x.error && <>・失敗：{x.error}</>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-stone-600">
        今は {PERIOD_LABEL[periodOf(nowHour, { peakStart: v.rule?.peakStart ?? 17, peakEnd: v.rule?.peakEnd ?? 23 })]} の時間帯です。予算の使い具合は、自動運用を止めていても毎時読んで残します（時間ごとの広告費のデータになります）。
      </p>
    </section>
  );
}
