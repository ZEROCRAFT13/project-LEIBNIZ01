import type { Metadata } from "next";

import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { importNeedsConfirm } from "@/lib/listing/edit";
import { getLedgerSummary } from "@/lib/listing/ledger";
import { ImportLedgerForm } from "../forms";

export const metadata: Metadata = { title: "取り込み | 出品台帳" };

export default function Page() {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">取り込み</h1>
      <Suspense fallback={<Loading />}>
        <Body />
      </Suspense>
    </main>
  );
}

async function Body() {
  await requireManager("/listing");
  const [{ lastImport, series, categories }, needConfirm] = await Promise.all([getLedgerSummary(), importNeedsConfirm()]);
  const partCount = categories.reduce((t, k) => t + k.parts.length, 0);
  return (
    <>
      <Card title="台帳のバックアップを取り込む">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="leading-6 text-stone-700">
            前の「ゲーミングPC出品台帳」の「設定 → バックアップを保存（JSON）」で保存したファイルを選んでください。台帳はアプリで直すようになったので、取り込むのは移すときの最後の1回だけにしてください。
            パーツ（見込みの仕入単価）・シリーズ・子の構成・型・設定を取り込みます。取り込み直すと上書きします。
            在庫ファイルのテンプレートと台帳に読み込んだ写真は取り込みません（書き出し・画像の作成のところで読み込み直します）。
          </p>
          {lastImport && (
            <p className="text-xs text-stone-600">
              最後に取り込んだもの：{lastImport.fileName}（{ymdHm(lastImport.at)}、{lastImport.by}）
            </p>
          )}
          <ImportLedgerForm hasData={series.length > 0 || partCount > 0} needConfirm={needConfirm} />
        </div>
      </Card>

    </>
  );
}
