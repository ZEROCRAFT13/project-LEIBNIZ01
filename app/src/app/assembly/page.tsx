import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { UnitJump } from "@/components/assembly/unit-jump";
import { Card, Loading, Tag } from "@/components/ui";
import { listInProgress, listSkus } from "@/lib/assembly";
import { canInspect, requireAssembler } from "@/lib/auth/session";
import { startUnitAction } from "./actions";

export const metadata: Metadata = { title: "組立" };

export default function AssemblyHomePage() {
  return (
    <main className="flex w-full max-w-2xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">組立</h1>
      <Suspense fallback={<Loading />}>
        <AssemblyHome />
      </Suspense>
    </main>
  );
}

async function AssemblyHome() {
  const viewer = await requireAssembler("/assembly");
  const [inProgress, skus] = await Promise.all([listInProgress(), listSkus()]);

  return (
    <>
      <div className="flex items-center justify-between gap-3 rounded-lg bg-stone-900 px-4 py-3 text-white">
        <span>
          <span className="text-lg font-bold">{viewer.user.name}</span>
          <span className="text-sm text-stone-300"> さんが作業中</span>
        </span>
      </div>

      <Card>
        <div className="p-4">
          <UnitJump />
        </div>
      </Card>

      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {canInspect(viewer) && (
          <Link href="/inspection" className="font-bold text-blue-800 underline">
            検品する
          </Link>
        )}
        <Link href="/labels" className="text-blue-800 underline">
          管理番号シールを刷る（事務所の PC・PT-P700）
        </Link>
      </div>

      <Card title={`組立・梱包中 ${inProgress.length}`}>
        {inProgress.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">組立中の個体はありません。</p>
        ) : (
          <ul>
            {inProgress.map((u) => (
              <li key={u.mgmtNo} className="border-b border-stone-100 last:border-0">
                <Link
                  href={`/assembly/${u.mgmtNo}`}
                  className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-blue-50"
                >
                  <span className="font-mono text-lg font-medium">{u.mgmtNo}</span>
                  <span className="font-mono text-sm text-stone-600">{u.skuCode}</span>
                  {u.forOrder && <Tag tone="amber">注文の分</Tag>}
                  {u.kind === "parts" && <span className="rounded bg-green-100 px-1.5 text-xs text-green-900">梱包</span>}
                  <span className="ml-auto text-sm text-stone-700">
                    {u.filled} / {u.total} 点{u.assembledBy ? `・${u.assembledBy}` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="新しく組み立てる">
        <div className="flex flex-col gap-2 p-4">
          <p className="text-sm text-stone-600">
            機種を選ぶと管理番号が発行されます。発行された番号のシールを本体と箱に貼ってください。
          </p>
          {skus.filter((s) => s.kind === "pc").map((s) => (
            <form key={s.id} action={startUnitAction}>
              <input type="hidden" name="skuId" value={s.id} />
              <button
                type="submit"
                className="flex min-h-14 w-full flex-col items-start rounded-md border border-stone-300 bg-white px-4 py-2 text-left hover:border-blue-700"
              >
                <span className="font-mono font-medium">{s.code}</span>
                <span className="text-sm text-stone-600">{s.name}</span>
              </button>
            </form>
          ))}
        </div>
      </Card>

      {skus.some((s) => s.kind === "parts") && (
        <Card title="部品の出品を梱包する">
          <div className="flex flex-col gap-2 p-4">
            <p className="text-sm text-stone-600">
              Amazon で部品を単体・セットで売る出品です。選ぶと管理番号が発行されるので、入れる部品のバーコードを読んでから袋・箱に入れ、シールを貼ってください。検品はありません。
            </p>
            {skus.filter((s) => s.kind === "parts").map((s) => (
              <form key={s.id} action={startUnitAction}>
                <input type="hidden" name="skuId" value={s.id} />
                <button
                  type="submit"
                  className="flex min-h-14 w-full flex-col items-start rounded-md border border-green-300 bg-white px-4 py-2 text-left hover:border-green-700"
                >
                  <span className="font-mono font-medium">{s.code}</span>
                  <span className="text-sm text-stone-600">{s.name}</span>
                </button>
              </form>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
