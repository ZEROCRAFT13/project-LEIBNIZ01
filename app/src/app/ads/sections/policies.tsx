import { requiredClicks } from "@/lib/amazon-ads/judge-calc";
import type { SeriesPolicy, MainCampaign, SkuRoleRow } from "@/lib/amazon-ads/policy";
import { suggestRatio, type Viability } from "@/lib/amazon-ads/policy-calc";
import type { SeriesView } from "@/lib/amazon-ads/series";
import { SeriesPolicyForm, CampaignMainForm, SkuRoleForm } from "../forms";

/** シリーズ（親 ASIN）ごとの広告費・全体の売上・TACoS（追加設計書 5章）。機種ではなくシリーズで良し悪しを見る */
export function SeriesSection({ s30, s90, policies, ratio, sellable }: { s30: SeriesView; s90: SeriesView; policies: Map<string, SeriesPolicy>; ratio: number; sellable: Map<string, number> }) {
  const tacos90 = new Map(s90.rows.map((r) => [r.key, r.tacosPct]));
  const r90 = new Map(s90.rows.map((r) => [r.key, r]));
  const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
  const p = (v: number | null) => (v === null ? "—" : `${v}%`);
  return (
    <section aria-labelledby="series-h" className="flex flex-col gap-3">
      <h2 id="series-h" className="text-lg font-bold">
        シリーズごとの広告と TACoS
        <span className="ml-2 text-sm font-normal text-stone-600">
          直近30日（{s30.start} 〜 {s30.end}）
        </span>
      </h2>
      <p className="text-sm leading-6 text-stone-700">
        お客様は広告で入った機種のページで別の構成に切り替えて買うので、シリーズ（出品台帳の親）でまとめます。TACoS ＝ 広告費 ÷ 全体の売上（広告を通らない売上も含む）。
        広告は SP の「広告した商品」の実績、全体の売上は Amazon の取引（入金に載った日）から。
      </p>
      {!s30.hasData ? (
        <p className="text-sm text-stone-600">まだ広告した商品ごとの実績がありません。広告の実績を読むついでに、日ごとに残していきます。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
          <table className="w-full min-w-[60rem] text-sm tabular-nums">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-4 py-2 font-medium">シリーズ</th>
                <th className="px-4 py-2 text-right font-medium">クリック</th>
                <th className="px-4 py-2 text-right font-medium">広告費</th>
                <th className="px-4 py-2 text-right font-medium">広告経由の売上</th>
                <th className="px-4 py-2 text-right font-medium">うちほかの機種（中／外）</th>
                <th className="px-4 py-2 text-right font-medium">全体の売上</th>
                <th className="px-4 py-2 text-right font-medium">ACOS</th>
                <th className="px-4 py-2 text-right font-medium">TACoS（30日）</th>
                <th className="px-4 py-2 text-right font-medium">TACoS（90日）</th>
                <th className="px-4 py-2 font-medium">方針（TACoS の目標・決めた割合・オートの予算の割合）と案</th>
              </tr>
            </thead>
            <tbody>
              {s30.rows.map((r) => (
                <tr key={r.key} className="border-b border-stone-200 last:border-b-0">
                  <td className="px-4 py-2 font-medium">{r.name}</td>
                  <td className="px-4 py-2 text-right">{r.clicks.toLocaleString("ja-JP")}</td>
                  <td className="px-4 py-2 text-right">{yen(r.cost)}</td>
                  <td className="px-4 py-2 text-right">{yen(r.adSales)}</td>
                  <td className="px-4 py-2 text-right">
                    {yen(r.otherInSeries)}／{yen(r.otherOutside)}
                  </td>
                  <td className="px-4 py-2 text-right">{yen(r.totalSales)}</td>
                  <td className="px-4 py-2 text-right">{p(r.acosPct)}</td>
                  <td className="px-4 py-2 text-right font-medium">{p(r.tacosPct)}</td>
                  <td className="px-4 py-2 text-right">{p(tacos90.get(r.key) ?? null)}</td>
                  <td className="px-4 py-2">
                    {(() => {
                      const pol = policies.get(r.key);
                      const cur = pol?.ratioPct ?? ratio;
                      const n90 = r90.get(r.key);
                      const need = requiredClicks({ clicks: n90?.clicks ?? 0, orders: n90?.adOrders ?? 0 }, null).n;
                      const sug = suggestRatio({ tacosPct: r.tacosPct, targetPct: pol?.tacosTargetPct ?? null, ratioPct: cur, clicks: r.clicks, need, sellable: sellable.get(r.key) ?? null });
                      return (
                        <div className="flex flex-col gap-1">
                          {sug && <p className="text-xs leading-5 text-[#1a44b8]">{sug.reason}</p>}
                          {sellable.get(r.key) === 0 && <p className="text-xs text-stone-600">売れる在庫がないので、割合を上げる案は出しません。</p>}
                          {!pol?.tacosTargetPct && <p className="text-xs text-stone-600">TACoS の目標を決めると、割合の案が出ます（いまの割合 {cur}%）。</p>}
                          <SeriesPolicyForm seriesKey={r.key} tacos={pol?.tacosTargetPct ?? null} ratio={pol?.ratioPct ?? null} auto={pol?.autoSharePct ?? null} suggested={sug?.proposed ?? null} />
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s30.unknownCost > 0 && <p className="text-xs text-stone-600">シリーズの分からない出品の広告費：{yen(s30.unknownCost)}（機種にひもづいていない出品）</p>}
    </section>
  );
}

/** 機種の役割（追加設計書 6章）。代表が決める。最初はふつう */
export function RolesSection({ roles, names, viab, mains }: { mains: MainCampaign[]; roles: SkuRoleRow[]; names: Map<string, string>; viab: Map<number, Viability> }) {
  if (roles.length === 0) return null;
  return (
    <section aria-labelledby="roles-h" className="flex flex-col gap-3">
      <h2 id="roles-h" className="text-lg font-bold">機種の役割</h2>
      <p className="text-sm leading-6 text-stone-700">主力＝マニュアルの主力の広告グループに入れる入口の機種、スペック指名だけ＝その構成を名前で探す人にだけ出す、広告しない＝新しい広告に入れない。最初は「ふつう」です。</p>
      {/* 主力がひとつもないうちは、これまでどおり全部の機種が主力の広告グループに入る */}
      {mains.map((m) => (
        <CampaignMainForm key={m.campaignId} campaignId={m.campaignId} name={m.name} count={m.skuIds.length} />
      ))}
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[48rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">機種</th>
              <th className="px-4 py-2 font-medium">シリーズ</th>
              <th className="px-4 py-2 font-medium">役割</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.skuId} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2">
                  <span className="font-mono text-xs">{r.code}</span> {r.name}
                </td>
                <td className="px-4 py-2 text-stone-700">{names.get(r.seriesKey) ?? "—"}</td>
                <td className="px-4 py-2">
                  <SkuRoleForm key={`${r.role}:${r.note}`} skuId={r.skuId} role={r.role} note={r.note} />
                  {r.kind === "parts" && viab.get(r.skuId) && (() => {
                    const v = viab.get(r.skuId)!;
                    return (
                      <p className={`mt-1 text-xs leading-5 ${v.viable ? "text-stone-700" : "text-red-800"}`}>
                        小物：1個の粗利 {v.unitGross.toLocaleString("ja-JP")}円 × 成約率 {v.cvrPct}%{v.provisional ? "（小物全体）" : ""} → 損益分岐のクリック単価 {v.breakevenCpc}円・1クリックの上限 {v.cap}円。
                        {!v.viable && (v.setSize ? ` 最低の入札（2円）に届かないので「広告しない」がおすすめです（${v.setSize}個のセットなら成り立ちます）。` : " 最低の入札（2円）に届かないので「広告しない」がおすすめです。")}
                      </p>
                    );
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
