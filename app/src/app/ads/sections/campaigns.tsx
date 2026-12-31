import { Tag } from "@/components/ui";
import type { CampaignBids } from "@/lib/amazon-ads/bids";
import { avgCpc } from "@/lib/amazon-ads/bids-calc";
import { AD_PRODUCT_LABEL } from "@/lib/amazon-ads/calc";
import type { CampaignListing, CampaignRow } from "@/lib/amazon-ads/campaigns";
import { CampaignAsins } from "../campaign-asins";
import { CampaignBidsCell } from "../campaign-bids";
import { CampaignEditor, ReadUsageButton } from "../campaigns";
import { yen } from "./yen";

const STATE_TAG: Record<string, { label: string; tone: "blue" | "gray" | "red" | "amber" }> = {
  ENABLED: { label: "配信中", tone: "blue" },
  PAUSED: { label: "一時停止", tone: "gray" },
};
const TARGETING_LABEL: Record<string, string> = { auto: "オート", manual: "マニュアル" };

/** キャンペーンの一覧（アーカイブしたものは出さない）。名前・1日の予算・停止・再開・削除を代表が直せる */
export function CampaignsSection({ campaigns, listings, bids }: { bids: Map<string, CampaignBids>; campaigns: CampaignRow[]; listings: Map<string, CampaignListing[]> }) {
  const enabled = campaigns.filter((c) => c.state === "ENABLED").length;
  const live = campaigns.filter((c) => c.state === "ENABLED");
  const spentToday = live.reduce((a, c) => a + (c.todaySpend ?? 0), 0);
  const budgetToday = live.reduce((a, c) => a + (c.dailyBudget ?? 0), 0);
  const unread = live.filter((c) => c.todaySpend === null).length;
  const lastAt = live.reduce<Date | null>((a, c) => (c.usageAt && (!a || c.usageAt > a) ? c.usageAt : a), null);
  const hm = (d: Date) => d.toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
  return (
    <section aria-labelledby="campaigns-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="campaigns-h" className="text-lg font-bold">
          キャンペーン
        </h2>
        <span className="text-sm text-stone-600">
          配信中 {enabled}件・一時停止 {campaigns.length - enabled}件
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-stone-50 px-3 py-2 text-sm">
        <span>
          今日の使った額（目安・配信中）：<span className="font-mono font-bold">{yen(spentToday)}</span>
          <span className="text-stone-600">
            {" "}
            / 予算の合計 <span className="font-mono">{yen(budgetToday)}</span>
            {lastAt && <>（{hm(lastAt)} 時点）</>}
            {unread > 0 && <>・今日まだ読めていない {unread}件</>}
          </span>
        </span>
        <ReadUsageButton />
      </div>
      <p className="text-xs leading-5 text-stone-600">
        今日の使った額は、Amazon の「予算の使い具合（%）」× 1日の予算で出した目安です（毎時と「今の使い具合を読む」で読みます。日本時間の0時からの分）。確定の広告費は、翌日以降の実績の読み込みでわかります。
        キャンペーンは Amazon の広告の写し（毎日の読み込みで更新）。名前を押すと、広告している ASIN の一覧が開きます。「入札」を押すと、キーワードやオートのまとまりごとに入札を変えられます。クリック単価は、直近7日の広告費 ÷ クリックです。「変える」で名前・1日の予算・一時停止・再開・削除ができます。押すとすぐ Amazon に反映し、「最近決まった案」に残ります。予算を上げる・再開するときは、広告の1日の上限を超えません。
      </p>
      {campaigns.length === 0 ? (
        <p className="text-sm text-stone-600">キャンペーンはまだありません。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[72rem] text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="py-1.5 pr-3 font-medium">状態</th>
                <th className="py-1.5 pr-3 font-medium">キャンペーン</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">1日の予算</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">入札</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">7日のクリック単価</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">今日の使った額</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">7日の広告費</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">7日の売上</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">ACOS</th>
                <th className="py-1.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => {
                const tag = STATE_TAG[c.state] ?? { label: c.state || "不明", tone: "amber" as const };
                return (
                  <tr key={c.campaignId} className="border-b border-stone-100 align-top last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <Tag tone={tag.tone}>{tag.label}</Tag>
                    </td>
                    <td className="min-w-[14rem] py-2 pr-3">
                      <span className="mr-1 font-mono text-xs text-stone-600">
                        {AD_PRODUCT_LABEL[c.adProduct]}
                        {c.adProduct === "sp" && c.targeting && TARGETING_LABEL[c.targeting] ? ` ${TARGETING_LABEL[c.targeting]}` : ""}
                      </span>
                      <CampaignAsins name={c.name} listings={listings.get(c.campaignId) ?? []} />
                      {c.paced && <span className="ml-2 rounded bg-blue-100 px-1.5 text-xs text-blue-900">時間帯の自動運用</span>}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.dailyBudget)}</td>
                    <td className="min-w-28 py-2 pr-3 text-right font-mono whitespace-nowrap">
                      <CampaignBidsCell campaignId={c.campaignId} name={c.name} bids={bids.get(c.campaignId) ?? { targets: [], initial: null }} paced={c.paced} dailyBudget={c.dailyBudget} />
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">
                      {yen(avgCpc(c.cost7, c.clicks7))}
                      {c.clicks7 > 0 && <span className="block text-xs text-stone-500">{c.clicks7.toLocaleString("ja-JP")}クリック</span>}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">
                      {c.todaySpend === null ? (
                        "—"
                      ) : (
                        <>
                          {yen(c.todaySpend)}
                          <span className="block text-xs text-stone-500">
                            {Math.round(c.todayUsagePct ?? 0)}%{c.usageAt && `・${hm(c.usageAt)}`}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.cost7)}</td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.sales7)}</td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{c.sales7 > 0 ? `${Math.round((c.cost7 / c.sales7) * 1000) / 10}%` : "—"}</td>
                    <td className="py-2">
                      <CampaignEditor c={c} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
