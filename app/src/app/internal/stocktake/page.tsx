import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StocktakeButton, StocktakeScan } from "@/components/internal/stocktake-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { listStocktakes, stocktakeParts, type StocktakePart } from "@/lib/internal-stocktake";

export const metadata: Metadata = { title: "自社用の部品の棚卸 | ZERO-BIT" };

export default function StocktakePage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/internal" className="text-sm text-blue-800 hover:underline">
        ← 自社用の部品
      </Link>
      <h1 className="text-2xl font-bold">自社用の部品の棚卸</h1>
      <Suspense fallback={<Loading />}>
        <Stocktake />
      </Suspense>
    </main>
  );
}

function PartList({ parts, action }: { parts: StocktakePart[]; action: "check" | "lost" }) {
  return (
    <ul>
      {parts.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 py-2 text-sm last:border-0">
          <span className="min-w-40 text-stone-600">{p.where}</span>
          <span className="font-medium">{p.name}</span>
          <span className="font-mono text-stone-600">{p.serialNo ?? p.modelNo}</span>
          {!p.hasBarcode && <Tag>バーコードなし</Tag>}
          <span className="ml-auto flex gap-3">
            <Link href={`/internal/parts/${p.id}`} className="text-blue-800 underline">
              開く
            </Link>
            {action === "check" ? (
              <StocktakeButton op="check" id={p.id} tone="link">
                あった
              </StocktakeButton>
            ) : (
              <StocktakeButton op="lost" id={p.id} tone="link">
                紛失として廃棄にする
              </StocktakeButton>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

async function Stocktake() {
  await requireManager("/internal/stocktake");
  const history = await listStocktakes();
  const open = history.find((s) => s.closedAt === null) ?? null;
  const last = history.find((s) => s.closedAt !== null) ?? null;
  const parts = open ? await stocktakeParts(open.id) : last ? await stocktakeParts(last.id) : [];
  const notYet = parts.filter((p) => !p.scanned);

  return (
    <>
      <p className="text-sm text-stone-700">
        年に1回、自社用の部品（機器に付いているもの・予備）が本当にあるかを確かめます。部品のバーコードを読むか、バーコードのない部品は一覧で「あった」を押します。締めると、見つからなかった数が残ります。
      </p>

      {open ? (
        <>
          <Card title="読む" aside={`${ymdHm(open.startedAt)} に始めた・${parts.length - notYet.length} / ${parts.length} 個`}>
            <div className="px-5 py-4">
              <StocktakeScan />
            </div>
          </Card>
          <Card title={`まだ見つかっていない部品（${notYet.length}個）`}>
            <div className="px-5 py-2">
              {notYet.length === 0 ? <p className="py-2 text-sm text-green-800">すべて見つかりました。</p> : <PartList parts={notYet} action="check" />}
            </div>
          </Card>
          <Card title="締める">
            <div className="px-5 py-4">
              <StocktakeButton op="close" tone="primary" confirm={notYet.length > 0 ? `${notYet.length}個が見つからないまま締める` : undefined}>
                棚卸を締める
              </StocktakeButton>
            </div>
          </Card>
        </>
      ) : (
        <Card title="始める">
          <div className="px-5 py-4">
            <StocktakeButton op="start" tone="primary">
              棚卸を始める
            </StocktakeButton>
          </div>
        </Card>
      )}

      {!open && last && notYet.length > 0 && (
        <Card title={`前回の棚卸で見つからなかった部品（${notYet.length}個）`} aside="あとで見つかったら、何もしなくてかまいません">
          <div className="px-5 py-2">
            <PartList parts={notYet} action="lost" />
          </div>
        </Card>
      )}

      <Card title="これまでの棚卸">
        <div className="px-5 py-2">
          {history.length === 0 ? (
            <p className="py-2 text-sm text-stone-600">まだありません。</p>
          ) : (
            <ul>
              {history.map((s) => (
                <li key={s.id} className="flex flex-wrap gap-x-4 border-b border-stone-100 py-2 text-sm last:border-0">
                  <span>{ymdHm(s.startedAt)}</span>
                  {s.closedAt ? (
                    <span>
                      締め {ymdHm(s.closedAt)}・{s.expected}個のうち 見つかった {s.found}・見つからない {s.missing}
                    </span>
                  ) : (
                    <Tag tone="amber">途中</Tag>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </>
  );
}
