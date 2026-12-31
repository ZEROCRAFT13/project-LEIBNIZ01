import { describe, expect, it } from "vitest";
import { avgCpc, bidRange, checkBid, parseBidChanges, scaleBid, targetLabel, updatedTargetIds } from "@/lib/amazon-ads/bids-calc";

describe("入札の決まり", () => {
  it("2〜10,000円の整数で、1日の予算と自動運用の上限を超えない", () => {
    const o = { dailyBudget: 100, maxBid: null };
    expect(checkBid(2, o)).toBeNull();
    expect(checkBid(100, o)).toBeNull();
    expect(checkBid(101, o)).toContain("1日の予算 100円を超えています");
    for (const bad of [1, 0, -5, 40.5, NaN, 10_001]) expect(checkBid(bad, { dailyBudget: null, maxBid: null })).toContain("整数にしてください");
    expect(checkBid(81, { dailyBudget: 1000, maxBid: 80 })).toContain("1クリックの上限 80円");
  });
  it("割合の上げ下げは円に丸め、2円を下回らない", () => {
    expect([scaleBid(55, 90), scaleBid(55, 110), scaleBid(2, 90)]).toEqual([50, 61, 2]);
  });
  it("入札の幅と、1クリックあたりの広告費", () => {
    expect([bidRange([]), bidRange([50, 50]), bidRange([80, 40, 1200])]).toEqual(["—", "50円", "40〜1,200円"]);
    expect([avgCpc(1000, 0), avgCpc(1000, 3)]).toEqual([null, 333]);
  });
  it("画面から来た変更は、形がちがえば使わない", () => {
    expect(parseBidChanges('[{"targetId":"1","from":40,"to":50}]')).toEqual([{ targetId: "1", from: 40, to: 50 }]);
    for (const bad of [null, "", "[]", "{}", "[null]", '[{"targetId":"x","from":1,"to":2}]', '[{"targetId":"1","from":1,"to":null}]', '[{"targetId":"1","from":1,"to":2},{"targetId":"1","from":1,"to":3}]'])
      expect(parseBidChanges(bad)).toBeNull();
  });
  it("ターゲットの名前", () => {
    expect(targetLabel("keyword", "ゲーミングpc", "EXACT")).toBe("ゲーミングpc（完全一致）");
    expect(targetLabel("theme", "KEYWORDS_LOOSE_MATCH", "KEYWORDS_LOOSE_MATCH")).toBe("オート：おおまかな一致");
    expect(targetLabel("product", "B0DUMMY", null)).toBe("B0DUMMY");
  });
  it("変えられたターゲットを、返事の ID か順番から読む", () => {
    expect(updatedTargetIds("sp", { success: [{ index: 1 }], error: [{ index: 0 }] }, ["1", "2"])).toEqual(["2"]);
    expect(updatedTargetIds("sb", { success: [{ target: { targetId: "1" } }] }, ["1", "2"])).toEqual(["1"]);
    expect(updatedTargetIds("sd", [{ code: "SUCCESS" }, { code: "INVALID_ARGUMENT" }], ["1", "2"])).toEqual(["1"]);
    expect(updatedTargetIds("sp", null, ["1"])).toEqual([]);
  });
});
