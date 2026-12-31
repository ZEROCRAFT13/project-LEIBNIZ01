import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { todayJst } from "@/lib/format";
import { checkStaleSpares } from "@/lib/internal-parts";
import { closeStaleMismatchTodos } from "@/lib/purchase-mismatch";
import { checkOverduePurchases } from "@/lib/purchase-overdue";
import { checkUnmatchedStatements } from "@/lib/statement-matching";
import { autoClosePreviousMonth } from "@/lib/inventory";
import { checkStalledRepairs } from "@/lib/repairs";
import { eraseExpiredCustomers } from "@/lib/pii/customer-erase";

// 毎日1回の見回り（Cloud Scheduler から呼ぶ）。在庫反映が遅れている仕入れと、3日以上照合していない明細を ToDo で知らせ、
// 月の初めに前の月の在庫の評価を締める。予備のまま長く動いていない自社用の部品も ToDo で知らせる。
// 合計がちがう仕入れの ToDo のうち、取消などで要らなくなったものを閉じる。
// 製品登録とお問い合わせで預かった個人情報のうち、保管期間が過ぎたものを消す。
// 到着や返事を長く待っている修理を ToDo で知らせる。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const purchases = await checkOverduePurchases(todayJst());
  const mismatchTodosClosed = await closeStaleMismatchTodos();
  const unmatchedStatements = await checkUnmatchedStatements();
  const inventoryClosed = await autoClosePreviousMonth(todayJst());
  const staleSpares = await checkStaleSpares();
  const customersErased = await eraseExpiredCustomers(todayJst());
  const stalledRepairs = await checkStalledRepairs();
  return Response.json({ ok: true, purchases, mismatchTodosClosed, unmatchedStatements, inventoryClosed, staleSpares, customersErased, stalledRepairs });
}
