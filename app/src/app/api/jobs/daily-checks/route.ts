import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { todayJst } from "@/lib/format";
import { checkOverduePurchases } from "@/lib/purchase-overdue";

// 毎日1回の見回り（Cloud Scheduler から呼ぶ）。今は、在庫反映が遅れている仕入れを ToDo で知らせるだけ。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const purchases = await checkOverduePurchases(todayJst());
  return Response.json({ ok: true, purchases });
}
