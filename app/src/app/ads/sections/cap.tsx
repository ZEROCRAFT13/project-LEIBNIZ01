import type { CapStatus, SubcapStatus } from "@/lib/amazon-ads/cap";
import { yenText as yen } from "@/lib/format";
import { CapForm, SubcapForm } from "../forms";

/** 広告の1日の上限と、PC・小物の内訳 */
export function CapSection({ cs, subcaps }: { cs: CapStatus; subcaps: SubcapStatus }) {
  return (
    <section aria-label="広告の1日の上限" className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-bold">広告の1日の上限（配信中のキャンペーンの予算の合計）</span>
        {cs.cap === null ? (
          <span className="text-[#7a2e05]">まだ決めていません。決めると、予算を上げる案・再開・新しい広告・自動運用が、この額を超えないようにします。</span>
        ) : (
          <span className="text-stone-700">
            上限 <span className="font-mono">{yen(cs.cap)}</span>・配信中の合計 <span className="font-mono">{yen(cs.used)}</span>・残り{" "}
            <span className={`font-mono ${cs.room !== null && cs.room < 0 ? "text-[#8a1c12]" : ""}`}>{yen(cs.room)}</span>
            {cs.drafts > 0 && <>（承認待ちの下書き {yen(cs.drafts)}）</>}
            {cs.room !== null && cs.room < 0 && "。上限を超えています（Amazon で直接変えた分など）。このシステムからは予算を上げません。"}
          </span>
        )}
        <span className="text-xs text-stone-600">決める・変えるのは代表だけです。自動の処理は変えられず、外せません。</span>
      </div>
      <div className="flex flex-col gap-2">
        <CapForm cap={cs.cap} />
        <p className="text-xs text-stone-600">内訳（片方がもう片方の予算を使い切らないように。決めていなければ全体の上限だけで止めます）</p>
        <SubcapForm grp="pc" label="PC" cap={subcaps.pc.cap} used={subcaps.pc.used} />
        <SubcapForm grp="parts" label="小物" cap={subcaps.parts.cap} used={subcaps.parts.used} />
      </div>
    </section>
  );
}
