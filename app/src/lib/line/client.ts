import "server-only";
import type { LineConfig } from "@/lib/line/calc";

// LINE Messaging API の呼び出し。ユーザー ID・本文・トークンは、エラーの文に入れない。

export type Fetch = typeof fetch;
const API = "https://api.line.me/v2/bot";

/** 表示名。取れなければ null（ブロックされている・つながらないなど。名前がなくても受信は続ける） */
export async function lineDisplayName(config: LineConfig, userId: string, f: Fetch = fetch): Promise<string | null> {
  try {
    const res = await f(`${API}/profile/${userId}`, { headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const name = ((await res.json()) as { displayName?: unknown }).displayName;
    return typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) || null : null;
  } catch {
    return null;
  }
}

/** sent：LINE が受け付けた（前に受け付けていたものも含む）。refused：送っていない。unknown：送れたか分からない（同じ retryKey で送り直せる） */
export type LinePush = { result: "sent"; id: string | null } | { result: "refused" | "unknown"; message: string };

/**
 * 1人に文字を送る（人が「承認して送る」を押したときだけ呼ぶ。ルール4）。月の通数に数える。
 * retryKey が同じなら、24時間のあいだは何度頼んでも1回しか届かない（X-Line-Retry-Key。もう受け付けていれば 409）
 */
export async function linePush(config: LineConfig, userId: string, text: string, retryKey: string, f: Fetch = fetch): Promise<LinePush> {
  let res: Response;
  try {
    res = await f(`${API}/message/push`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json", "X-Line-Retry-Key": retryKey },
      body: JSON.stringify({ to: userId, messages: [{ type: "text", text }] }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { result: "unknown", message: "LINE につながりませんでした（送れたか分かりません）。" };
  }
  if (res.ok || res.status === 409) {
    const b = (await res.json().catch(() => ({}))) as { sentMessages?: { id?: unknown }[] };
    const id = b.sentMessages?.[0]?.id;
    return { result: "sent", id: typeof id === "string" && /^\d{1,32}$/.test(id) ? id : null };
  }
  if (res.status >= 500) return { result: "unknown", message: `LINE から ${res.status} が返りました（送れたか分かりません）。` };
  return {
    result: "refused",
    message:
      res.status === 429
        ? "LINE に断られました（今月の無料の通数を使い切ったか、続けて送りすぎています）。LINE 公式アカウントの画面で、今月の通数を確かめてください。"
        : res.status === 401 || res.status === 403
          ? "LINE に断られました（チャネルアクセストークンが正しくないか、切れています）。"
          : `LINE が送信を受け付けませんでした（${res.status}）。`,
  };
}

/** 届いたメッセージに、1分以内に一度だけ返す（代表が決めた定型の案内だけ。月の通数に数えない）。送れなければ false */
export async function lineReply(config: LineConfig, replyToken: string, text: string, f: Fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${API}/message/reply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ replyToken, messages: [{ type: "text", text }] }),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
