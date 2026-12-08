import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { getGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails } from "@/lib/gmail/import";

// 仕入れ用のアドレスの注文確認メールを読んで、仕入れの下書きを作る（Cloud Scheduler から10分ごと）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ（本文は返さない）。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = gmailConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "Gmail の鍵がない環境" });
  if (!(await getGmailConnection())) return Response.json({ ok: true, connected: false });
  const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3);
  return Response.json(r.ok ? { ok: true, connected: true, summary: r.summary } : { ok: false, connected: true }, { status: r.ok ? 200 : 502 });
}
