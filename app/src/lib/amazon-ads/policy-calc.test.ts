// 方針表と週1回の診断の決まり（追加設計書 5章・6章・9章）。数字・言葉は作ったダミー
import { describe, expect, it } from "vitest";
import { diagnosisMetrics, inBudgetPct, irrelevantCostPct, parseDiagnosis, parsePct, suggestRatio, weekStart } from "@/lib/amazon-ads/policy-calc";

describe("TACoS で決めた割合を動かす案", () => {
  const base = { tacosPct: 3, targetPct: 5, ratioPct: 80, clicks: 400, need: 300 };
  it("TACoS が目標より2割以上低ければ10ポイント上げる（100%まで）、目標を超えたら下げる（50%まで）", () => {
    expect(suggestRatio(base)?.proposed).toBe(90);
    expect(suggestRatio({ ...base, ratioPct: 95 })?.proposed).toBe(100);
    expect(suggestRatio({ ...base, ratioPct: 100 })).toBeNull();
    expect(suggestRatio({ ...base, tacosPct: 6 })?.proposed).toBe(70);
    expect(suggestRatio({ ...base, tacosPct: 6, ratioPct: 55 })?.proposed).toBe(50);
    expect(suggestRatio({ ...base, tacosPct: 6, ratioPct: 50 })).toBeNull();
    expect(suggestRatio({ ...base, tacosPct: 4.5 })).toBeNull(); // 目標の8割（4%）以上・目標以下
  });
  it("クリックが要るクリック数に届かない・目標がない・TACoS が出ないときは出さない", () => {
    expect(suggestRatio({ ...base, clicks: 299 })).toBeNull();
    expect(suggestRatio({ ...base, targetPct: null })).toBeNull();
    expect(suggestRatio({ ...base, tacosPct: null })).toBeNull();
  });
  it("上げる案は売れる在庫があるシリーズだけ（在庫0なら出さない。下げる案は在庫に関係なく出す）", () => {
    expect(suggestRatio({ ...base, sellable: 0 })).toBeNull();
    expect(suggestRatio({ ...base, sellable: 3 })?.proposed).toBe(90);
    expect(suggestRatio({ ...base, sellable: null })?.proposed).toBe(90);
    expect(suggestRatio({ ...base, tacosPct: 6, sellable: 0 })?.proposed).toBe(70);
  });
  it("画面の％の読み方", () => {
    expect(parsePct("", 50, 100)).toBeNull();
    expect(parsePct("８０", 50, 100)).toBe(80);
    expect(parsePct("4.25", 0.1, 100, 1)).toBe(4.3);
    expect(parsePct("120", 50, 100)).toBe("bad");
    expect(parsePct("abc", 50, 100)).toBe("bad");
  });
});

describe("週1回の診断", () => {
  it("クリック率・広告の成約率・ページ全体の成約率・広告を除いた流入（目安）・TACoS", () => {
    expect(diagnosisMetrics({ impressions: 20000, clicks: 300, cost: 24000, adOrders: 3, adSales: 450000, sessions: 900, units: 9, totalSales: 1200000 })).toEqual({
      ctrPct: 1.5, adCvrPct: 1, pageCvrPct: 1, organicSessions: 600, tacosPct: 2, cost: 24000, clicks: 300, sessions: 900,
    });
    expect(diagnosisMetrics({ impressions: 0, clicks: 0, cost: 0, adOrders: 0, adSales: 0, sessions: 0, units: 0, totalSales: 0 })).toMatchObject({ ctrPct: null, pageCvrPct: null, organicSessions: null, tacosPct: null });
  });
  it("週のはじめは月曜", () => {
    expect(weekStart("2026-12-21")).toBe("2026-12-21"); // 月
    expect(weekStart("2026-12-27")).toBe("2026-12-21"); // 日
    expect(weekStart("2026-12-23")).toBe("2026-12-21");
  });
  it("Claude の答え：知っているシリーズだけ、各3つまで、入力にない数字の文は捨てる", () => {
    const input = '{"ctrPct":1.5,"adCvrPct":1}';
    const ok = (s: string) => (s.match(/\d+(\.\d+)?/g) ?? []).every((n) => input.includes(n));
    const v = parseDiagnosis(
      { series: [
        { key: "series:1", adFixes: ["クリック率 1.5% は低いのでメイン画像を見直す", "入札を 37% 上げる", "a", "b", "c"], pageFixes: ["成約率 1% なので価格を見直す"] },
        { key: "series:9", adFixes: ["知らないシリーズ"] },
      ] },
      new Set(["series:1"]),
      ok,
    );
    expect(v.bySeries.get("series:1")).toEqual({ ad: ["クリック率 1.5% は低いのでメイン画像を見直す", "a", "b"], page: ["成約率 1% なので価格を見直す"] });
    expect(v.dropped).toBe(2);
  });
});

import { viability } from "@/lib/amazon-ads/policy-calc";
describe("小物：広告が成り立つか（追加設計書 14章）", () => {
  it("1個の粗利 × 成約率 × 割合 が1クリックの上限。2円に届かなければ成り立たず、何個のセットなら成り立つかを出す", () => {
    expect(viability(100, 0.1, 80)).toEqual({ unitGross: 100, cvrPct: 10, breakevenCpc: 10, cap: 8, viable: true, setSize: null, provisional: false });
    expect(viability(20, 0.1, 80)).toMatchObject({ breakevenCpc: 2, cap: 1, viable: false, setSize: 2 }); // 2個で 40×0.1×0.8 = 3.2 → 3円
    expect(viability(3, 0.05, 80)).toMatchObject({ viable: false, setSize: null }); // 10個でも 1.2円
    expect(viability(0, 0.1, 80)).toBeNull();
    expect(viability(100, 0, 80)).toBeNull();
  });
});

describe("診断の割合（追加設計書 9章）", () => {
  it("関係ない語句に使った広告費の割合", () => {
    expect(irrelevantCostPct([{ cost: 300, unrelated: true }, { cost: 700, unrelated: false }])).toBe(30);
    expect(irrelevantCostPct([{ cost: 1, unrelated: true }, { cost: 2, unrelated: false }])).toBe(33.3);
    expect(irrelevantCostPct([])).toBeNull();
    expect(irrelevantCostPct([{ cost: 0, unrelated: true }])).toBeNull();
  });
  it("予算内で配信できた時間の割合（100%未満の回の割合）", () => {
    expect(inBudgetPct([10, 50, 99.99, 100, 120])).toBe(60);
    expect(inBudgetPct([])).toBeNull();
  });
});
