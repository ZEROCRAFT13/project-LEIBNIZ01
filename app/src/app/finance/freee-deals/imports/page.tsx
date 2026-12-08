import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ImportSettingsForm, RegisterImportDealButton, ResolveDeal } from "@/components/freee/deal-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { IMPORT_KEYS, listImportDeals, listRegisteredImportDeals, loadSettingOptions } from "@/lib/freee/purchase-deals";
import { yen, ymd, ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "freee への記帳（前払いと輸入） | ZERO-BIT" };

export default function ImportDealsPage() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">freee への記帳（前払いと輸入）</h1>
        <div className="flex gap-2">
          <Link href="/finance/freee-deals" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            国内の仕入れ →
          </Link>
          <Link href="/imports" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            輸入の画面 →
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
  const viewer = await requireFinance("/finance/freee-deals/imports");
  const config = freeeConfigFromEnv();
  const [{ companyId, settings, rows }, registered] = await Promise.all([listImportDeals(), listRegisteredImportDeals()]);
  if (!config || companyId === null || !settings) {
    return <p className="text-stone-700">freee につないでいません（設定の「freee との接続」から）。</p>;
  }
  const options = await loadSettingOptions(config, viewer.user.id);
  const current: Record<string, number | null> = {
    goodsAccount: settings.import_goods_account?.value ?? null,
    goodsTax: settings.import_goods_tax_code?.value ?? null,
    vatAccount: settings.import_vat_account?.value ?? null,
    vatTax: settings.import_vat_tax_code?.value ?? null,
    prepaidWallet: settings.import_prepaid_wallet?.value ?? null,
    fromBank: settings.prepay_from_bank?.value ?? null,
  };
  const ready = rows.filter((r) => r.draft.state === "ready" && !r.pending);
  const others = rows.filter((r) => r.draft.state !== "ready" || r.pending);

  return (
    <>
      <Card title="輸入の勘定科目・税区分・口座">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm text-stone-700">
          <p>
            代行業者への前払いは、振り込んだ銀行口座から「前払いの口座」（freee のその他の決済口座）への口座振替として登録します。買い付けは、原価を確定したら、前払いの口座から払った支出として登録します（日付は買い付けの日、部門は製造）。商品代と諸費用は仕入高、輸入消費税は別の科目・税区分の行です。
          </p>
          <p>前払いの口座は、先に freee の「口座」で「その他の決済口座」として作ってください（例：イーウーパスポート前払い）。科目・税区分は税理士と確かめてください。</p>
          {settings.section_manufacturing === null && <p className="text-red-900">部門（製造）は「国内の仕入れ」の画面で選んでください。</p>}
          {options.ok ? (
            <ImportSettingsForm key={IMPORT_KEYS.map((k) => settings[k]?.value ?? "").join("-")} options={options.options} current={current} />
          ) : (
            <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-red-900">
              freee の選択肢を読めませんでした：{options.error}
            </p>
          )}
        </div>
      </Card>

      <Card title={`登録できる前払い・買い付け ${ready.length}件`} aside="古い順。前払いを先に登録してください">
        {ready.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">今、登録できるものはありません。</p>
        ) : (
          <ul>
            {ready.map((r) =>
              r.draft.state === "ready" ? (
                <li key={`${r.kind}-${r.id}`} className="flex flex-col gap-2 border-b border-stone-100 px-5 py-4 last:border-0">
                  <p className="flex flex-wrap items-center gap-x-4">
                    <span className="text-sm text-stone-700">{ymd(r.date)}</span>
                    <span className="font-medium">{r.title}</span>
                    <span className="ml-auto font-mono font-bold">{yen(r.draft.amount)}</span>
                  </p>
                  {"details" in r.draft.body && (
                    <table className="w-full text-sm">
                      <tbody>
                        {r.draft.body.details.map((x, i) => (
                          <tr key={i} className="border-t border-stone-100">
                            <td className="py-1">{x.description}</td>
                            <td className="py-1 text-right font-mono">{yen(x.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <div className="flex justify-end">
                    <RegisterImportDealButton kind={r.kind} id={r.id} />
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
              <li key={`${r.kind}-${r.id}`} className="flex flex-col gap-2 border-b border-stone-100 px-5 py-3 last:border-0">
                <p className="flex flex-wrap items-center gap-x-4">
                  <span className="text-sm text-stone-700">{ymd(r.date)}</span>
                  <span className="font-medium">{r.title}</span>
                  <span className="ml-auto font-mono font-bold">{yen(r.draft.amount)}</span>
                </p>
                {r.pending ? (
                  <>
                    <p className="text-sm text-red-900">送ったか分かりません。freee で日付と金額で探して確かめてください。</p>
                    <ResolveDeal rowId={r.pending.id} />
                  </>
                ) : (
                  r.draft.state !== "ready" && (
                    <p className="text-sm text-stone-700">
                      <Tag tone={r.draft.state === "review" ? "red" : "amber"}>{r.draft.state === "review" ? "要確認" : "原価の確定待ち"}</Tag> {r.draft.reason}
                    </p>
                  )
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="登録したもの" aside="新しい順、30件">
        {registered.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul>
            {registered.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 px-5 py-2 text-sm last:border-0">
                <span>{ymd(d.issueDate)}</span>
                <span>{d.title}</span>
                <span className="font-mono">{yen(d.amount)}</span>
                <Tag tone="green">{d.kind === "transfer" ? "口座振替" : "支出（前払いから）"}</Tag>
                <span className="font-mono text-stone-600">
                  freee の{d.kind === "transfer" ? "振替" : "取引"} {d.freeeDealId}
                </span>
                <span className="ml-auto text-stone-500">{ymdHm(d.registeredAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
