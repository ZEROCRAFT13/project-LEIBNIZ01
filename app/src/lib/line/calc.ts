// LINE 公式アカウント（Messaging API）：届いた知らせの確かめと読み取り（DB・通信なし）。
//   ・本文・ユーザー ID は個人情報。ログやエラーの文に出さない
import { createHmac, timingSafeEqual } from "node:crypto";

export type LineConfig = { secret: string; token: string };

/** チャネルシークレットと、長期のチャネルアクセストークン（Secret Manager）。両方そろっていなければ null（LINE は動かさない） */
export function lineConfigFromEnv(env: Record<string, string | undefined> = process.env): LineConfig | null {
  const secret = env.LINE_CHANNEL_SECRET?.trim() ?? "";
  const token = env.LINE_CHANNEL_TOKEN?.trim() ?? "";
  return /^[0-9a-f]{32}$/.test(secret) && /^[A-Za-z0-9+/=_.-]{40,1000}$/.test(token) ? { secret, token } : null;
}

/** x-line-signature：本文（届いたままのバイト列）の HMAC-SHA256。合わなければ LINE からの知らせではない */
export function lineSignatureOk(secret: string, body: Buffer, signature: string | null): boolean {
  if (!signature) return false;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(signature, "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

const USER_ID = /^U[0-9a-f]{32}$/;
const MESSAGE_ID = /^\d{1,32}$/;

export type LineEvent =
  | { kind: "message"; userId: string; messageId: string; text: string; at: Date; replyToken: string | null }
  | { kind: "unsend"; userId: string; messageId: string };

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (typeof v === "object" && v !== null ? (v as Raw) : {});

/** 文字でないものは、何が届いたかだけを残す（中身は LINE の画面で見る） */
const NOT_TEXT: Record<string, string> = {
  image: "（写真が届きました。LINE 公式アカウントの画面で見てください）",
  video: "（動画が届きました。LINE 公式アカウントの画面で見てください）",
  audio: "（音声が届きました。LINE 公式アカウントの画面で聞いてください）",
  file: "（ファイルが届きました。LINE 公式アカウントの画面で見てください）",
  location: "（位置情報が届きました。LINE 公式アカウントの画面で見てください）",
  sticker: "（スタンプ）",
};

export const LINE_IN_MAX_CHARS = 10_000;
/** 1通の文字の上限（LINE の決まり） */
export const LINE_OUT_MAX_CHARS = 5000;

/**
 * 1対1のトークのメッセージと、その送信の取り消しだけを読む。グループ・友だち追加・ブロックなどは読まない。
 * 形がおかしいものは飛ばす（JSON として読めなければ null）
 */
export function parseLineEvents(body: string): LineEvent[] | null {
  let root: Raw;
  try {
    root = obj(JSON.parse(body));
  } catch {
    return null;
  }
  if (!Array.isArray(root.events)) return null;
  const out: LineEvent[] = [];
  for (const raw of root.events) {
    const e = obj(raw);
    const source = obj(e.source);
    if (source.type !== "user" || typeof source.userId !== "string" || !USER_ID.test(source.userId)) continue;
    const userId = source.userId;
    if (e.type === "unsend") {
      const id = obj(e.unsend).messageId;
      if (typeof id === "string" && MESSAGE_ID.test(id)) out.push({ kind: "unsend", userId, messageId: id });
      continue;
    }
    const m = obj(e.message);
    if (e.type !== "message" || typeof m.id !== "string" || !MESSAGE_ID.test(m.id)) continue;
    const text = m.type === "text" ? (typeof m.text === "string" ? m.text.replace(/\u0000/g, "").slice(0, LINE_IN_MAX_CHARS) : "") : (NOT_TEXT[String(m.type)] ?? "（LINE の画面でしか見られないメッセージが届きました）");
    const at = typeof e.timestamp === "number" && e.timestamp > 0 && e.timestamp < 8.64e15 ? new Date(e.timestamp) : new Date();
    // 送り直された知らせ・応答を止めているあいだ（standby）の知らせには、自動で返さない
    const canReply = e.mode === "active" && obj(e.deliveryContext).isRedelivery !== true && typeof e.replyToken === "string" && /^[\w-]{8,200}$/.test(e.replyToken);
    out.push({ kind: "message", userId, messageId: m.id, text: text || "（空のメッセージ）", at, replyToken: canReply ? (e.replyToken as string) : null });
  }
  return out;
}

/** 相手（pii に暗号化して置く形）：「表示名 <ユーザーID>」 */
export const lineCounterpart = (name: string | null, userId: string): string => (name ? `${name} <${userId}>` : `<${userId}>`);

/** 相手の形から、送り先のユーザー ID を取り出す */
export function lineUserIdOf(counterpart: string | null): string | null {
  return /<(U[0-9a-f]{32})>$/.exec(counterpart ?? "")?.[1] ?? null;
}
