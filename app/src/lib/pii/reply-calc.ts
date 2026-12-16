// 受信箱（F2）の返信メールを組み立てる。DB・通信を使わないので、そのままテストできる。
//   ・件名・本文・相手は個人情報。ログやエラーの文に出さない
//   ・件名や相手のメールから来た値（Message-ID など）は、改行を入れさせない（ヘッダーの差し込みを防ぐ）
import { parseAddressList, type MailAddress } from "@/lib/pii/inbox-calc";

export const REPLY_MAX_CHARS = 10_000;

/** 返信の本文を整える（改行を LF にそろえ、行末の空白と前後の空行を取る）。空や長すぎるものは null */
export function normalizeReplyBody(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const t = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t　]+$/, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
  return t.length >= 1 && t.length <= REPLY_MAX_CHARS ? t : null;
}

/** 返信の件名：「Re: 」を1つだけ付ける */
export function replySubject(subject: string): string {
  const s = oneLine(subject);
  if (!s) return "Re: お問い合わせ";
  return /^(re|ｒｅ)\s*[:：]/i.test(s) ? s : `Re: ${s}`;
}

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);

const MSG_ID = /^<[^<>\s"]{3,250}>$/;

/** 返信先：Reply-To があればそれ、なければ From。形のおかしいものは null */
export function replyTarget(h: { from: string; replyTo: string }): MailAddress | null {
  return parseAddressList(h.replyTo)[0] ?? parseAddressList(h.from)[0] ?? null;
}

/** 返信するメールの Message-ID と References から、新しいメールの In-Reply-To・References を作る（形の合うものだけ） */
export function threadHeaders(h: { messageId: string; references: string }): { inReplyTo: string | null; references: string | null } {
  const id = h.messageId.trim();
  const inReplyTo = MSG_ID.test(id) ? id : null;
  const refs = h.references
    .split(/\s+/)
    .filter((r) => MSG_ID.test(r))
    .slice(-10);
  if (inReplyTo && !refs.includes(inReplyTo)) refs.push(inReplyTo);
  return { inReplyTo, references: refs.length > 0 ? refs.join(" ") : null };
}

/** 送るメールの Message-ID（先に決めて残し、送れたか分からないときに Gmail で探す） */
export function newMessageId(domain: string, random: string, now: Date): string {
  const r = random.replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
  return `<zb.${now.getTime().toString(36)}.${r}@${domain.toLowerCase()}>`;
}

/** ヘッダーの日本語を RFC 2047（UTF-8 の base64）にする。英数字だけならそのまま。文字の途中では切らない */
export function encodeHeaderWord(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const chunks: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (Buffer.byteLength(cur + ch, "utf8") > 45) {
      chunks.push(cur);
      cur = "";
    }
    cur += ch;
  }
  if (cur) chunks.push(cur);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c, "utf8").toString("base64")}?=`).join("\r\n ");
}

const ADDRESS_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/** 返信メール（text/plain・UTF-8・base64）の中身。Gmail API の raw に入れる前の文字列（改行は CRLF） */
export function buildReplyMime(m: {
  from: string;
  to: string;
  subject: string;
  messageId: string;
  inReplyTo: string | null;
  references: string | null;
  date: Date;
  body: string;
}): string {
  if (!ADDRESS_RE.test(m.from) || !ADDRESS_RE.test(m.to)) throw new Error("メールアドレスの形がちがいます");
  if (!MSG_ID.test(m.messageId)) throw new Error("Message-ID の形がちがいます");
  const b64 = Buffer.from(m.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  const lines = [
    `From: ${m.from}`,
    `To: ${m.to}`,
    `Subject: ${encodeHeaderWord(oneLine(m.subject))}`,
    `Date: ${m.date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo && MSG_ID.test(m.inReplyTo) ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    ...(m.references ? [`References: ${m.references.split(/\s+/).filter((r) => MSG_ID.test(r)).join(" ")}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...(b64.match(/.{1,76}/g) ?? []),
    "",
  ];
  return lines.join("\r\n");
}

/** Gmail の「送信元」（sendAs）に、そのアドレスが使える形であるか */
export function canSendAs(body: unknown, address: string): boolean {
  const list = (body as { sendAs?: unknown } | null)?.sendAs;
  return (Array.isArray(list) ? list : []).some((x) => {
    const o = (x ?? {}) as { sendAsEmail?: unknown; isPrimary?: unknown; verificationStatus?: unknown };
    return (
      typeof o.sendAsEmail === "string" &&
      o.sendAsEmail.toLowerCase() === address.toLowerCase() &&
      (o.isPrimary === true || o.verificationStatus === undefined || o.verificationStatus === "accepted")
    );
  });
}

/** Gmail のメッセージ（format=metadata）のヘッダーを取り出す */
export function metadataHeaders(msg: unknown): { from: string; replyTo: string; messageId: string; references: string } {
  const hs = ((msg as { payload?: { headers?: unknown } } | null)?.payload?.headers ?? []) as { name?: unknown; value?: unknown }[];
  const get = (n: string) =>
    (Array.isArray(hs) ? hs : [])
      .filter((h) => typeof h?.name === "string" && h.name.toLowerCase() === n)
      .map((h) => (typeof h.value === "string" ? h.value : ""))
      .join(" ")
      .replace(/[\r\n]+/g, " ")
      .trim();
  return { from: get("from"), replyTo: get("reply-to"), messageId: get("message-id"), references: get("references") };
}

// ---------- 署名 ----------

export const SIGNATURE_MAX_CHARS = 500;

/** 署名を整える。空なら ""。長すぎる・Amazon 用に連絡先があるときは理由 */
export function checkSignature(text: unknown, channel: "gmail" | "amazon"): { ok: true; value: string } | { ok: false; message: string } {
  const t = typeof text === "string" ? (normalizeReplyBody(text) ?? "") : "";
  if (t.length > SIGNATURE_MAX_CHARS) return { ok: false, message: `署名は${SIGNATURE_MAX_CHARS}文字までです。` };
  if (channel === "amazon" && (/https?:\/\/|www\./i.test(t) || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t) || /\d{2,4}-\d{2,4}-\d{3,4}/.test(t)))
    return { ok: false, message: "Amazon 用の署名には、URL・メールアドレス・電話番号を書けません（Amazon の決まり）。" };
  return { ok: true, value: t };
}

/** 本文の最後に署名を付ける（もう付いていれば付けない） */
export function withSignature(body: string, signature: string): string {
  const sig = signature.trim();
  if (!sig) return body;
  const squash = (s: string) => s.replace(/\s+/g, "");
  if (squash(body).endsWith(squash(sig))) return body;
  return `${body.replace(/\s+$/, "")}\n\n${sig}`;
}
