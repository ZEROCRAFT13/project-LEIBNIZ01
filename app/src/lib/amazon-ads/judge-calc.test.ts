// 広告の判定の基準（追加設計書 4章・14章）。数字・語句は作ったダミー
import { describe, expect, it } from "vitest";
import { conversionRate, cpcCap, isComponentOnlyTerm, partModelTokens, requiredClicks, windowByClicks, type DayRow } from "@/lib/amazon-ads/judge-calc";

describe("要るクリック数 N", () => {
  it("3 ÷ 成約率を切り上げ、100〜600 に収める。キャンペーンの注文が5件未満ならまとまり、それもなければ300", () => {
    expect(requiredClicks({ clicks: 500, orders: 5 }, null)).toEqual({ n: 300, source: "campaign", cvr: 0.01 });
    expect(requiredClicks({ clicks: 1000, orders: 5 }, null).n).toBe(600); // 0.5% → 600
    expect(requiredClicks({ clicks: 2000, orders: 5 }, null).n).toBe(600); // 0.25% → 1200 だが上限600
    expect(requiredClicks({ clicks: 100, orders: 10 }, null).n).toBe(100); // 10% → 30 だが下限100
    expect(requiredClicks({ clicks: 150, orders: 3 }, { clicks: 600, orders: 6 })).toEqual({ n: 300, source: "group", cvr: 0.01 });
    expect(requiredClicks({ clicks: 150, orders: 3 }, { clicks: 600, orders: 4 })).toEqual({ n: 300, source: "default", cvr: null });
    expect(conversionRate({ clicks: 0, orders: 5 })).toBeNull();
  });
});

describe("N クリック貯まるまで、最長90日さかのぼる", () => {
  const today = "2026-12-21";
  const day = (date: string, clicks: number, orders = 0): DayRow => ({ date, clicks, orders, cost: clicks * 80, sales: orders * 150000 });
  it("新しい日から足し、届いた日で止める", () => {
    const w = windowByClicks([day("2026-12-20", 120), day("2026-12-19", 100), day("2026-12-18", 100, 1), day("2026-12-10", 500)], 300, today);
    expect(w).toMatchObject({ clicks: 320, orders: 1, days: 3, reached: true, cost: 25600 });
  });
  it("90日より前ときょう以降は入れない。届かなければ reached なし（保留）", () => {
    const w = windowByClicks([day("2026-12-21", 999), day("2026-12-01", 50), day("2026-09-01", 999)], 300, today);
    expect(w).toMatchObject({ clicks: 50, days: 1, reached: false });
  });
  it("同じ日の行（広告グループちがいなど）はまとめて1日に数える", () => {
    const w = windowByClicks([day("2026-12-20", 200), day("2026-12-20", 150), day("2026-12-19", 10)], 300, today);
    expect(w).toMatchObject({ clicks: 350, days: 1, reached: true });
  });
  it("成約率1%（仮）・10クリック・注文0件は保留、300クリック・注文0件は判定できる", () => {
    expect(windowByClicks([day("2026-12-20", 10)], 300, today).reached).toBe(false);
    expect(windowByClicks([day("2026-12-20", 300)], 300, today).reached).toBe(true);
  });
});

describe("1クリックの上限", () => {
  it("注文5件以上なら 平均の注文額 × 成約率 × 目標の ACOS", () => {
    // 注文額15万円・成約率1%・目標20% → 300円
    expect(cpcCap({ clicks: 500, orders: 5, sales: 750000 }, 20, { price: null, groupCvr: null })).toEqual({ cap: 300, provisional: false });
  });
  it("実績が足りなければ 定価 × まとまりの成約率（なければ1%）× 目標で仮に出す。目標も定価もなければ出さない", () => {
    expect(cpcCap({ clicks: 50, orders: 1, sales: 150000 }, 20, { price: 150000, groupCvr: null })).toEqual({ cap: 300, provisional: true });
    expect(cpcCap({ clicks: 50, orders: 1, sales: 150000 }, 20, { price: 150000, groupCvr: 0.02 })).toEqual({ cap: 600, provisional: true });
    expect(cpcCap({ clicks: 0, orders: 0, sales: 0 }, 20, { price: null, groupCvr: null })).toBeNull();
    expect(cpcCap({ clicks: 500, orders: 5, sales: 750000 }, null, { price: 150000, groupCvr: null })).toBeNull();
  });
  it("小物（1個800円・成約率10%・目標20%）は16円。PC と混ぜない", () => {
    expect(cpcCap({ clicks: 200, orders: 20, sales: 16000 }, 20, { price: null, groupCvr: null })).toEqual({ cap: 16, provisional: false });
  });
});

describe("部品の名前だけの検索語句", () => {
  const tokens = partModelTokens(["AMD Ryzen 7 7800X3D", "100-100000910WOF", "GeForce RTX 5070 Ti 16GB", "Core i7-14700F"]);
  it("部品マスタの名前から型番らしい言葉を取り出す（容量・短い数字は除く）", () => {
    expect(tokens).toEqual(expect.arrayContaining(["7800x3d", "5070", "14700f"]));
    expect(tokens).not.toContain("16gb");
    expect(tokens).not.toContain("100");
  });
  it("部品の名前だけ・部品の名前＋部品を探す言葉は除外の対象", () => {
    for (const t of ["7800X3D", "ryzen 7 7800x3d", "rtx 5070 ti", "RTX5070Ti", "7800X3D BOX", "7800x3d マザーボード", "7800X3D クーラー", "core i7 14700f 価格"])
      expect([t, isComponentOnlyTerm(t, tokens)]).toEqual([t, true]);
  });
  it("PC を表す言葉が付いた語句・関係ない言葉が入った語句・型番がない語句・自社のブランド名は守る", () => {
    for (const t of ["7800X3D ゲーミングPC", "7800x3d bto", "rtx 5070 ti 搭載", "rtx5070ti パソコン", "ゲーミングpc", "7800x3d 白", "ZERO-BIT 7800X3D", "メモリ 32gb"])
      expect([t, isComponentOnlyTerm(t, tokens, ["ZERO-BIT"])]).toEqual([t, false]);
  });
});
