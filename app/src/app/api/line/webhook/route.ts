import { type NextRequest } from "next/server";
import { enqueueReplyDraftsAfterImport } from "@/lib/ai/gateway";
import { lineConfigFromEnv, lineSignatureOk, parseLineEvents } from "@/lib/line/calc";
import { inboxReady } from "@/lib/pii/inbox";
import { receiveLineEvents } from "@/lib/pii/line-inbox";

// LINE 公式アカウントからの知らせの受け口（仕様書 F2）。LINE の署名が合ったものだけを受信箱に入れる。
// 返すのは受けたかどうかだけ。途中で失敗したら 500 を返し、LINE に送り直してもらう（同じメッセージは二重に入らない）。

const MAX_BODY = 1_000_000;

export async function POST(request: NextRequest) {
  const config = lineConfigFromEnv();
  if (!config || !inboxReady()) return new Response("Not Found", { status: 404 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Payload Too Large", { status: 413 });
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY) return new Response("Payload Too Large", { status: 413 });
  if (!lineSignatureOk(config.secret, body, request.headers.get("x-line-signature"))) return new Response("Unauthorized", { status: 401 });
  const events = parseLineEvents(body.toString("utf8"));
  if (!events) return new Response("Bad Request", { status: 400 });
  try {
    const r = await receiveLineEvents(config, events);
    await enqueueReplyDraftsAfterImport(r.conversationIds).catch(() => 0);
  } catch {
    console.error("LINE の受け取りに失敗しました"); // 中身（個人情報）は出さない
    return new Response("Error", { status: 500 });
  }
  return Response.json({ ok: true });
}
