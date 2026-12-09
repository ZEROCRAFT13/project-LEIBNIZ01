import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ExpenseForm, MatchButton } from "@/components/statements/match-buttons";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { yen, ymd, ymdHm } from "@/lib/format";
import { label, paidSourceLabel, purchaseStatusLabel } from "@/lib/labels";
import { getPurchase } from "@/lib/purchasing";
import { merchantPart } from "@/lib/expense-calc";
import { listExpenseCategories } from "@/lib/expenses";
import { getStatementLine, statementCandidates } from "@/lib/statement-matching";

export const metadata: Metadata = { title: "明細 | ZERO-BIT" };

export default function StatementPage({ params }: PageProps<"/finance/statements/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/finance/statements" className="text-sm text-blue-800 hover:underline">
        ← 口座・カードの明細
      </Link>
      <Suspense fallback={<Loading />}>
        <Statement params={params} />
      </Suspense>
    </main>
  );
}

async function Statement({ params }: { params: PageProps<"/finance/statements/[id]">["params"] }) {
  const { id } = await params;
  await requireFinance(`/finance/statements/${encodeURIComponent(id)}`);
  const line = /^\d{1,15}$/.test(id) ? await getStatementLine(Number(id)) : null;
  if (!line) notFound();
  const [purchase, found, categories] = await Promise.all([
    line.purchaseId ? getPurchase(line.purchaseId) : Promise.resolve(null),
    statementCandidates(line),
    listExpenseCategories(),
  ]);

  return (
    <>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-2xl font-bold">{yen(line.amount)}</h1>
          {line.entrySide === "income" && <Tag tone="green">入金・返金</Tag>}
          {line.matchStatus === "matched" ? (
            <Tag tone="green">照合済み</Tag>
          ) : line.matchStatus === "ignored" ? (
            <Tag tone="gray">対象外</Tag>
          ) : line.matchStatus === "expense" ? (
            <Tag tone="blue">経費（{line.expenseCategory}）</Tag>
          ) : (
            <Tag tone="amber">未照合</Tag>
          )}
        </div>
        <p className="text-stone-700">
          {ymd(line.txnDate)}　{line.account}　<span className="font-medium">{line.description || "（摘要なし）"}</span>
        </p>
        {line.matchedAt && (
          <p className="text-sm text-stone-600">
            {line.matchedBy === "system" ? "自動で" : "人が"}
            {line.matchStatus === "ignored"
              ? "対象外にしました"
              : line.matchStatus === "expense"
                ? line.matchedBy === "system"
                  ? "経費のルールで区分を付けました"
                  : "経費の区分を付けました"
                : "照合しました"}
            （{ymdHm(line.matchedAt)}）
          </p>
        )}
      </header>

      {line.matchStatus === "matched" && purchase && (
        <Card
          title={`${purchase.supplier}${purchase.orderNo ? `（${purchase.orderNo}）` : ""}`}
          aside={
            <Link href={`/purchases/${purchase.id}`} className="text-blue-800 underline">
              仕入れを開く
            </Link>
          }
        >
          <div className="flex flex-col gap-3 px-5 py-4">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span>注文日 {ymd(purchase.orderedOn)}</span>
              <span className="font-mono">合計 {yen(purchase.total)}</span>
              <Tag tone={purchase.status === "received" ? "green" : "blue"}>{label(purchaseStatusLabel, purchase.status)}</Tag>
              <Tag tone={purchase.paidOn ? "green" : "amber"}>
                {purchase.paidOn ? `支払い済み（${label(paidSourceLabel, purchase.paidSource ?? "")}）` : "未払い"}
              </Tag>
            </p>
            <table className="w-full text-sm">
              <thead className="text-left text-stone-600">
                <tr>
                  <th className="py-1 font-medium">何を買ったか</th>
                  <th className="py-1 text-right font-medium">単価</th>
                  <th className="py-1 text-right font-medium">数</th>
                  <th className="py-1 text-right font-medium">在庫反映</th>
                </tr>
              </thead>
              <tbody>
                {purchase.lines.map((l) => (
                  <tr key={l.id} className="border-t border-stone-100">
                    <td className="py-1">{l.model ? `${l.model.name}（${l.model.modelNo}）` : l.description}</td>
                    <td className="py-1 text-right font-mono">{yen(l.unitPrice)}</td>
                    <td className="py-1 text-right font-mono">{l.qty}</td>
                    <td className="py-1 text-right font-mono">{l.model ? `${l.items.length}/${l.qty - l.closedQty}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <MatchButton lineId={line.id} op="unmatch" tone="plain">
              照合を取り消す
            </MatchButton>
          </div>
        </Card>
      )}

      {line.matchStatus === "unmatched" && (
        <Card title="どの仕入れの支払いか（または経費か）">
          <div className="flex flex-col gap-3 px-5 py-4">
            {line.entrySide === "income" ? (
              <p className="text-sm text-stone-700">返金・入金の明細は、仕入れの支払いとしては結びません。freee で処理するなら「対象外」にしてください。</p>
            ) : found.candidates.length === 0 ? (
              <p className="text-sm text-stone-700">
                候補がありません（注文日から14日以内で、まだ照合していない額に合う仕入れがない）。
                {!found.suppliersKnown && "仕入先の設定で「明細に出る名前」を登録すると、見つけやすくなります。"}
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-stone-100 rounded-md border border-stone-200">
                {found.candidates.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
                    <Link href={`/purchases/${c.id}`} className="font-medium text-blue-800 underline">
                      {c.supplier}
                      {c.orderNo ? `（${c.orderNo}）` : ""}
                    </Link>
                    <span className="text-sm">注文日 {ymd(c.orderedOn)}</span>
                    <span className="font-mono text-sm">
                      合計 {yen(c.total)}
                      {c.remaining !== c.total && `（未照合 ${yen(c.remaining)}）`}
                    </span>
                    {c.exact ? <Tag tone="green">額がぴったり</Tag> : <Tag tone="amber">一部（発送ごとの請求？）</Tag>}
                    <span className="ml-auto">
                      <MatchButton lineId={line.id} op="match" purchaseId={c.id}>
                        この仕入れと結ぶ
                      </MatchButton>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {line.entrySide === "expense" && (
              <div className="border-t border-stone-100 pt-3">
                <p className="mb-2 text-sm text-stone-600">
                  仕入れでない事業の支払い（月額サービス・送料・消耗品など）は、経費の区分を付けます。売上サマリーの「事業全体」に入ります。
                </p>
                <ExpenseForm
                  lineId={line.id}
                  categories={categories.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }))}
                  suggestedPattern={merchantPart(line.description)}
                />
              </div>
            )}
            <div className="border-t border-stone-100 pt-3">
              <p className="mb-2 text-sm text-stone-600">仕入れでも経費でもない明細（口座の間の移しかえ・事業に関係ない支払い・返金など）は対象外にします。</p>
              <MatchButton lineId={line.id} op="ignore" tone="plain">
                対象外にする
              </MatchButton>
            </div>
          </div>
        </Card>
      )}

      {(line.matchStatus === "ignored" || line.matchStatus === "expense") && (
        <Card>
          <div className="px-5 py-4">
            <MatchButton lineId={line.id} op="unmatch" tone="plain">
              {line.matchStatus === "ignored" ? "対象外をやめて未照合に戻す" : "経費をやめて未照合に戻す"}
            </MatchButton>
          </div>
        </Card>
      )}
    </>
  );
}
