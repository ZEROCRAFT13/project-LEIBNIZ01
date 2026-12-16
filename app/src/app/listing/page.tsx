import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getLedgerSummary } from "@/lib/listing/ledger";
import { planLedgerSkus, type PlanRow } from "@/lib/listing/ledger-skus";
import { ApplySkusButton, ImportLedgerForm } from "./forms";

export const metadata: Metadata = { title: "出品台帳 | ZERO-BIT" };

// 出品台帳（仕様書 F15）。いまは台帳のバックアップの取り込みと、中身の確認まで。
// 売価・タイトル・説明文・画像・在庫ファイルの書き出しは、このあと順に足す。

export default function ListingPage() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">出品台帳</h1>
        <span className="flex gap-4">
          <Link href="/listing/export" className="text-sm font-medium text-blue-800 hover:underline">
            在庫ファイルの書き出し
          </Link>
          <Link href="/listing/media" className="text-sm text-blue-800 hover:underline">
            素材（写真・ロゴ）
          </Link>
          <Link href="/listing/variance" className="text-sm text-blue-800 hover:underline">
            見込みと実績の差
          </Link>
          <Link href="/listing/settings" className="text-sm text-blue-800 hover:underline">
            売価の設定（手数料・共通コスト・利益率）
          </Link>
        </span>
      </div>
      <Suspense fallback={<Loading />}>
        <Ledger />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

