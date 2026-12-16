import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getAdsConnection } from "@/lib/amazon-ads/connection";
import { runAdsHourly } from "@/lib/amazon-ads/pacing";

// 広告の毎時の処理（Cloud Scheduler から毎時）。予算の使い具合を読んで残し、代表が承認した自動運用のルールがあれば、
// その範囲で入札を変える（CLAUDE.md ルール4の例外。予算の額は変えない・1日の上限は超えない・変えたことは記録する）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = adsConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "広告 API の鍵がない環境" });
  if (!(await getAdsConnection())) return Response.json({ ok: true, connected: false });
  const r = await runAdsHourly(config);
  return Response.json({ ok: r.ok, connected: true, summary: r.summary }, { status: r.ok ? 200 : 502 });
}
