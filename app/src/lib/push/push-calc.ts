import { createPrivateKey } from "node:crypto";

// スマホへの知らせ（Web プッシュ）の計算だけ。鍵（P-256 の秘密鍵、PEM）は Secret Manager（push-vapid-key → PUSH_VAPID_KEY）

/** PEM の秘密鍵から、Web プッシュの VAPID の鍵（公開鍵は非圧縮の点、どちらも base64url）を作る。読めなければ null */
export function vapidKeysFromPem(pem: string | undefined): { publicKey: string; privateKey: string } | null {
  if (!pem || !pem.includes("PRIVATE KEY")) return null;
  try {
    const jwk = createPrivateKey(pem).export({ format: "jwk" }) as { crv?: string; d?: string; x?: string; y?: string };
    if (jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) return null;
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
    return { publicKey: pub.toString("base64url"), privateKey: jwk.d };
  } catch {
    return null;
  }
}

export type SubscriptionInput = { endpoint: string; p256dh: string; auth: string };

/** ブラウザが出した宛先を確かめる（https の宛先と、base64url の鍵） */
export function parseSubscription(v: unknown): SubscriptionInput | null {
  const o = (v ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof o.endpoint === "string" ? o.endpoint : "";
  const p256dh = typeof o.keys?.p256dh === "string" ? o.keys.p256dh : "";
  const auth = typeof o.keys?.auth === "string" ? o.keys.auth : "";
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 1000) return null;
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{10,100}$/.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

/** 知らせの中身。ToDo の題名だけ（120文字まで）と、開く画面 */
export function pushPayload(title: string, url: string): string {
  return JSON.stringify({ title: "ZERO-BIT", body: title.slice(0, 120), url: url.startsWith("/") ? url : "/" });
}

/** 送った結果の扱い：404・410 は宛先がもう使えないので消す。それ以外の失敗は数える */
export function deliveryOutcome(status: number | null): "ok" | "gone" | "failed" {
  if (status !== null && status >= 200 && status < 300) return "ok";
  if (status === 404 || status === 410) return "gone";
  return "failed";
}
