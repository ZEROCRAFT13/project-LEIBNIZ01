import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { listSkuProposals } from "@/lib/amazon/listing-skus";
import { listImportedListings } from "@/lib/amazon/listings-report";
import { requireManager } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { CreateSkusButton, ImportNowButton, RegisterRow, RegisterSuggestedButton } from "./forms";

export const metadata: Metadata = { title: "Amazon の出品" };

// Amazon の出品（出品詳細レポートから読み込んだセラー SKU と ASIN）。機種にひもづけると、在庫・広告・自社出荷で使える。
// 読み込みは毎日（毎時の FBA の取り込みのついで）。ひもづけは人が決める（プログラムは機種のコードから提案する）。

export default function ListingsPage() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">Amazon の出品</h1>
      <Suspense fallback={<Loading />}>
        <Listings />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

async function Listings() {
  await requireManager("/settings/listings");
  const [{ rows, skus, lastImport, pending }, proposals] = await Promise.all([listImportedListings(), listSkuProposals()]);
  const creatable = proposals.filter((p) => !p.similar).length;
  const open = rows.filter((r) => !r.registered && !r.gone);
  const ready = open.filter((r) => r.suggestion && !r.suggestion.conflict).length;
  const done = rows.filter((r) => r.registered && !r.gone);
  return (
    <>
      <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-stone-300 bg-white px-5 py-4 text-sm">
        <div className="flex flex-col gap-1 leading-7 text-stone-700">
          <span>
            Amazon の出品詳細レポートから、セラー SKU と ASIN を毎日読み込みます（毎時の FBA の取り込みのついで。読むだけ）。
            機種にひもづけると、在庫・広告・自社出荷で使えるようになります。ひもづけは、ここで決めます。
          </span>
          <span className="text-xs text-stone-600">
            最後に読み込んだ日時：{lastImport ? ymdHm(lastImport) : "まだ"}
            {pending && "（いま Amazon がレポートを作っています）"}
          </span>
        </div>
        <ImportNowButton />
      </section>

      <Card title="機種を作る案" aside={`${proposals.length}件`}>
        <div className="flex flex-col gap-3 px-5 py-4">
          {/* ボタンは案がなくなっても同じ場所に置く（作った結果のメッセージを消さないため） */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            {proposals.length === 0 ? (
              <p className="text-sm text-stone-600">ありません（販売中で、まだ機種にない出品から作ります）。</p>
            ) : (
              <p className="max-w-3xl text-sm leading-6 text-stone-700">
                販売中で、まだ機種にない出品から作る案です。商品名から CPU・GPU・メモリ・SSD・OS を読み、同じ構成の FBA と自社出荷は1つの機種にまとめます。
                型番は部品マスタに合うもの（CPU・GPU・OS）だけ入れます。ケース・電源などの枠と、残りの型番は機種の画面で足してください。自社出荷の作り置きの目標は 0 台で作ります。
              </p>
            )}
            <CreateSkusButton count={creatable} />
          </div>
          {proposals.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[60rem] text-sm">
                  <thead className="text-left text-stone-600">
                    <tr className="border-b border-stone-300">
                      <th className="py-1.5 pr-3 font-medium">機種コード・名前</th>
                      <th className="py-1.5 pr-3 font-medium">出品</th>
                      <th className="py-1.5 pr-3 font-medium">構成（読めた枠）</th>
                      <th className="py-1.5 pr-3 text-right font-medium">定価</th>
                      <th className="py-1.5 font-medium"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposals.map((p) => (
                      <tr key={p.key} className="border-b border-stone-100 align-top last:border-0">
                        <td className="max-w-80 py-2 pr-3">
                          <span className="font-mono text-xs">{p.code}</span>
                          {p.kind === "parts" && (
                            <span className="ml-2">
                              <Tag tone="gray">部品の出品</Tag>
                            </span>
                          )}
                          <br />
                          <span>{p.name}</span>
                          {p.notes.length > 0 && <span className="mt-1 block text-xs leading-5 text-stone-600">{p.notes.join("。")}</span>}
                          {p.similar && <span className="mt-1 block text-xs text-[#7a2e05]">似た機種 {p.similar} があります（まとめて作るときは作りません）</span>}
                        </td>
                        <td className="whitespace-nowrap py-2 pr-3 font-mono text-xs leading-5">
                          {p.fba && <span className="block">FBA {p.fba.sellerSku}</span>}
                          {p.fbm && <span className="block">FBM {p.fbm.sellerSku}</span>}
                        </td>
                        <td className="py-2 pr-3 text-xs leading-5">
                          {p.slots.length === 0
                            ? "—"
                            : p.slots.map((s) => (
                                <span key={s.slot} className="block">
                                  {s.slot}：{s.label}
                                  <span className={s.partModelIds.length > 0 ? "text-green-900" : "text-stone-500"}>
                                    {s.partModelIds.length > 0 ? `（型番 ${s.partModelIds.length}件）` : "（型番は後で）"}
                                  </span>
                                </span>
                              ))}
                        </td>
                        <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-xs">{yen(p.listPrice)}</td>
                        <td className="py-2">
                          <CreateSkusButton proposalKey={p.key} code={p.code} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Card>

      <Card title="まだ機種にひもづいていない出品" aside={`${open.length}件`}>
        <div className="flex flex-col gap-3 px-5 py-4">
          {open.length === 0 ? (
            <p className="text-sm text-stone-600">ありません。</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p className="text-sm leading-6 text-stone-700">
                  セラー SKU が機種のコードで始まっていれば、その機種を提案しています。親 ASIN（バリエーションのまとめ。価格も数もないもの）には広告を出せないので、ひもづけません。
                </p>
                <RegisterSuggestedButton count={ready} />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[56rem] text-sm">
                  <thead className="text-left text-stone-600">
                    <tr className="border-b border-stone-300">
                      <th className="py-1.5 pr-3 font-medium">セラー SKU</th>
                      <th className="py-1.5 pr-3 font-medium">ASIN</th>
                      <th className="py-1.5 pr-3 font-medium">商品名</th>
                      <th className="py-1.5 pr-3 font-medium">出荷</th>
                      <th className="py-1.5 pr-3 text-right font-medium">価格・数</th>
                      <th className="py-1.5 font-medium">ひもづける機種</th>
                    </tr>
                  </thead>
                  <tbody>
                    {open.map((r) => (
                      <tr key={r.sellerSku} className="border-b border-stone-100 align-top last:border-0">
                        <td className="py-2 pr-3 font-mono text-xs">{r.sellerSku}</td>
                        <td className="py-2 pr-3 font-mono text-xs">{r.asin ?? "—"}</td>
                        <td className="max-w-72 py-2 pr-3">
                          <span className="line-clamp-2">{r.itemName ?? "—"}</span>
                          {r.status && <span className="text-xs text-stone-500">{r.status}</span>}
                        </td>
                        <td className="py-2 pr-3">{r.fulfillment.toUpperCase()}</td>
                        <td className="whitespace-nowrap py-2 pr-3 text-right font-mono text-xs">
                          {yen(r.price)}
                          <br />
                          {r.quantity ?? "—"}
                        </td>
                        <td className="py-2">
                          {r.parent ? (
                            <Tag tone="gray">親 ASIN らしい（ひもづけない）</Tag>
                          ) : !r.asin ? (
                            <span className="text-xs text-stone-600">ASIN がありません</span>
                          ) : (
                            <div className="flex flex-col gap-1">
                              {r.suggestion && (
                                <span className={`text-xs ${r.suggestion.conflict ? "text-[#7a2e05]" : "text-green-900"}`}>
                                  提案：{r.suggestion.code}
                                  {r.suggestion.conflict && `（${r.suggestion.conflict}）`}
                                </span>
                              )}
                              <RegisterRow sellerSku={r.sellerSku} skus={skus} suggested={r.suggestion?.skuId ?? null} />
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Card>

      <Card title="ひもづいている出品" aside={`${done.length}件`}>
        <ul className="flex flex-col gap-1 px-5 py-4 text-sm">
          {done.length === 0 && <li className="text-stone-600">まだありません。</li>}
          {done.map((r) => (
            <li key={r.sellerSku} className="flex flex-wrap gap-x-3">
              <span className="font-mono text-xs">{r.sellerSku}</span>
              <span className="font-mono text-xs text-stone-600">{r.asin}</span>
              <span>{r.fulfillment.toUpperCase()}</span>
              <Link href={`/settings/skus/${r.registered!.skuId}`} className="text-blue-800 hover:underline">
                {r.registered!.code}
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
