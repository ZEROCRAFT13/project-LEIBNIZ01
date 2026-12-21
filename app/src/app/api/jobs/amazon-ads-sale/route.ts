import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getAdsConnection } from "@/lib/amazon-ads/connection";
import { runAdsHourly } from "@/lib/amazon-ads/pacing";
import { saleTransitionDue } from "@/lib/amazon-ads/sale";
import { pushUrgentTasks } from "@/lib/push/push";

// セールの見張り（Cloud Scheduler から5分ごと。追加設計書 7章）。
//   ・セールの始まり・終わりの時刻を過ぎていたら、毎時を待たずに毎時の処理を動かす（承認したセールの倍率を掛ける・外す。CLAUDE.md ルール4の例外の範囲）
//   ・至急の ToDo（セール）を、受け取る端末に知らせる（題名だけ）
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  let ran = false;
  let ok = true;
  const config = adsConfigFromEnv();
  if (config && (await saleTransitionDue()) && (await getAdsConnection())) {
    const r = await runAdsHourly(config);
    ran = true;
    ok = r.ok;
  }
  const pushed = await pushUrgentTasks();
  return Response.json({ ok, ranHourly: ran, pushed }, { status: ok ? 200 : 502 });
}
