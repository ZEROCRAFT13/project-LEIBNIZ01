import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DealSettingsForm, RegisterDealButton, ResolveDeal } from "@/components/freee/deal-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { listPurchaseDeals, listRegisteredDeals, loadSettingOptions, type DealRow } from "@/lib/freee/purchase-deals";
import { todayJst, yen, ymd, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "freee への記帳 | ZERO-BIT" };

export default function FreeeDealsPage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">freee への記帳（国内の仕入れ）</h1>
        <div className="flex gap-2">
          <Link href="/finance/freee-deals/amazon" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            Amazon の入金 →
          </Link>
          <Link href="/finance/freee-deals/imports" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            前払いと輸入 →
          </Link>
          <Link href="/finance" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            ← 売上・入金
          </Link>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <Deals />
      </Suspense>
    </main>
  );
}

async function Deals() {
  const viewer = await requireFinance("/finance/freee-deals");
  const config = freeeConfigFromEnv();
  const today = todayJst();
  const [{ companyId, settings, rows }, registered] = await Promise.all([listPurchaseDeals(today), listRegisteredDeals()]);
  if (!config || companyId === null || !settings) {
    return <p className="text-stone-700">freee につないでいません（設定の「freee との接続」から）。</p>;
  }
  const options = await loadSettingOptions(config, viewer.user.id);
  const ready = rows.filter((r) => r.draft.state === "ready" && !r.pending);
  const others = rows.filter((r) => r.draft.state !== "ready" || r.pending);

  return (
    <>
      <Card title="仕入れの勘定科目・税区分・部門">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-700">
            国内の仕入れは、取引の日付を発注日、科目を仕入高（送料などの諸掛を含む）、部門を製造にして登録します。明細行には何を買ったかを書きます。科目・税区分は税理士と確かめてください。
          </p>
          {options.ok ? (
            <DealSettingsForm
              // 保存のあとに選んだ値を出し直す（送信後に React がフォームを初めの値に戻すため、値が変わったら作り直す）
              key={[settings.purchase_account_item?.value, settings.purchase_tax_code?.value, settings.section_manufacturing?.value].join("-")}
              options={options.options}
              current={{
                accountItem: settings.purchase_account_item?.value ?? null,
                taxCode: settings.purchase_tax_code?.value ?? null,
                section: settings.section_manufacturing?.value ?? null,
              }}
            />
          ) : (
            <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
              freee の選択肢を読めませんでした：{options.error}
            </p>
          )}
        </div>
      </Card>

      <Card title={`登録できる仕入れ ${ready.length}件`} aside="古い順。1件ずつ中身を確かめて押してください">
        {ready.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">今、登録できる仕入れはありません。</p>
        ) : (
          <ul>
            {ready.map((r) => (
              <li key={r.purchaseId} className="border-b border-stone-100 px-5 py-4 last:border-0">
                <DealPreview row={r} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {others.length > 0 && (
        <Card title={`待っている・要確認 ${others.length}件`}>
          <ul>
            {others.map((r) => (
              <li key={r.purchaseId} className="flex flex-col gap-2 border-b border-stone-100 px-5 py-3 last:border-0">
                <Head row={r} />
                {r.pending ? (
                  <>
                    <p className="text-sm text-red-900">
                      送ったか分かりません（{r.pending.status === "sending" ? "送っている途中" : (r.pending.error ?? "通信の失敗")}）。freee の取引の一覧で、発注日と金額で探して確かめてください。
                    </p>
                    <ResolveDeal rowId={r.pending.id} />
                  </>
                ) : (
                  r.draft.state !== "ready" && (
                    <p className="text-sm text-stone-700">
                      <Tag tone={r.draft.state === "review" ? "red" : "amber"}>{r.draft.state === "review" ? "要確認" : "照合待ち"}</Tag> {r.draft.reason}
                    </p>
                  )
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="登録した取引" aside="新しい順、30件">
        {registered.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul>
            {registered.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 px-5 py-2 text-sm last:border-0">
                <span>{ymd(d.issueDate)}</span>
                <Link href={`/purchases/${d.purchaseId}`} className="text-blue-800 underline">
                  {d.supplier}
                  {d.orderNo ? `（${d.orderNo}）` : ""}
                </Link>
                <span className="font-mono">{yen(d.amount)}</span>
                <Tag tone={d.settled ? "green" : "amber"}>{d.settled ? "支払い済み" : "未決済"}</Tag>
                <a href={`https://secure.freee.co.jp/deals#deal_id=${d.freeeDealId}`} target="_blank" rel="noopener" className="text-blue-800 underline">
                  freee の取引 {d.freeeDealId}
                </a>
                <span className="ml-auto text-stone-500">{ymdHm(d.registeredAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Head({ row }: { row: DealRow }) {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="text-sm text-stone-700">{ymd(row.orderedOn)}</span>
      <Link href={`/purchases/${row.purchaseId}`} className="font-medium text-blue-800 underline">
        {row.supplier}
        {row.orderNo ? `（${row.orderNo}）` : ""}
      </Link>
      <span className="ml-auto font-mono font-bold">{yen(row.draft.amount)}</span>
    </p>
  );
}

function DealPreview({ row }: { row: DealRow }) {
  if (row.draft.state !== "ready") return null;
  const d = row.draft;
  return (
    <div className="flex flex-col gap-2">
      <Head row={row} />
      <table className="w-full text-sm">
        <tbody>
          {d.body.details.map((x, i) => (
            <tr key={i} className="border-t border-stone-100">
              <td className="py-1">{x.description}</td>
              <td className="py-1 text-right font-mono">{yen(x.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm text-stone-600">
          {d.settled
            ? `支払い：${d.body.payments?.map((p) => `${ymd(p.date)} ${yen(p.amount)}`).join("、")}（照合した明細の口座から）`
            : "未決済で登録します（照合できたら freee で消し込みます）"}
        </p>
        <RegisterDealButton purchaseId={row.purchaseId} settled={d.settled} />
      </div>
    </div>
  );
}
