import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CategoryList, RuleList } from "@/components/expenses/expense-settings";
import { Card, Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { listExpenseCategories, loadExpenseRules } from "@/lib/expenses";
import { brandName } from "@/lib/brand";

export const metadata: Metadata = { title: "経費の区分とルール" };

export default function ExpenseSettingsPage() {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">経費の区分とルール</h1>
      <Suspense fallback={<Loading />}>
        <Settings />
      </Suspense>
    </main>
  );
}

async function Settings() {
  await requireFinance("/settings/expenses");
  const [categories, rules] = await Promise.all([listExpenseCategories(), loadExpenseRules()]);
  const active = categories.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }));
  return (
    <>
      <p className="text-sm text-stone-700">
        仕入れでない事業の支払い（月額サービス・送料・消耗品など）に区分を付けて、売上サマリーの「事業全体」で利益を見るための設定です（管理会計）。
        明細は「売上・入金」→「
        <Link href="/finance/statements?status=unmatched" className="text-blue-800 underline">
          口座・カードの明細
        </Link>
        」で区分を付けます。
      </p>
      <Card title="ルール" aside="摘要にこの名前があれば、自動でこの区分にする">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-700">
            全角・半角、大文字・小文字、空白の違いは気にしなくて大丈夫です。2つ以上当たれば、長い名前のルールを使います。仕入先の「明細に出る名前」が入っている明細には付けません（仕入れの支払いとして照合します）。
            銀行の振込・引き落としは、このルールに当たったものだけを {brandName()} に入れます。<strong>人の名前はルールにしないでください</strong>（振込の相手の名前を残さないため。個人への支払いは手で入れます）。
          </p>
          <RuleList rules={rules} categories={active} />
        </div>
      </Card>
      <Card title="区分">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-700">
            売上サマリーは税抜でそろえるので、「消費税を含む」区分は払った額 × 10/11 で数えます。税のかからない支払い（個人への外注費・保険料など）の区分は「消費税を含まない」に切り替えてください。
          </p>
          <CategoryList categories={categories} />
        </div>
      </Card>
    </>
  );
}
