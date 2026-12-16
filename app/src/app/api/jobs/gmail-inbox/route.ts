import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { getGmailConnection } from "@/lib/gmail/connection";
import { enqueueReplyDraftsAfterImport } from "@/lib/ai/gateway";
import { importInboxMails, inboxSetup } from "@/lib/pii/inbox-import";

// 問い合わせ用のアドレス（GMAIL_INBOX_TO）に届いたメールを受信箱に取り込む（Cloud Scheduler から5分ごと。仕様書 F2）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ（件名・相手・本文は返さない）。
// 新しく届いた会話には、ローカルLLMに返信の下書きを頼む。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const setup = inboxSetup();
  if (!setup.ok) return Response.json({ ok: true, connected: false, note: setup.note });
  if (!(await getGmailConnection())) return Response.json({ ok: true, connected: false });
  const r = await importInboxMails(setup.config, setup.addresses, { kind: "system" }, "scheduled", 3);
  if (!r.ok) return Response.json({ ok: false, connected: true }, { status: 502 });
  // 新しく届いた会話の返信の下書きを、ローカルLLMに頼む（下書きは返信の欄に入るだけ。送るのは人）
  const drafts = await enqueueReplyDraftsAfterImport(r.conversationIds).catch(() => 0);
  return Response.json({ ok: true, connected: true, summary: r.summary, drafts });
}
