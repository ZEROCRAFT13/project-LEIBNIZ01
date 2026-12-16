import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { query } from "@/lib/db";
import { getTemplate, listExports, planExport, PRESET_LIST, type Preset } from "@/lib/listing/export";
import { colName } from "@/lib/listing/xlsx-core";
import { ConfirmPriceButton, RuleRow, RunExport, TemplateUpload, UndoButton } from "./forms";

export const metadata: Metadata = { title: "在庫ファイルの書き出し | 出品台帳 | ZERO-BIT" };

// 在庫ファイル（Amazon のテンプレートの Excel）を書き出す。人がセラーセントラルでアップロードする（SP-API では送らない）

export default function ExportPage({ searchParams }: PageProps<"/listing/export">) {
  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <h1 className="text-2xl font-bold">在庫ファイルの書き出し</h1>
      <Suspense fallback={<Loading />}>
        <Export searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);
const KIND_LABEL: Record<string, string> = { core: "必須", title: "タイトル", price: "価格", offer: "在庫", variation: "バリエーション", image: "画像", desc: "説明文", attr: "属性" };

async function Export({ searchParams }: { searchParams: PageProps<"/listing/export">["searchParams"] }) {
  const [, sp] = await Promise.all([requireManager("/listing/export"), searchParams]);
  const t = await getTemplate();
  const allSeries = await query<{ id: number; name: string }>(`SELECT id::int AS id, name FROM core.listing_series ORDER BY sort_order, id`);
  const preset = (typeof sp.preset === "string" && sp.preset in PRESET_LIST ? sp.preset : "new") as Preset;
  const picked = typeof sp.s === "string" ? sp.s.split(",").map(Number).filter((n) => allSeries.some((x) => x.id === n)) : allSeries.map((x) => x.id);
  const changed = sp.changed === "1";
  const del = sp.del === "1";
  const [plan, history, [st]] = await Promise.all([
    t ? planExport({ preset, seriesIds: picked, changedOnly: changed, deletes: del }) : null,
    listExports(),
    query<{ column_rules: { field: string; tpl: string; kind: string; scope: string }[]; price_ok_fp: string | null }>(`SELECT column_rules, price_ok_fp FROM core.listing_settings`),
  ]);
  const colOf = new Map((t?.info.columns ?? []).map((c) => [c.field, c]));
  const rules = st.column_rules.filter((r) => colOf.has(r.field)).sort((a, b) => colOf.get(a.field)!.c - colOf.get(b.field)!.c);
  const priceRule = rules.find((r) => r.kind === "price");
  const link = (over: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const v = { preset, s: picked.join(","), changed: changed ? "1" : null, del: del ? "1" : null, ...over };
    for (const [k, x] of Object.entries(v)) if (x) p.set(k, x);
    return `/listing/export?${p}`;
  };
  return (
    <>
      <Card title="1 テンプレート" aside={t ? `${t.info.columns.length} 列` : "まだ"}>
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="leading-6 text-stone-700">
            セラーセントラルからダウンロードした在庫ファイルのテンプレート（Excel）を読み込みます。データの行だけを書き込み、見出しの行とほかのシートは変えません。
            読み込むと、列のルール（どの列に何を書くか）と出品アクションの値を台帳と同じように用意します。
          </p>
          {t && (
            <p className="text-xs text-stone-600">
              いま使うテンプレート：{t.fileName}（シート「{t.info.sheetName}」・{t.info.dataRow}行目から書く・Amazon 側の既定値 {Object.keys(t.info.defaults ?? {}).length} 列。{t.uploadedAt.toLocaleString("ja-JP")}）
            </p>
          )}
          <TemplateUpload />
        </div>
      </Card>

      {t && (
        <Card title="2 列のルール" aside={`${rules.length} 列`}>
          <div className="flex flex-col gap-3 px-5 py-4 text-sm">
            <p className="leading-6 text-stone-700">
              書き込む値には固定の文字か、{"{sku} {title} {price} {qty} {action} {productType} {parentage} {parentSku} {relType} {variationTheme} {img.MAIN} {img.PT01}〜 {bullet.1}〜 {highlight} {description}"}、
              バリエーション項目や部品の値（{"{CPU} {CPU.amazon} {メモリ.容量} {CPU.ソケット}"} など）を書けます。
            </p>
            {priceRule && (
              <div className="flex flex-wrap items-center gap-3 rounded-md bg-stone-50 px-4 py-3">
                <span>
                  売価は <b>{colName(colOf.get(priceRule.field)!.c)}列「{colOf.get(priceRule.field)!.label || priceRule.field}」</b>（{priceRule.field}）に書きます。合っていますか？
                </span>
                <ConfirmPriceButton done={st.price_ok_fp === t.info.fp} />
              </div>
            )}
            <div className="max-h-[32rem] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-white text-left text-stone-600">
                  <tr className="border-b border-stone-300">
                    <th className="py-1.5 pr-2 font-medium">列</th>
                    <th className="py-1.5 font-medium">種類・対象・書き込む値</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => {
                    const c = colOf.get(r.field)!;
                    return (
                      <tr key={r.field} className="border-b border-stone-100 align-top">
                        <td className="max-w-72 py-1.5 pr-2">
                          <span className="font-mono text-stone-500">{colName(c.c)}</span> {c.label || r.field}
                          {c.req === "R" && (
                            <span className="ml-1">
                              <Tag tone="red">必須</Tag>
                            </span>
                          )}
                          <span className="block break-all font-mono text-[10px] text-stone-400">{r.field}</span>
                        </td>
                        <td className="py-1.5">
                          <RuleRow field={r.field} tpl={r.tpl} kind={r.kind} scope={r.scope} />
                          <span className="text-[10px] text-stone-400">{KIND_LABEL[r.kind] ?? r.kind}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </Card>
      )}

      {t && plan && (
        <Card title="3 書き出す内容と確認" aside={`${plan.rows.length} 行（新規 ${plan.counts.create}・更新 ${plan.counts.update}・削除 ${plan.counts.del}、うち親 ${plan.counts.parent}）`}>
          <div className="flex flex-col gap-4 px-5 py-4 text-sm">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {(Object.entries(PRESET_LIST) as [Preset, { label: string; hint: string }][]).map(([k, p]) => (
                <Link key={k} href={link({ preset: k })} className={`rounded-md border px-3 py-2 ${k === preset ? "border-blue-800 bg-blue-50" : "border-stone-300 bg-white hover:border-blue-700"}`}>
                  <span className="font-medium">{p.label}</span>
                  <span className="block text-xs text-stone-600">{p.hint}</span>
                </Link>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-stone-600">シリーズ：</span>
              {allSeries.map((x) => {
                const on = picked.includes(x.id);
                const next = on ? picked.filter((i) => i !== x.id) : [...picked, x.id];
                return (
                  <Link key={x.id} href={link({ s: next.join(",") || "0" })} className={`rounded-full border px-2.5 py-0.5 ${on ? "border-blue-800 bg-blue-800 text-white" : "border-stone-300 bg-white"}`}>
                    {x.name}
                  </Link>
                );
              })}
              <Link href={link({ changed: changed ? null : "1" })} className={`ml-3 rounded-full border px-2.5 py-0.5 ${changed ? "border-blue-800 bg-blue-800 text-white" : "border-stone-300 bg-white"}`}>
                登録済みは前回から変わったものだけ
              </Link>
              <Link href={link({ del: del ? null : "1" })} className={`rounded-full border px-2.5 py-0.5 ${del ? "border-blue-800 bg-blue-800 text-white" : "border-stone-300 bg-white"}`}>
                出品しないにした登録済みを「削除」で出す
              </Link>
            </div>
            {plan.rows.length === 0 && <p className="text-stone-600">この条件で書き出す行はありません。</p>}
            {plan.blocks.length > 0 && (
              <div className="rounded-md border border-[#f0b8b1] bg-[#fbe1de] px-4 py-3 text-[#8a1c12]">
                <p className="font-medium">書き出しを止めています</p>
                <ul className="mt-1 list-disc pl-5 text-xs leading-5">
                  {plan.blocks.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
            {plan.bad.length > 0 && (
              <ul className="text-xs leading-5">
                {plan.bad.slice(0, 30).map((b) => (
                  <li key={b.sku + b.label}>
                    <Link href={`/listing/series/${b.seriesId}`} className="font-mono text-blue-800 hover:underline">
                      {b.sku || "（SKU なし）"}
                    </Link>{" "}
                    <span className="text-stone-500">{b.label}</span>：<span className="text-[#8a1c12]">{b.errs.join("／")}</span>
                  </li>
                ))}
              </ul>
            )}
            {plan.warns.map((w) => (
              <p key={w} className="rounded-md bg-[#fdf3e9] px-4 py-2 text-xs text-[#7a2e05]">
                {w}
              </p>
            ))}
            {plan.priced.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="font-bold">売価の確認（{plan.priced.length} 件・値動きの大きい順）</h3>
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-white text-left text-stone-600">
                      <tr className="border-b border-stone-300">
                        <th className="py-1 pr-2 font-medium">SKU</th>
                        <th className="py-1 pr-2 font-medium">構成</th>
                        <th className="py-1 pr-2 text-right font-medium">前回</th>
                        <th className="py-1 pr-2 text-right font-medium">今回</th>
                        <th className="py-1 pr-2 text-right font-medium">差</th>
                        <th className="py-1 text-right font-medium">利益率</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...plan.priced]
                        .map((x) => ({ ...x, d: x.prev && x.prev > 0 ? (x.price - x.prev) / x.prev : null }))
                        .sort((a, b) => Math.abs(b.d ?? 1e-6) - Math.abs(a.d ?? 1e-6))
                        .slice(0, 400)
                        .map((x) => (
                          <tr key={x.sku} className="border-b border-stone-100">
                            <td className="py-1 pr-2 font-mono">{x.sku}</td>
                            <td className="py-1 pr-2">{x.label}</td>
                            <td className="py-1 pr-2 text-right font-mono text-stone-500">{x.prev === null ? "初回" : yen(x.prev)}</td>
                            <td className="py-1 pr-2 text-right font-mono font-bold">{yen(x.price)}</td>
                            <td className="py-1 pr-2 text-right font-mono">{x.d === null ? "—" : `${x.d > 0 ? "+" : ""}${(x.d * 100).toFixed(1)}%`}</td>
                            <td className="py-1 text-right font-mono">{x.margin === null ? "—" : `${(x.margin * 100).toFixed(1)}%`}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <RunExport preset={preset} series={picked.join(",")} changed={changed} del={del} sig={plan.sig} priced={plan.priced.length} ready={plan.rows.length > 0 && plan.blocks.length === 0} />
          </div>
        </Card>
      )}

      <Card title="書き出しの記録" aside="直近 30 回">
        {history.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだ書き出していません。</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {history.map((h) => (
                <tr key={h.id} className="border-b border-stone-100 last:border-0">
                  <td className="whitespace-nowrap px-5 py-2 text-xs text-stone-600">{h.exported_at.toLocaleString("ja-JP")}</td>
                  <td className="py-2 pr-3">{PRESET_LIST[h.preset]?.label ?? h.preset}</td>
                  <td className="py-2 pr-3 text-right font-mono text-xs">
                    {h.row_count} 行（売価 {h.priced}）
                  </td>
                  <td className="py-2 pr-3 text-xs text-stone-600">{h.by}</td>
                  <td className="py-2 pr-3">
                    <a href={`/listing/exports/${h.id}`} className="font-mono text-xs text-blue-800 hover:underline">
                      {h.file_name}
                    </a>
                  </td>
                  <td className="py-2 pr-5 text-right">{h.undone_at ? <span className="text-xs text-stone-500">取り消し済み</span> : h.has_create ? <UndoButton id={h.id} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
