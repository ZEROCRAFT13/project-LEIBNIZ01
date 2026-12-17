// 広告の自動運用の決め方（DB・通信なし。数字は作ったダミー）
import { describe, expect, it } from "vitest";
import { spendFromUsage, basePct, expectedUsagePct, jstHourMinute, pacedBid, pacingDecision, parseBudgetUsage, parsePacingForm, periodOf } from "./pacing-calc";

const rule = { peakStart: 17, peakEnd: 23, minPct: 50, maxPct: 150, maxBid: null };

describe("時間帯と割合", () => {
  it("夜（17〜23時）・朝〜昼（7〜17時）・深夜（23〜7時）", () => {
    expect([0, 6, 7, 16, 17, 22, 23].map((h) => periodOf(h, rule))).toEqual(["late_night", "late_night", "day", "day", "peak", "peak", "late_night"]);
    expect(basePct("peak", rule)).toBe(130);
    expect(basePct("day", rule)).toBe(70);
    expect(basePct("late_night", rule)).toBe(50);
  });
  it("使っていてよい予算の目安：深夜 5%、17時に 30%、23時に 95%、そのあと 100%", () => {
    expect(expectedUsagePct(3, 0, rule)).toBe(5);
    expect(expectedUsagePct(12, 0, rule)).toBe(18);
    expect(expectedUsagePct(17, 0, rule)).toBe(30);
    expect(expectedUsagePct(20, 0, rule)).toBe(63);
    expect(expectedUsagePct(23, 30, rule)).toBe(100);
  });
});

describe("毎時の決め方", () => {
  it("目安どおりなら時間帯のもとの割合", () => {
    expect(pacingDecision(20, 0, 60, rule)).toMatchObject({ pct: 130, period: "peak", expected: 63 });
    expect(pacingDecision(10, 0, 12, rule)).toMatchObject({ pct: 70 });
  });
  it("朝に使いすぎなら下げる（下限 50% まで）。夜に余っていれば上げる（上限 150% まで）", () => {
    expect(pacingDecision(11, 0, 40, rule)).toMatchObject({ pct: 50, reason: expect.stringContaining("使いすぎなので下げる") });
    expect(pacingDecision(11, 0, 22, rule).pct).toBe(60);
    expect(pacingDecision(21, 0, 30, rule)).toMatchObject({ pct: 150, reason: expect.stringContaining("余っているので上げる") });
    expect(pacingDecision(18, 0, 34, rule).pct).toBe(140); // 目安 41 との差 -7 → +10
  });
  it("深夜は上げない。予算をほぼ使い切っていればそのまま", () => {
    expect(pacingDecision(2, 0, 0, rule).pct).toBe(50);
    expect(pacingDecision(20, 0, 99, rule)).toMatchObject({ pct: 130, reason: expect.stringContaining("使い切った") });
    expect(pacingDecision(20, 0, null, rule)).toMatchObject({ pct: 130, reason: expect.stringContaining("読めず") });
  });
  it("入札＝基本 × 割合（円の整数）。2円以上、1クリックの上限まで", () => {
    expect(pacedBid(60, 130, null)).toBe(78);
    expect(pacedBid(60, 150, 80)).toBe(80);
    expect(pacedBid(3, 50, null)).toBe(2);
  });
  it("日本時間の時と分", () => {
    expect(jstHourMinute(new Date("2026-12-16T08:30:00Z"))).toEqual({ hour: 17, minute: 30 });
    expect(jstHourMinute(new Date("2026-12-16T15:05:00Z"))).toEqual({ hour: 0, minute: 5 });
  });
});

describe("読む・確かめる", () => {
  it("予算の使い具合の返事", () => {
    expect(parseBudgetUsage({ success: [{ campaignId: 111, budgetUsagePercent: 35.567, budget: 1000 }, { campaignId: "x" }, { campaignId: "222", budgetUsagePercent: "12" }] })).toEqual([
      { campaignId: "111", usagePct: 35.57, budget: 1000 },
      { campaignId: "222", usagePct: 12, budget: null },
    ]);
    expect(parseBudgetUsage(null)).toEqual([]);
  });
  it("ルールの入力", () => {
    expect(parsePacingForm({ peakStart: "17", peakEnd: "23", minPct: "50", maxPct: "150", campaignIds: ["1", "2", "1"] })).toEqual({
      ok: true, value: { peakStart: 17, peakEnd: 23, minPct: 50, maxPct: 150, campaignIds: ["1", "2"] },
    });
    expect(parsePacingForm({ peakStart: "23", peakEnd: "17", minPct: "50", maxPct: "150", campaignIds: ["1"] })).toMatchObject({ ok: false });
    expect(parsePacingForm({ peakStart: "5", peakEnd: "9", minPct: "50", maxPct: "150", campaignIds: ["1"] })).toMatchObject({ ok: false });
    expect(parsePacingForm({ peakStart: "17", peakEnd: "23", minPct: "5", maxPct: "150", campaignIds: ["1"] })).toMatchObject({ ok: false });
    expect(parsePacingForm({ peakStart: "17", peakEnd: "23", minPct: "50", maxPct: "150", campaignIds: [] })).toMatchObject({ ok: false });
  });
});

describe("今日の使った額（目安）", () => {
  it("1日の予算 × 使い具合（%）。円の整数に四捨五入。足りなければ null", () => {
    expect(spendFromUsage(42.5, 1500)).toBe(638); // 637.5 → 638
    expect(spendFromUsage(0, 1000)).toBe(0);
    expect(spendFromUsage(103.2, 1000)).toBe(1032); // 予算を少し超えることもある
    expect(spendFromUsage(null, 1000)).toBeNull();
    expect(spendFromUsage(50, null)).toBeNull();
    expect(spendFromUsage(-1, 1000)).toBeNull();
    expect(spendFromUsage(Number.NaN, 1000)).toBeNull();
  });
});

