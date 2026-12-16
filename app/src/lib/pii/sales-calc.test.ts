// 営業メールの除外の決め方（DB・通信なし。文面は作ったダミー）
import { describe, expect, it } from "vitest";
import { classifyInput, classifyResult, fromSupplier, salesDecision, salesScore, SPAM_REASONS, supplierDomain } from "./sales-calc";

const none = { hasRefs: false, isCustomer: false, isSupplier: false, repliedBefore: false, allowed: false, ongoing: false };

describe("営業メールの点数", () => {
  it("配信停止の案内（見出し・本文）と、営業でよく使う言葉で点を付ける", () => {
    expect(salesScore({ listUnsubscribe: "<mailto:u@x.jp>", subject: "【ご案内】新サービス" }, "配信停止はこちら")).toEqual({ score: 5, reason: SPAM_REASONS.unsubscribe });
    expect(salesScore({ subject: "業務効率化のご提案" }, "無料相談を受け付けています。")).toEqual({ score: 2, reason: SPAM_REASONS.salesWords });
    expect(salesScore({ subject: "ご提案" }, "SEO 対策で集客を。オンライン商談はこちら。資料ダウンロード").score).toBe(2);
    expect(salesScore({ precedence: "bulk", subject: "セミナーのお知らせ" }, "")).toEqual({ score: 2, reason: null });
    expect(salesScore({ subject: "修理の相談" }, "電源が入りません。")).toEqual({ score: 0, reason: null });
  });
});

describe("残す・除外する・AI に聞く", () => {
  const strong = { score: 5, reason: SPAM_REASONS.unsubscribe };
  it("番号・お客様・仕入先・前に返信した相手・戻した送り主・続きの会話は、点数が高くても残す", () => {
    for (const k of Object.keys(none) as (keyof typeof none)[]) expect(salesDecision({ ...none, [k]: true }, true, strong)).toEqual({ kind: "keep" });
  });
  it("迷惑メールにした送り主・3点以上はルールで除外。それ以外は AI に聞く", () => {
    expect(salesDecision(none, true, { score: 0, reason: null })).toEqual({ kind: "spam", reason: SPAM_REASONS.blocked });
    expect(salesDecision(none, false, strong)).toEqual({ kind: "spam", reason: SPAM_REASONS.unsubscribe });
    expect(salesDecision(none, false, { score: 2, reason: null })).toEqual({ kind: "ask_ai" });
    expect(salesDecision(none, false, { score: 0, reason: null })).toEqual({ kind: "ask_ai" });
  });
  it("仕入先のサイトのドメインと、その下のアドレス", () => {
    expect(supplierDomain("https://www.dospara.co.jp/")).toBe("dospara.co.jp");
    expect(supplierDomain("example-dist.jp")).toBe("example-dist.jp");
    expect(supplierDomain("not a url")).toBeNull();
    expect(fromSupplier("order@mail.dospara.co.jp", ["dospara.co.jp"])).toBe(true);
    expect(fromSupplier("x@notdospara.co.jp", ["dospara.co.jp"])).toBe(false);
  });
});

describe("ローカルLLMの答え", () => {
  it("問い合わせは残す。営業の種類ごとに決まった理由。知らない答えは使わない", () => {
    expect(classifyResult({ category: "inquiry" })).toEqual({ category: "inquiry", reason: null });
    expect(classifyResult({ category: "web" })).toEqual({ category: "web", reason: SPAM_REASONS.aiWeb });
    expect(classifyResult({ category: "spam" })).toBeUndefined();
    expect(classifyResult(null)).toBeUndefined();
    expect(classifyInput("件名", "あ".repeat(3100))).toContain("（以下略）");
  });
});