async function Ledger() {
  await requireManager("/listing");
  const [{ lastImport, series, categories }, plan] = await Promise.all([getLedgerSummary(), planLedgerSkus()]);
  const todo = plan.counts.create + plan.counts.link + plan.counts.update;
  const shown = plan.rows.filter((r) => r.action !== "same").slice(0, 200);
  const partCount = categories.reduce((t, k) => t + k.parts.length, 0);
  return (
    <>
      <Card title="台帳のバックアップを取り込む">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="leading-6 text-stone-700">
            いま使っている「ゲーミングPC出品台帳」の「設定 → バックアップを保存（JSON）」で保存したファイルを選んでください。
            パーツ（見込みの仕入単価）・シリーズ・子の構成・型・設定を取り込みます。取り込み直すと上書きします。
            在庫ファイルのテンプレートと台帳に読み込んだ写真は取り込みません（書き出し・画像の作成のところで読み込み直します）。
          </p>
          {lastImport && (
            <p className="text-xs text-stone-600">
              最後に取り込んだもの：{lastImport.fileName}（{lastImport.at.toLocaleString("ja-JP")}、{lastImport.by}）
            </p>
          )}
          <ImportLedgerForm hasData={series.length > 0 || partCount > 0} />
        </div>
      </Card>

      <Card title="シリーズ（親 ASIN）" aside={`${series.length}件`}>
        {series.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。台帳のバックアップを取り込んでください。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[48rem] text-sm">
              <thead className="text-left text-stone-600">
                <tr className="border-b border-stone-300">
                  <th className="px-5 py-2 font-medium">シリーズ</th>
                  <th className="py-2 pr-3 font-medium">親 SKU</th>
                  <th className="py-2 pr-3 font-medium">バリエーション項目</th>
                  <th className="py-2 pr-3 text-right font-medium">子の構成</th>
                  <th className="py-2 pr-3 text-right font-medium">出品する</th>
                  <th className="py-2 pr-5 text-right font-medium">登録済み</th>
                </tr>
              </thead>
              <tbody>
                {series.map((s) => (
                  <tr key={s.id} className="border-b border-stone-100 last:border-0">
                    <td className="px-5 py-2">
                      <Link href={`/listing/series/${s.id}`} className="font-medium text-blue-800 hover:underline">
                        {s.name}
                      </Link>
                      {s.code && <span className="ml-2 font-mono text-xs text-stone-500">{s.code}</span>}
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs">
                      {s.parentSku || "—"} {s.parentLive && <Tag tone="green">登録済み</Tag>}
                    </td>
                    <td className="py-2 pr-3 text-xs">{s.axes.join("・") || "—"}</td>
                    <td className="py-2 pr-3 text-right font-mono">{s.children}</td>
                    <td className="py-2 pr-3 text-right font-mono">
                      {s.enabled}
                      {s.enabled > s.priced && <span className="ml-1 text-xs text-[#7a2e05]">（売価なし {s.enabled - s.priced}）</span>}
                    </td>
                    <td className="py-2 pr-5 text-right font-mono">{s.live}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="機種と構成表" aside={`作る ${plan.counts.create}・つなぐ ${plan.counts.link}・直す ${plan.counts.update}・そのまま ${plan.counts.same}・できない ${plan.counts.skip}`}>
        <div className="flex flex-col gap-3 px-5 py-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-3xl text-sm leading-6 text-stone-700">
              出品する子の構成1つにつき、機種を1つ作ります。構成表は、バリエーション項目の値・固定の部品・ルールから全部の枠を作り、使ってよい型番は下の「出品用の部品」でひもづけた型番を入れます。
              同じセラー SKU の出品がもう機種にあれば（出品レポートから作った機種など）、その機種につないで構成表をそろえます。組立中の個体がある機種の枠は変えられません。
              台帳を取り込み直したり、型番をひもづけたりしたら、もう一度押してください。
            </p>
            <ApplySkusButton count={todo} />
          </div>
          {shown.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[52rem] text-sm">
                <thead className="text-left text-stone-600">
                  <tr className="border-b border-stone-300">
                    <th className="py-1.5 pr-3 font-medium">すること</th>
                    <th className="py-1.5 pr-3 font-medium">SKU・機種</th>
                    <th className="py-1.5 pr-3 font-medium">中身</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.childId} className="border-b border-stone-100 align-top last:border-0">
                      <td className="whitespace-nowrap py-1.5 pr-3">{actionTag(r)}</td>
                      <td className="py-1.5 pr-3">
                        <span className="font-mono text-xs">{r.sku || "（SKU なし）"}</span>
                        {r.code && r.code !== r.sku && <span className="block font-mono text-xs text-stone-500">機種 {r.code}</span>}
                        <span className="block text-xs text-stone-500">{r.seriesName}</span>
                      </td>
                      <td className="py-1.5 pr-3 text-xs leading-5">{planDetail(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {plan.rows.filter((r) => r.action !== "same").length > shown.length && <p className="pt-2 text-xs text-stone-500">ほかにもあります（先頭の {shown.length} 件を出しています）。</p>}
            </div>
          )}
        </div>
      </Card>

      <Card title="出品用の部品（見込みの仕入単価）" aside={`${partCount}件`}>
        {partCount === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <div className="grid gap-x-8 gap-y-5 px-5 py-4 md:grid-cols-2">
            {categories
              .filter((k) => k.parts.length > 0)
              .map((k) => (
                <div key={k.key} className="flex flex-col gap-1.5">
                  <h3 className="text-sm font-bold">
                    {k.name} <span className="font-normal text-stone-500">（{k.parts.length}）</span>
                  </h3>
                  <table className="w-full text-sm">
                    <tbody>
                      {k.parts.map((p) => (
                        <tr key={p.id} className={`border-b border-stone-100 last:border-0 ${p.active ? "" : "text-stone-400"}`}>
                          <td className="py-1 pr-2">
                            <Link href={`/listing/parts/${p.id}`} className="text-blue-800 hover:underline">
                              {p.name}
                            </Link>
                            {!p.active && <span className="ml-1 text-xs">（台帳にない）</span>}
                            <span className={`ml-2 text-xs ${p.models === 0 ? "text-[#7a2e05]" : "text-stone-500"}`}>{p.models === 0 ? "型番なし" : `型番 ${p.models}`}</span>
                          </td>
                          <td className="py-1 pr-2 font-mono text-xs text-stone-500">{p.code}</td>
                          <td className={`py-1 text-right font-mono text-xs ${p.estCost === null ? "text-[#8a1c12]" : ""}`}>{p.estCost === null ? "単価なし" : yen(p.estCost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
          </div>
        )}
      </Card>
    </>
  );
}

function actionTag(r: PlanRow) {
  switch (r.action) {
    case "create":
      return <Tag tone="blue">機種を作る</Tag>;
    case "link":
      return <Tag tone="green">今ある機種につなぐ</Tag>;
    case "update":
      return <Tag tone="amber">構成表を直す</Tag>;
    case "skip":
      return <Tag>できない</Tag>;
    default:
      return <Tag>そのまま</Tag>;
  }
}

function planDetail(r: PlanRow) {
  if (r.action === "skip") return <span className="text-stone-600">{r.reason}</span>;
  const parts: string[] = [];
  if (r.action === "create") parts.push(`${r.name}（枠 ${r.slots.length}）`);
  if (r.changes && !r.changes.same) {
    const c = r.changes;
    if (c.add.length) parts.push(`枠を足す：${c.add.map((x) => x.slot).join("・")}`);
    if (c.remove.length) parts.push(`枠を外す：${c.remove.map((x) => x.slot).join("・")}`);
    if (c.update.length) parts.push(`数を直す：${c.update.map((x) => `${x.slot}→${x.qty}`).join("・")}`);
    if (c.options.length) parts.push(`型番を直す：${c.options.map((x) => x.slot).join("・")}`);
  }
  if (r.listing) parts.push(`出品をひもづける：${r.listing.fulfillment.toUpperCase()} ${r.listing.asin}`);
  return (
    <>
      {parts.map((t) => (
        <span key={t} className="block">
          {t}
        </span>
      ))}
      {r.emptySlots.length > 0 && <span className="block text-[#7a2e05]">型番がまだない枠：{r.emptySlots.join("・")}</span>}
    </>
  );
}
