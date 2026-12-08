import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { freeeKeepalive } from "@/lib/freee/connection";
import { scheduledStatementSync } from "@/lib/freee/statements";
import { todayJst } from "@/lib/format";

// freee のトークンを毎日更新しておき（Cloud Scheduler から呼ぶ。90日使わないと切れるため）、
// つながっていれば口座・カードの明細も読む（仕様書 F8）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのはつながっているかどうかだけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = freeeConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "freee の鍵がない環境" });
  const r = await freeeKeepalive(config);
  if (!r.ok || !r.connected) return Response.json({ ok: r.ok, connected: r.connected }, { status: r.ok ? 200 : 502 });
  const s = await scheduledStatementSync(config, todayJst());
  return Response.json({ ok: s.ok, connected: true, statements: s.ok ? s.summary : null }, { status: s.ok ? 200 : 502 });
}
