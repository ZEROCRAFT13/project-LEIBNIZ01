import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireAssembler } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { label, unitStatusLabel } from "@/lib/labels";
import { listLabelUnits } from "@/lib/label-print";

export const metadata: Metadata = { title: "管理番号シール" };

export default function LabelsPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">管理番号シール</h1>
      <p className="text-sm text-stone-600">
        組立で発行した管理番号のシールを、事務所のPC（PT-P700・24mm か 18mm のテープ）で刷ります。1台につき本体と箱の2枚がふつうです。
        本体のシールには、お客様が製品登録に使う製品シリアルが入ります。
      </p>
      <Suspense fallback={<Loading />}>
        <Units />
      </Suspense>
    </main>
  );
}

async function Units() {
  await requireAssembler("/labels");
  const units = await listLabelUnits();
  const notYet = units.filter((u) => !u.printedAt);
  const reprint = units.filter((u) => u.needsReprint);
  return (
    <form action="/labels/print" method="get" className="flex flex-col gap-4">
      {reprint.length > 0 && (
        <p className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
          手元の {reprint.length}台は、製品シリアルの入っていないシールのままです。出荷の前に選んで刷り直し、本体のシールを貼り替えてください。
        </p>
      )}
      <Card title={`まだ刷っていない ${notYet.length}台`} aside="ここ2週間に刷ったものも下に出ます">
        {units.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">刷るシールはありません。</p>
        ) : (
          <ul>
            {units.map((u) => (
              <li key={u.mgmtNo} className="border-b border-stone-100 last:border-0">
                <label className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-blue-50">
                  <input type="checkbox" name="u" value={u.mgmtNo} defaultChecked={!u.printedAt} className="h-5 w-5" />
                  <span className="font-mono text-lg font-medium">{u.mgmtNo}</span>
                  <span className="font-mono text-sm text-stone-600">{u.skuCode}</span>
                  <Tag>{label(unitStatusLabel, u.status)}</Tag>
                  {u.needsReprint && <Tag tone="amber">刷り直しが要る</Tag>}
                  <span className="ml-auto text-xs text-stone-500">
                    {u.printedAt ? `刷った ${ymdHm(u.printedAt)}` : `発行 ${ymdHm(u.createdAt)}`}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          刷るシール
          <select name="set" defaultValue="both" className="h-11 rounded-md border border-stone-400 bg-white px-3">
            <option value="both">本体と箱（2枚）</option>
            <option value="body">本体だけ（1枚）</option>
            <option value="box">箱だけ（1枚）</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          テープの幅
          <select name="tape" defaultValue="24" className="h-11 rounded-md border border-stone-400 bg-white px-3">
            <option value="24">24mm</option>
            <option value="18">18mm</option>
          </select>
        </label>
        <button type="submit" className="h-11 rounded-md bg-blue-800 px-5 font-bold text-white">
          選んだシールを印刷の画面で開く
        </button>
        <Link href="/assembly" className="text-sm text-blue-800 underline">
          組立へ
        </Link>
      </div>
    </form>
  );
}
