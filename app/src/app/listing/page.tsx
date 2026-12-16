import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getLedgerSummary } from "@/lib/listing/ledger";
import { ImportLedgerForm } from "./forms";

export const metadata: Metadata = { title: "出品台帳 | ZERO-BIT" };

// 出品台帳（仕様書 F15）。いまは台帳のバックアップの取り込みと、中身の確認まで。
// 売価・タイトル・説明文・画像・在庫ファイルの書き出しは、このあと順に足す。

export default function ListingPage() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">出品台帳</h1>
      <Suspense fallback={<Loading />}>
        <Ledger />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

async function Ledger() {
  await requireManager("/listing");
  const { lastImport, series, categories } = await getLedgerSummary();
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
                            {p.name}
                            {!p.active && <span className="ml-1 text-xs">（台帳にない）</span>}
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
