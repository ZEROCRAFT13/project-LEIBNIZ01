import Link from "next/link";
import { Tag } from "@/components/ui";
import type { SaleRow } from "@/lib/amazon-ads/sale";
import { SaleButtons, SaleForm } from "../forms";

const SALE_STATUS: Record<SaleRow["status"], string> = { registered: "承認待ち", approved: "承認済み（開始前）", active: "セール中", ended: "終わった", cancelled: "取り消し", blocked: "始められなかった" };

/** セール（追加設計書 7章）。入札の倍率は承認した期間だけ自動。予算の上乗せ・戻しは案を承認して反映 */
export function SalesSection({ sales, results, campaigns }: { sales: SaleRow[]; results: Map<number, { during: SaleTotals; before: SaleTotals }>; campaigns: { id: string; name: string }[] }) {
  const t = (d: Date) => d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const line = (x: SaleTotals) => `表示 ${x.impressions.toLocaleString("ja-JP")}・クリック ${x.clicks.toLocaleString("ja-JP")}・広告費 ${x.cost.toLocaleString("ja-JP")}円・注文 ${x.orders}・売上 ${x.sales.toLocaleString("ja-JP")}円`;
  return (
    <section aria-labelledby="sale-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <h2 id="sale-h" className="text-lg font-bold">セール</h2>
      <p className="text-sm leading-6 text-stone-700">
        承認したセールの期間だけ、時間帯の自動運用が入札に倍率を掛けます（基本の入札 × 時間帯の割合 × 倍率。1クリックの上限・1日の上限は超えません）。1日の予算の上乗せは、承認したときに予算の案を作り、承認して反映します（自動では変えません）。終わったら戻す案を出します。セールの日は、ふだんの判定の集計から外します。
      </p>
      <SaleForm campaigns={campaigns} />
      <p className="text-sm leading-6 text-stone-700">
        機種を選ぶセール：<Link href="/ads/new?sale=1" className="font-medium text-[#1a44b8] underline">専用のキャンペーンを終わる日時つきで作る</Link>
        （予算は広告の1日の上限・PC／小物の内訳の中から出します。上乗せはしません。作るのは下書きを承認してから）
      </p>
      {sales.length > 0 && (
        <ul className="flex flex-col gap-2">
          {sales.map((x) => (
            <li key={x.id} className="flex flex-col gap-1 rounded-md border border-stone-200 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{x.name}</span>
                <Tag tone={x.status === "active" ? "blue" : x.status === "registered" ? "amber" : "gray"}>{SALE_STATUS[x.status]}</Tag>
                <span className="text-stone-700">{t(x.startsAt)} 〜 {t(x.endsAt)}・倍率 {x.bidPct}%・上乗せ {x.budgetAdd.toLocaleString("ja-JP")}円 × {x.campaignIds.length}本</span>
              </div>
              {x.blockReason && <p className="text-xs text-red-800">{x.blockReason}</p>}
              {results.get(x.id) && (
                <p className="text-xs leading-5 text-stone-700">
                  期間中：{line(results.get(x.id)!.during)}<br />直前の同じ長さ：{line(results.get(x.id)!.before)}
                </p>
              )}
              {["registered", "approved", "active"].includes(x.status) && <SaleButtons id={x.id} canApprove={x.status === "registered"} canCancel />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type SaleTotals = { impressions: number; clicks: number; cost: number; orders: number; sales: number };
