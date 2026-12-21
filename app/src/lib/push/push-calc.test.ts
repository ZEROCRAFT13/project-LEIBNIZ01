// スマホへの知らせ（計算だけ。鍵はテストの中で作る）
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deliveryOutcome, parseSubscription, pushPayload, vapidKeysFromPem } from "@/lib/push/push-calc";

describe("Web プッシュの計算", () => {
  it("PEM の P-256 の秘密鍵から、VAPID の公開鍵（65バイト）と秘密鍵（32バイト）を作る。ほかの鍵・空は null", () => {
    const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const k = vapidKeysFromPem(pem)!;
    expect(Buffer.from(k.publicKey, "base64url")).toHaveLength(65);
    expect(Buffer.from(k.publicKey, "base64url")[0]).toBe(4);
    expect(Buffer.from(k.privateKey, "base64url")).toHaveLength(32);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(vapidKeysFromPem(rsa)).toBeNull();
    expect(vapidKeysFromPem(undefined)).toBeNull();
    expect(vapidKeysFromPem("abc")).toBeNull();
  });

  it("ブラウザの宛先を確かめる", () => {
    const ok = { endpoint: "https://push.example.test/abc", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } };
    expect(parseSubscription(ok)).toEqual({ endpoint: ok.endpoint, p256dh: "B".repeat(87), auth: "a".repeat(22) });
    expect(parseSubscription({ ...ok, endpoint: "http://push.example.test/abc" })).toBeNull();
    expect(parseSubscription({ ...ok, keys: { p256dh: "x", auth: "a".repeat(22) } })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
  });

  it("中身は題名だけ（120文字まで）。開く画面はサイトの中だけ。送った結果の扱い", () => {
    expect(JSON.parse(pushPayload("あ".repeat(200), "/ads"))).toEqual({ title: "ZERO-BIT", body: "あ".repeat(120), url: "/ads" });
    expect(JSON.parse(pushPayload("x", "https://evil.example")).url).toBe("/");
    expect(deliveryOutcome(201)).toBe("ok");
    expect(deliveryOutcome(410)).toBe("gone");
    expect(deliveryOutcome(404)).toBe("gone");
    expect(deliveryOutcome(500)).toBe("failed");
    expect(deliveryOutcome(null)).toBe("failed");
  });
});
