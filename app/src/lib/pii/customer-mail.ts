import "server-only";
import { randomBytes } from "node:crypto";
import type { Actor } from "@/lib/db";
import { getGmailAccess, getGmailConnection } from "@/lib/gmail/connection";
import { gmailGet, gmailSend, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { buildReplyMime, canSendAs, newMessageId } from "@/lib/pii/reply-calc";

// お客様への新しいメールを1通送る。呼んでよいのは、CLAUDE.md ルール4で許したものだけ：
//   ・お客様が自分で頼んだ確認コード（customer-login） ・人が「承認して送る」を押した返信のお知らせ（page-inquiry）
//   ・人が「確定」「発送した」「お知らせを出す」を押した、直販の注文のメール（order-mail）
//   ・人が「メールで知らせる」に印を付けて進めた、修理の状況のお知らせ（repair-notice）
// アドレスと本文は、ログ・エラーの文に出さない

export type MailDeps = { config: GmailConfig | null; inboxAddresses: string[] | null; f?: Fetch };

export async function mailToCustomer(actor: Actor, deps: MailDeps, to: string, mail: { subject: string; body: string }): Promise<boolean> {
  const { config, inboxAddresses } = deps;
  const f = deps.f ?? fetch;
  try {
    const conn = config && (await getGmailConnection());
    if (!config || !conn || !conn.canSend) return false;
    const from = inboxAddresses?.[0] ?? conn.email;
    const access = await getGmailAccess(config, actor, f);
    if (!access.ok) return false;
    if (!canSendAs(await gmailGet(access.accessToken, "/settings/sendAs", {}, f), from)) return false;
    const now = new Date();
    const raw = buildReplyMime({ from, to, ...mail, messageId: newMessageId(config.domain, randomBytes(12).toString("hex"), now), inReplyTo: null, references: null, date: now });
    return (await gmailSend(access.accessToken, raw, null, f)).sent;
  } catch {
    return false; // エラーの中身（アドレスが入るかもしれない）は出さない
  }
}
