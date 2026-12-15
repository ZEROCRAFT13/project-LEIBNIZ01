// 受信箱（F2）：問い合わせのメールを見分ける・読む。DB を使わないので、そのままテストできる。
//   ・ここで扱う件名・相手・本文は個人情報。ログやエラーの文に出さない。呼ぶ側（inbox-import.ts）が暗号化して pii に置く
//   ・取り込まない理由は決まった言葉だけ（core.inbox_mails.skip_reason）
import { normalizeMailText } from "@/lib/order-mail";

/** 問い合わせ用のアドレス（GMAIL_INBOX_TO。コンマか空白で区切る）。会社のドメインのものだけ。書き間違いがあれば null（読まない） */
export function inboxAddressesFromEnv(env: Record<string, string | undefined>, domain: string | null | undefined): string[] | null {
  const raw = env.GMAIL_INBOX_TO?.trim();
  const d = domain?.trim().toLowerCase();
  if (!raw || !d) return null;
  const list = [...new Set(raw.toLowerCase().split(/[\s,]+/).filter(Boolean))];
  if (list.length === 0 || list.length > 10) return null;
  if (!list.every((a) => /^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(a) && a.endsWith(`@${d}`))) return null;
  return list;
}

/** 新しいメールを探す条件：最近 days 日、送信・下書き・迷惑メール・ゴミ箱を除き、問い合わせ用のあて先に届いたものだけ */
export function inboxMailQuery(days: number, addresses: string[]): string {
  const to = addresses.map((a) => `to:${a}`).join(" ");
  return `newer_than:${days}d -in:sent -in:drafts -in:spam -in:trash {${to}}`;
}

/** RFC 2047 のエンコードされた語（=?UTF-8?B?…?= など）を文字にする。読めない文字コードは UTF-8 で読む */
export function decodeMimeWords(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)\s+(?==\?)/gi, "$1") // 続いたエンコード語のあいだの空白は消す
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, charset: string, enc: string, text: string) => {
      const bytes =
        enc.toLowerCase() === "b"
          ? Buffer.from(text, "base64")
          : Buffer.from(
              text.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (__, h: string) => String.fromCharCode(parseInt(h, 16))),
              "latin1",
            );
      const cs = charset.replace(/\*.*$/, "").toLowerCase();
      try {
        return new TextDecoder(cs, { fatal: false }).decode(bytes);
      } catch {
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      }
    });
}

export type MailAddress = { name: string; address: string };

const ADDRESS = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

/** あて先・差出人の欄を、名前とアドレスに分ける（コンマ区切り。引用符の中のコンマは区切りにしない） */
export function parseAddressList(header: string | null | undefined): MailAddress[] {
  if (!header) return [];
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (const ch of header) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "<" && !quoted) angle = true;
    else if (ch === ">" && !quoted) angle = false;
    if (ch === "," && !quoted && !angle) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const out: MailAddress[] = [];
  for (const p of parts) {
    const inAngle = /<([^>]+)>/.exec(p);
    const address = (inAngle ? inAngle[1] : p).trim();
    const m = ADDRESS.exec(address);
    if (!m) continue;
    const name = inAngle ? decodeMimeWords(p.slice(0, inAngle.index)).trim().replace(/^"(.*)"$/, "$1").trim() : "";
    out.push({ name, address: m[0].toLowerCase() });
  }
  return out;
}

export type InboxHeaders = {
  from: string;
  to: string;
  cc: string;
  deliveredTo: string;
  subject: string;
};

export type InboxChannel = "gmail" | "amazon";
export type SkipReason = "internal" | "shop" | "amazon_notice" | "auto_sender";
export type InboxClass =
  | { kind: "skip"; reason: SkipReason }
  | { kind: "import"; channel: InboxChannel; mailbox: string | null; from: MailAddress };

/** Amazon の購入者とのメッセージの中継アドレス（購入者のアドレスではない） */
const AMAZON_BUYER = /@marketplace\.amazon\.co\.jp$/;
/** Amazon からのお知らせ（注文・出品・アカウントの通知）。購入者のメッセージではない */
const AMAZON_NOTICE = /@([a-z0-9-]+\.)*amazon\.(co\.jp|com|jp)$/;
/** 仕入れ先のショップ（注文確認・発送の知らせ）。仕入れの読み込み（gmail/import.ts）が読む */
const SHOP_DOMAINS = /@([a-z0-9-]+\.)*(dospara\.co\.jp|joshin\.co\.jp|joshinweb\.jp|sofmap\.com|applied-net\.co\.jp|applied\.co\.jp)$/;
/** 返信を受けない自動送信のアドレス */
const AUTO_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?)([+._-].*)?@/;

/**
 * 取り込むか、取り込まないか。取り込むなら、Amazon のメッセージか Gmail の問い合わせかと、届いたアドレス。
 * 迷ったら取り込む（お客様の問い合わせを落とさない）。営業メールの除外は P2
 */
