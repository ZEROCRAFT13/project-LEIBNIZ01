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
