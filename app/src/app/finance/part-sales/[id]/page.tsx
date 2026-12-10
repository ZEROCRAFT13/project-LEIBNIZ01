import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DraftHeaderForm, ModelQtyForm, PaidForm, SaleButton, ScanForm } from "@/components/part-sales/part-sale-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { todayJst, yen, ymd, ymdHm } from "@/lib/format";
import { getPartSale, sellableModels } from "@/lib/part-sales";

export const metadata: Metadata = { title: "部品の販売 | ZERO-BIT" };

export default function PartSalePage({ params }: PageProps<"/finance/part-sales/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/finance/part-sales" className="text-sm text-blue-800 hover:underline">
        ← 部品の販売
      </Link>
      <Suspense fallback={<Loading />}>
        <PartSale params={params} />
      </Suspense>
    </main>
  );
}

async function PartSale({ params }: { params: PageProps<"/finance/part-sales/[id]">["params"] }) {
  const { id } = await params;
  await requireFinance(`/finance/part-sales/${encodeURIComponent(id)}`);
  const sale = /^\d{1,15}$/.test(id) ? await getPartSale(Number(id)) : null;
  if (!sale) notFound();
  const draft = sale.status === "draft";
  const models = draft ? await sellableModels() : [];
  const today = todayJst();
  const sums = draft ? sale.preview! : { subtotal: sale.subtotal!, tax: sale.tax!, total: sale.total! };
  const active = sale.items.filter((i) => !i.returned);

  return (
    <>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{sale.partner}</h1>
          {draft ? (
            <Tag tone="amber">下書き</Tag>
          ) : sale.status === "confirmed" ? (
            <Tag tone="blue">確定</Tag>
          ) : (
            <Tag tone="gray">取り消し</Tag>
          )}
          {sale.paidOn && <Tag tone="green">入金済み（{ymd(sale.paidOn)}）</Tag>}
        </div>
        <p className="text-stone-700">
          {ymd(sale.soldOn)}
          {sale.memo && `　${sale.memo}`}
          {sale.confirmedAt && `　確定 ${ymdHm(sale.confirmedAt)}`}
          {sale.cancelledAt && `　取り消し ${ymdHm(sale.cancelledAt)}`}
        </p>
      </header>

      {draft && (
        <Card title="部品を入れる" aside="入れた部品は在庫から外れます">
          <div className="flex flex-col gap-4 px-5 py-4">
            <ScanForm saleId={sale.id} />
            <ModelQtyForm saleId={sale.id} models={models} />
          </div>
        </Card>
      )}

      <Card title={`部品（${active.length}個）`} aside={draft ? "値段は今の原価（確定で固まります）" : "値段は確定したときの原価"}>
        <div className="flex flex-col gap-4 px-5 py-4">
          {sale.items.length === 0 ? (
            <p className="text-sm text-stone-600">まだ部品が入っていません。</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-300 text-left text-stone-600">
                  <th className="py-1 pr-3 font-medium">部品</th>
                  <th className="py-1 pr-3 font-medium">シリアル</th>
                  <th className="py-1 pr-3 text-right font-medium">値段（税抜）</th>
                  <th className="py-1 font-medium" />
                </tr>
              </thead>
              <tbody>
                {sale.items.map((i) => (
                  <tr key={i.id} className={`border-b border-stone-100 last:border-0 ${i.returned ? "text-stone-400 line-through" : ""}`}>
                    <td className="py-2 pr-3">
                      {i.name}（{i.modelNo}）
                    </td>
                    <td className="py-2 pr-3 font-mono">{i.serialNo ?? "—"}</td>
                    <td className="py-2 pr-3 text-right font-mono">{yen(i.price)}</td>
                    <td className="py-2 text-right">
                      {draft && (
                        <SaleButton saleId={sale.id} op="remove" extra={{ itemId: i.id }} tone="link">
                          外す
                        </SaleButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <dl className="ml-auto grid grid-cols-[auto_auto] gap-x-8 gap-y-1 text-sm tabular-nums">
            <dt>小計（税抜）</dt>
            <dd className="text-right font-mono">{yen(sums.subtotal)}</dd>
            <dt>消費税（10%）</dt>
            <dd className="text-right font-mono">{yen(sums.tax)}</dd>
            <dt>振込手数料</dt>
            <dd className="text-right font-mono">{yen(sale.fee)}</dd>
            <dt className="border-t border-stone-300 pt-1 font-bold">請求額</dt>
            <dd className="border-t border-stone-300 pt-1 text-right font-mono font-bold">{yen(sums.total)}</dd>
          </dl>
        </div>
      </Card>

      {draft && (
        <Card title="確定する">
          <div className="flex flex-col gap-4 px-5 py-4">
            <DraftHeaderForm saleId={sale.id} fee={sale.fee} memo={sale.memo} />
            <div className="flex flex-wrap items-start gap-4 border-t border-stone-100 pt-4">
              <SaleButton saleId={sale.id} op="confirm">
                この内容で確定する
              </SaleButton>
              <SaleButton saleId={sale.id} op="discard" tone="plain">
                下書きを捨てる（部品は在庫に戻す）
              </SaleButton>
            </div>
          </div>
        </Card>
      )}

      {sale.status === "confirmed" && (
        <Card title="書類" aside="納品書・請求書は印刷か PDF に保存">
          <div className="flex flex-wrap gap-2 px-5 py-4">
            <Link href={`/finance/part-sales/${sale.id}/print?doc=delivery`} className="flex h-11 items-center rounded-md border border-stone-400 px-4">
              納品書
            </Link>
            <Link href={`/finance/part-sales/${sale.id}/print?doc=invoice`} className="flex h-11 items-center rounded-md border border-stone-400 px-4">
              請求書
            </Link>
            <a href={`/finance/part-sales/${sale.id}/csv`} className="flex h-11 items-center rounded-md border border-stone-400 px-4">
              取引先に渡す CSV
            </a>
          </div>
        </Card>
      )}

      {sale.status === "confirmed" && (
        <Card title="入金">
          <div className="flex flex-col gap-4 px-5 py-4">
            {sale.paidOn ? (
              <SaleButton saleId={sale.id} op="unpaid" tone="plain">
                入金の記録を外す
              </SaleButton>
            ) : (
              <>
                <PaidForm saleId={sale.id} today={today} />
                <div className="border-t border-stone-100 pt-4">
                  <p className="mb-2 text-sm text-stone-600">まちがえたとき・返品されたときは、取り消すと部品が在庫に戻ります（入金前だけ）。</p>
                  <SaleButton saleId={sale.id} op="cancel" tone="plain">
                    取り消す
                  </SaleButton>
                </div>
              </>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
