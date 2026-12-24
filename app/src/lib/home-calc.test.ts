// ホームの組み立て方
import { describe, expect, it } from "vitest";
import { yenMinus as money } from "@/lib/format";
import { nowLabel, restockMeter, taskHref } from "@/lib/home-calc";

describe("ホーム", () => {
  it("ToDo の説明から画面の場所を取り出す。なければ ToDo の画面", () => {
    expect(taskHref("仕入れ →「下書き」で確定してください：/purchases/drafts")).toBe("/purchases/drafts");
    expect(taskHref("設定の「Gmail」を見てください（/settings/gmail）。")).toBe("/settings/gmail");
    expect(taskHref("部品の画面で押してください：/internal")).toBe("/internal");
    expect(taskHref("ただの説明")).toBe("/todo");
    expect(taskHref(null)).toBe("/todo");
    expect(taskHref("https://example.jp/x を見る")).toBe("/todo");
  });

  it("FBA の在庫の棒：目標に対する割合。はみ出さない", () => {
    expect(restockMeter(2, 1, 0.5, 20)).toEqual({ fbaPct: 20, comingPct: 10 }); // 目標 10台
    expect(restockMeter(30, 5, 0.5, 20)).toEqual({ fbaPct: 86, comingPct: 14 }); // 目標より多い → 合計で 100%
    expect(restockMeter(0, 0, 0, 20)).toEqual({ fbaPct: 0, comingPct: 0 });
  });

  it("円と日時の表示", () => {
    expect(money(-1200)).toBe("−¥1,200");
    expect(nowLabel(new Date("2026-12-15T07:30:00Z"))).toBe("12月15日（火）16:30");
  });
});