export function classifyInboxMail(h: InboxHeaders, inboxAddresses: string[], companyDomain: string): InboxClass {
  const from = parseAddressList(h.from)[0];
  if (!from) return { kind: "skip", reason: "auto_sender" };
  const addr = from.address;
  const delivered = [...parseAddressList(h.to), ...parseAddressList(h.cc), ...parseAddressList(h.deliveredTo)].map((a) => a.address);
  const mailbox = inboxAddresses.find((a) => delivered.includes(a)) ?? null;
  if (AMAZON_BUYER.test(addr)) return { kind: "import", channel: "amazon", mailbox, from };
  if (addr.endsWith(`@${companyDomain.toLowerCase()}`)) return { kind: "skip", reason: "internal" };
  if (AMAZON_NOTICE.test(addr)) return { kind: "skip", reason: "amazon_notice" };
  if (SHOP_DOMAINS.test(addr)) return { kind: "skip", reason: "shop" };
  if (AUTO_SENDER.test(addr)) return { kind: "skip", reason: "auto_sender" };
  return { kind: "import", channel: "gmail", mailbox, from };
}

/** 返信の期限：Amazon の購入者のメッセージは受け取ってから24時間（仕様書 F2）。Gmail は決めない */
export function replyDueAt(channel: InboxChannel, receivedAt: Date): Date | null {
  return channel === "amazon" ? new Date(receivedAt.getTime() + 24 * 60 * 60 * 1000) : null;
}

export type MailRefs = { mgmtNos: string[]; orderNos: string[] };

/** 件名と本文から、管理番号（ZB-年月-連番）と Amazon の注文番号（3-7-7 桁）を拾う。全角・ハイフンのゆれもそろえる */
export function findMailRefs(text: string): MailRefs {
  const t = normalizeMailText(text).replace(/[‐‑‒–—―−ー－]/g, "-");
  const mgmtNos = [...new Set([...t.matchAll(/\bZB-?(\d{4})-?(\d{4})\b/gi)].map((m) => `ZB-${m[1]}-${m[2]}`))];
  const orderNos = [...new Set([...t.matchAll(/(?<!\d)(\d{3})-(\d{7})-(\d{7})(?!\d)/g)].map((m) => `${m[1]}-${m[2]}-${m[3]}`))];
  return { mgmtNos: mgmtNos.slice(0, 10), orderNos: orderNos.slice(0, 10) };
}

/** 本文の長さの上限（暗号化して置く。巨大なメールで DB を膨らませない） */
export const MAX_BODY_CHARS = 100_000;

/**
 * 画面に出す本文：引用（「>」の行・「…wrote:」以下・元のメッセージ）と署名（「-- 」の行以下）を除く。
 * Amazon の通知メールは「メッセージ:」から「メッセージの終わり」までだけ。除きすぎて空になったら全文のまま
 */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^\s*-{3,}\s*メッセージ\s*[:：]\s*-{3,}\s*$/.test(l));
  let body = lines;
  if (start >= 0) {
    const end = lines.findIndex((l, i) => i > start && /^\s*-{3,}\s*メッセージの終わり\s*-{3,}\s*$/.test(l));
    body = lines.slice(start + 1, end > start ? end : undefined);
  }
  const out: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const l = body[i];
    if (l === "-- " || l === "--") break; // 署名
    if (/^\s*-{2,}\s*(Original Message|元のメッセージ|Forwarded message|転送されたメッセージ)\s*-{2,}\s*$/i.test(l)) break;
    if (/^On .+wrote:\s*$/.test(l)) break;
    if (/^\s*\d{4}(年|\/|-)\s*\d{1,2}(月|\/|-)\s*\d{1,2}.*(<[^>]+@[^>]+>|wrote|書きました)[:：]?\s*$/.test(l)) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  const s = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return s || text.trim();
}

/** 一覧の1行目に出す、本文の頭（改行は空白に） */
export function previewOf(text: string, max = 80): string {
  const s = stripQuoted(text).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export type ConversationStatus = "needs_reply" | "waiting_customer" | "closed" | "spam";
export type StatusView = { label: string; tone: "amber" | "red" | "gray" | "blue"; overdue: boolean };

/** 会話の状態の出し方。返信待ちで期限があれば、残り時間（切れていれば赤） */
export function statusView(status: ConversationStatus, replyDueAt: Date | null, now: Date): StatusView {
  if (status === "waiting_customer") return { label: "返信済み · お客様の返事待ち", tone: "gray", overdue: false };
  if (status === "closed") return { label: "対応済み", tone: "gray", overdue: false };
  if (status === "spam") return { label: "迷惑メール", tone: "gray", overdue: false };
  if (!replyDueAt) return { label: "要対応", tone: "amber", overdue: false };
  const ms = replyDueAt.getTime() - now.getTime();
  if (ms <= 0) return { label: "要対応 · 返信の期限切れ", tone: "red", overdue: true };
  const h = Math.floor(ms / 3_600_000);
  return { label: h >= 1 ? `要対応 · 期限まで${h}時間` : `要対応 · 期限まで${Math.max(1, Math.floor(ms / 60_000))}分`, tone: h < 6 ? "red" : "amber", overdue: false };
}

/** Gmail の画面でこのスレッドを開くリンク（受け取ったアカウントでログインしているとき） */
export function gmailThreadUrl(threadId: string): string | null {
  return /^[0-9a-f]{8,32}$/.test(threadId) ? `https://mail.google.com/mail/u/0/#all/${threadId}` : null;
}

/** 状態を変える操作（人が押す）。送信はしない */
export const STATUS_ACTIONS: Record<ConversationStatus, ConversationStatus[]> = {
  needs_reply: ["waiting_customer", "closed", "spam"],
  waiting_customer: ["needs_reply", "closed"],
  closed: ["needs_reply"],
  spam: ["needs_reply"],
};
