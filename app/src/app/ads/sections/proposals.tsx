import { Tag } from "@/components/ui";
import { AD_PRODUCT_LABEL } from "@/lib/amazon-ads/calc";
import { proposalChangeText } from "@/lib/amazon-ads/proposal-calc";
import type { ProposalRow } from "@/lib/amazon-ads/proposals";
import { ymdHm } from "@/lib/format";
import { DecideButtons } from "../forms";

function change(p: ProposalRow): string {
  return proposalChangeText(p);
}

const STATUS: Record<ProposalRow["status"], { label: string; tone: "blue" | "gray" | "red" | "amber" }> = {
  proposed: { label: "承認待ち", tone: "amber" },
  failed: { label: "反映に失敗", tone: "red" },
  applied: { label: "反映済み", tone: "blue" },
  rejected: { label: "見送り", tone: "gray" },
  expired: { label: "古くなった", tone: "gray" },
};

/** 承認待ちの案（反映に失敗したものも） */
export function OpenProposalsSection({ open }: { open: ProposalRow[] }) {
  return (
    <section aria-labelledby="open-h" className="flex flex-col gap-3">
      <h2 id="open-h" className="text-lg font-bold">
        承認待ち {open.filter((p) => p.status === "proposed").length}件
      </h2>
      {open.length === 0 ? (
        <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
          いま出ている案はありません。
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {open.map((p) => (
            <li key={p.id} className="flex flex-col gap-2.5 rounded-lg border border-stone-300 bg-white px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Tag>
                <span className="font-mono text-xs text-stone-600">{AD_PRODUCT_LABEL[p.adProduct]}</span>
                <span className="font-medium">{p.campaignName}</span>
              </div>
              <div className="text-base font-bold">{change(p)}</div>
              <p className="text-sm leading-7 text-stone-700">{p.reason}</p>
              {p.aiNote && (
                <p className="rounded-md bg-[#eef2fd] px-3 py-2 text-sm leading-7 text-stone-800">
                  <span className="mr-1 text-xs font-bold text-[#1a44b8]">Claude の補足</span>
                  {p.aiNote}
                </p>
              )}
              {p.error && <p className="text-sm text-[#8a1c12]">前回の反映のエラー：{p.error}</p>}
              <DecideButtons id={p.id} label={`${p.campaignName}：${change(p)}`} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 最近決まった案・変えたこと */
export function RecentDecisionsSection({ recent }: { recent: ProposalRow[] }) {
  return (
    <section aria-labelledby="recent-h" className="flex flex-col gap-3">
      <h2 id="recent-h" className="text-lg font-bold">
        最近決まった案・変えたこと
      </h2>
      {recent.length === 0 ? (
        <p className="text-sm text-stone-600">まだありません。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-4 py-2 font-medium">決めた日時</th>
                <th className="px-4 py-2 font-medium">キャンペーン</th>
                <th className="px-4 py-2 font-medium">変更</th>
                <th className="px-4 py-2 font-medium">結果</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((p) => (
                <tr key={p.id} className="border-b border-stone-200 last:border-b-0">
                  <td className="px-4 py-2 font-mono text-xs">{ymdHm(p.decidedAt ?? p.createdAt)}</td>
                  <td className="px-4 py-2">
                    <span className="font-mono text-xs text-stone-600">{AD_PRODUCT_LABEL[p.adProduct]}</span> {p.campaignName}
                  </td>
                  <td className="px-4 py-2">{change(p)}</td>
                  <td className="px-4 py-2">
                    <Tag tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Tag>
                    {p.decidedBy && <span className="ml-2 text-xs text-stone-600">{p.decidedBy}</span>}
                    {p.origin === "manual" && <span className="ml-2 text-xs text-stone-600">（画面で直接）</span>}
                    {p.status === "failed" && p.error && <span className="block text-xs text-[#8a1c12]">{p.error}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
