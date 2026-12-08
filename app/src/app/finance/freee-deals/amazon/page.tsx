import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AmazonSettingsForm, RegisterAmazonDealButton, ResolveDeal } from "@/components/freee/deal-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { AMAZON_KEYS, listAmazonDeals, listRegisteredAmazonDeals, loadSettingOptions, type AmazonDealRow } from "@/lib/freee/purchase-deals";
import { yen, ymd, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "freee への記帳（Amazon の入金） | ZERO-BIT" };

export default function AmazonDealsPage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">freee への記帳（Amazon の入金）</h1>
        <div className="flex gap-2">
          <Link href="/finance/freee-deals" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            国内の仕入れ →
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

const period = (r: Pick<AmazonDealRow, "periodStart" | "periodEnd">) => `${ymd(r.periodStart)}〜${r.periodEnd ? ymd(r.periodEnd) : "（締め前）"}`;

async function Deals() {
  const viewer = await requireFinance("/finance/freee-deals/amazon");
  const config = freeeConfigFromEnv();
  const [{ companyId, settings, rows }, registered] = await Promise.all([listAmazonDeals(), listRegisteredAmazonDeals()]);
  if (!config || companyId === null || !settings) {
    return <p className="text-stone-700">freee につないでいません（設定の「freee との接続」から）。</p>;
  }
  const options = await loadSettingOptions(config, viewer.user.id);
  const current: Record<string, number | null> = {
    salesAccount: settings.amazon_sales_account?.value ?? null,
    salesTax: settings.amazon_sales_tax_code?.value ?? null,
    feeAccount: settings.amazon_fee_account?.value ?? null,
    feeTax: settings.amazon_fee_tax_code?.value ?? null,
    adsAccount: settings.amazon_ads_account?.value ?? null,
    sectionSales: settings.section_sales?.value ?? null,
    sectionMarketing: settings.section_marketing?.value ?? null,
    depositWalletable: settings.amazon_deposit_walletable?.value ?? null,
  };
  const ready = rows.filter((r) => r.draft.state === "ready" && !r.pending);
  const others = rows.filter((r) => r.draft.state !== "ready" || r.pending);

  return (
    <>
      <Card title="Amazon の入金の勘定科目・税区分・部門">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-700">
            入金のまとまりが締まり、検算が合ったら、収入の取引として登録します。明細行は売上・割引・返金・Amazon 手数料・FBA 手数料・広告費で、費用はマイナスの行です。部門は販売、広告費はマーケティング。科目・税区分は税理士と確かめてください。
          </p>
          {options.ok ? (
            <AmazonSettingsForm key={AMAZON_KEYS.map((k) => settings[k]?.value ?? "").join("-")} options={options.options} current={current} />
          ) : (
            <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
              freee の選択肢を読めませんでした：{options.error}
            </p>
          )}
        </div>
      </Card>

      <Card title={`登録できる入金 ${ready.length}件`} aside="1件ずつ中身を確かめて押してください">
        {ready.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">今、登録できる入金はありません。</p>
        ) : (
          <ul>
            {ready.map((r) =>
              r.draft.state === "ready" ? (
                <li key={r.settlementRowId} className="flex flex-col gap-2 border-b border-stone-100 px-5 py-4 last:border-0">
                  <p className="flex flex-wrap items-center gap-x-4">
                    <span className="font-medium">{period(r)}</span>
                    <span className="font-mono text-sm text-stone-600">{r.settlementId}</span>
                    <span className="ml-auto font-mono font-bold">{yen(r.draft.amount)}</span>
                  </p>
                  <table className="w-full text-sm">
                    <tbody>
                      {r.draft.body.details.map((x, i) => (
                        <tr key={i} className="border-t border-stone-100">
                          <td className="py-1">{x.description}</td>
                          <td className={`py-1 text-right font-mono ${x.amount < 0 ? "text-red-800" : ""}`}>{yen(x.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-sm text-stone-600">
                      {r.draft.settled
                        ? `入金：${r.draft.body.payments?.map((p) => `${ymd(p.date)} ${yen(p.amount)}`).join("、")}`
                        : (r.draft.note ?? "未決済で登録します")}
                    </p>
                    <RegisterAmazonDealButton settlementRowId={r.settlementRowId} settled={r.draft.settled} />
                  </div>
                </li>
              ) : null,
            )}
          </ul>
        )}
      </Card>

      {others.length > 0 && (
        <Card title={`待っている・要確認 ${others.length}件`}>
          <ul>
            {others.map((r) => (
              <li key={r.settlementRowId} className="flex flex-col gap-2 border-b border-stone-100 px-5 py-3 last:border-0">
                <p className="flex flex-wrap items-center gap-x-4">
                  <span className="font-medium">{period(r)}</span>
                  <span className="font-mono text-sm text-stone-600">{r.settlementId}</span>
                  <span className="ml-auto font-mono font-bold">{yen(r.draft.amount)}</span>
                </p>
                {r.pending ? (
                  <>
                    <p className="text-sm text-red-900">送ったか分かりません。freee の取引の一覧で、日付と金額で探して確かめてください。</p>
                    <ResolveDeal rowId={r.pending.id} />
                  </>
                ) : (
                  r.draft.state !== "ready" && (
                    <p className="text-sm text-stone-700">
                      <Tag tone={r.draft.state === "review" ? "red" : "amber"}>{r.draft.state === "review" ? "要確認" : "締め待ち"}</Tag> {r.draft.reason}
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
                <span className="font-mono">{d.settlementId}</span>
                <span className="font-mono">{yen(d.amount)}</span>
                <Tag tone={d.settled ? "green" : "amber"}>{d.settled ? "入金済み" : "未決済"}</Tag>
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
