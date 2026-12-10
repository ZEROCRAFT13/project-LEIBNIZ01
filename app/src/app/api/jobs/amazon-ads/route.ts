import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getAdsConnection } from "@/lib/amazon-ads/connection";
import { syncAds } from "@/lib/amazon-ads/sync";
import { todayJst } from "@/lib/format";

// Amazon 広告の実績を読み込む（Cloud Scheduler から数時間おき）。頼んだレポートを取り、なければ新しく頼む。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。読むだけで、広告の設定は変えない。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = adsConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "広告 API の鍵がない環境" });
  if (!(await getAdsConnection())) return Response.json({ ok: true, connected: false });
  const r = await syncAds(config, { kind: "system" }, "scheduled", todayJst());
  return Response.json(r.ok ? { ok: true, connected: true, summary: r.summary } : { ok: false, connected: true }, { status: r.ok ? 200 : 502 });
}
