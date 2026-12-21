// AIゲートウェイの決め方（DB を使わない）
import { describe, expect, it } from "vitest";
import { bearerToken, modelMatches, parseModelOutput, newWorkerToken, parseWorkerHello, parseWorkerName, tokenSha256, versionAtLeast } from "@/lib/ai/gateway-calc";

describe("worker の合言葉", () => {
  it("zbw_ で始まるランダムな文字列。Bearer から取り出せる。DB には SHA-256 だけ", () => {
    const t = newWorkerToken();
    expect(t).toMatch(/^zbw_[A-Za-z0-9_-]{43}$/);
    expect(newWorkerToken()).not.toBe(t);
    expect(bearerToken(`Bearer ${t}`)).toBe(t);
    expect(bearerToken(t)).toBeNull();
    expect(bearerToken("Bearer zbw_short")).toBeNull();
    expect(tokenSha256(t)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("worker の名前は英小文字・数字・ハイフン", () => {
    expect(parseWorkerName(" ZC-LLM01 ")).toEqual({ ok: true, value: "zc-llm01" });
    expect(parseWorkerName("サーバー").ok).toBe(false);
  });
});

describe("モデルの報告と固定", () => {
  it("名前・ID・版の形を確かめる（sha256: は取る）", () => {
    expect(parseWorkerHello({ model: "gemma4:12b-it-q4_K_M", digest: "sha256:ABCDEF0123456789", version: "0.1.0" })).toEqual({
      model: "gemma4:12b-it-q4_K_M",
      digest: "abcdef0123456789",
      version: "0.1.0",
      gpu: null,
    });
    // GPU に載っている割合（0〜1 だけ。おかしな値は空にする）
    expect(parseWorkerHello({ model: "m", digest: "abcdef012345", version: "0.2.0", gpu: 0.4567 })?.gpu).toBe(0.457);
    expect(parseWorkerHello({ model: "m", digest: "abcdef012345", version: "0.2.0", gpu: 2 })?.gpu).toBeNull();
    expect(parseWorkerHello({ model: "gemma4", digest: "xyz", version: "0.1.0" })).toBeNull();
    expect(parseWorkerHello({ model: "a b", digest: "abcdef012345", version: "0.1.0" })).toBeNull();
    expect(parseWorkerHello(null)).toBeNull();
  });

  it("固定した名前が同じで、ID の短い形と長い形の頭がそろえば合う", () => {
    const pin = { model: "gemma4:12b-it-q4_K_M", digest: "abcdef012345" };
    expect(modelMatches(pin, { model: "gemma4:12b-it-q4_K_M", digest: "abcdef0123456789aaaa" })).toBe(true);
    expect(modelMatches(pin, { model: "gemma4:12b-it-q4_K_M", digest: "abcdef012346" })).toBe(false);
    expect(modelMatches(pin, { model: "gemma4:26b", digest: "abcdef012345" })).toBe(false);
  });
});

describe("worker の版", () => {
  it("画像を渡すのは 0.3.0 以上だけ（数字で比べる）", () => {
    expect(versionAtLeast("0.3.0", "0.3.0")).toBe(true);
    expect(versionAtLeast("0.10.0", "0.3.0")).toBe(true);
    expect(versionAtLeast("1.0.0", "0.3.0")).toBe(true);
    expect(versionAtLeast("0.2.9", "0.3.0")).toBe(false);
    expect(versionAtLeast("0.1.0", "0.3.0")).toBe(false);
  });
});

describe("モデルの答えを JSON として読む", () => {
  it("話し終わりの印・```json の囲み・前後の文字を外す。読めなければ例外", () => {
    expect(parseModelOutput('{"category":"delivery"}<|eot|>')).toEqual({ category: "delivery" });
    expect(parseModelOutput('```json\n{"category":"delivery"}\n```')).toEqual({ category: "delivery" });
    expect(parseModelOutput('答え：{"a":1} です')).toEqual({ a: 1 });
    expect(parseModelOutput('{"text":"<b>太字</b>"}')).toEqual({ text: "<b>太字</b>" });
    expect(() => parseModelOutput("delivery")).toThrow();
  });
});
