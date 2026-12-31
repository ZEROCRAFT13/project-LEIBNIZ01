// お客様の本人確認（テスト用 DB。Google と Gmail はまねる。アドレスは作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { decryptPii } from "@/lib/pii/crypto";
import { findCustomer, logoutCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { endPiiPool, piiKeys, piiQuery, withPiiActor } from "@/lib/pii/db";

const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
let sent: string[] = [];
let status = 200;
const f = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/settings/sendAs")) return json({ sendAs: [{ sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }] });
  if (status !== 200) return json({}, status);
  sent.push(Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8"));
  return json({ id: "5e00000000000001" });
}) as unknown as typeof fetch;
const deps = (code: string) => ({ config, inboxAddresses: ["support@zerobit.example"], f, code });
const sql = (text: string) => withPiiActor({ kind: "system" }, (c) => c.query(text));
let units: number[] = [];

beforeAll(async () => {
  const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  await saveGmailConnection(o.id, config, "RT", "info@zerobit.example", true);
  units = (await query<{ id: number }>("SELECT id FROM core.units ORDER BY id")).map((u) => u.id);
});
beforeEach(async () => {
  sent = [];
  status = 200;
  await sql("DELETE FROM pii.customer_codes");
});
afterAll(async () => {
  await getPool().end();
  await endPiiPool();
});

describe("お客様の本人確認", () => {
  it("コードを送り、合えばログインできる。同じアドレスの2回目は、同じお客様になる", async () => {
    expect(await requestCode(units[0], "Dummy.A@example.com", deps("012345"))).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("From: support@zerobit.example\r\nTo: dummy.a@example.com\r\n");
    expect(Buffer.from(sent[0].split("\r\n\r\n")[1], "base64").toString("utf8")).toMatch(/^Zero-Craft の製品ページ[^]*確認コード：012345/);
    const a = await verifyCode("dummy.a@example.com", "012345", true);
    if (!a.ok) throw new Error(a.message);
    expect(await findCustomer(a.token)).toEqual({ customerId: a.customerId });
    const [p] = await piiQuery<{ email_enc: Buffer; agreed: boolean }>("SELECT email_enc, privacy_agreed_at IS NOT NULL AS agreed FROM pii.customer_profiles WHERE customer_id = $1", [a.customerId]);
    expect([decryptPii(piiKeys(), p.email_enc), p.agreed]).toEqual(["dummy.a@example.com", true]);
    expect((await verifyCode("dummy.a@example.com", "012345", true)).ok).toBe(false); // 使ったコードは2度使えない

    await sql("DELETE FROM pii.customer_codes");
    await requestCode(units[0], "dummy.a@example.com", deps("222222"));
    expect(await verifyCode("dummy.a@example.com", "222222", true)).toMatchObject({ ok: true, customerId: a.customerId });
    await logoutCustomer(a.token);
    expect(await findCustomer(a.token)).toBeNull();
  });

  it("5回まちがえると、正しいコードでも使えない。別のアドレス・同意なし・期限切れも通さない", async () => {
    await requestCode(units[0], "dummy.b@example.com", deps("111111"));
    expect((await verifyCode("dummy.b@example.com", "111111", false)).ok).toBe(false);
    expect((await verifyCode("dummy.c@example.com", "111111", true)).ok).toBe(false);
    for (let i = 0; i < 5; i++) expect((await verifyCode("dummy.b@example.com", "999999", true)).ok).toBe(false);
    expect((await verifyCode("dummy.b@example.com", "111111", true)).ok).toBe(false);

    await sql("DELETE FROM pii.customer_codes");
    await requestCode(units[0], "dummy.b@example.com", deps("111111"));
    await sql("UPDATE pii.customer_codes SET created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute'");
    expect((await verifyCode("dummy.b@example.com", "111111", true)).ok).toBe(false);
  });

  it("新しいコードを出すと、前のコードは使えない", async () => {
    await requestCode(units[0], "dummy.d@example.com", deps("111111"));
    await sql("UPDATE pii.customer_codes SET created_at = created_at - interval '2 minutes'");
    expect(await requestCode(units[0], "dummy.d@example.com", deps("222222"))).toEqual({ ok: true });
    expect((await verifyCode("dummy.d@example.com", "111111", true)).ok).toBe(false);
    expect((await verifyCode("dummy.d@example.com", "222222", true)).ok).toBe(true);
  });

  it("続けて頼む・同じアドレスで1時間に6通目・同じ個体で1日に11通目は送らない", async () => {
    expect((await requestCode(units[0], "dummy.e@example.com", deps("111111"))).ok).toBe(true);
    expect(await requestCode(units[0], "dummy.e@example.com", deps("111111"))).toMatchObject({ ok: false, message: expect.stringContaining("送ったばかり") });
    for (let i = 0; i < 4; i++) {
      await sql("UPDATE pii.customer_codes SET created_at = created_at - interval '2 minutes'");
      expect((await requestCode(units[1], "dummy.e@example.com", deps("111111"))).ok).toBe(true);
    }
    await sql("UPDATE pii.customer_codes SET created_at = created_at - interval '2 minutes'");
    expect(await requestCode(units[1], "dummy.e@example.com", deps("111111"))).toMatchObject({ ok: false, message: expect.stringContaining("回数") });
    await sql("DELETE FROM pii.customer_codes");
    for (let i = 0; i < 10; i++) expect((await requestCode(units[2], `dummy.f${i}@example.com`, deps("111111"))).ok).toBe(true);
    expect((await requestCode(units[2], "dummy.f10@example.com", deps("111111"))).ok).toBe(false);
    expect((await requestCode(units[3], "dummy.f10@example.com", deps("111111"))).ok).toBe(true);
  });

  it("送れないときは、理由にアドレスを出さない。Gmail の設定がない環境では送らない", async () => {
    status = 500;
    const r = await requestCode(units[0], "dummy.g@example.com", deps("111111"));
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain("dummy.g");
    expect((await requestCode(units[0], "dummy.h@example.com", { config: null, inboxAddresses: null })).ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("おかしな鍵では、だれにもならない", async () => {
    for (const t of [undefined, "", "x", "A".repeat(43)]) expect(await findCustomer(t)).toBeNull();
  });
});
