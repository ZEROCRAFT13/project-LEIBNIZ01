// 関連性での除外の決まり（追加設計書 4章）。語句は作ったダミー
import { describe, expect, it } from "vitest";
import { autoReady, isProtectedTerm, parseRelevance, termNorm, weeklyRelevanceRate } from "@/lib/amazon-ads/relevance-calc";

describe("関連性での除外", () => {
  const protect = ["ZERO-BIT", "テスト MEISTER"];
  it("守る語句：ブランド名・シリーズ名・PC を表す言葉を含む", () => {
    expect(isProtectedTerm("zero-bit 白", protect)).toBe(true);
    expect(isProtectedTerm("テストmeister", protect)).toBe(true);
    expect(isProtectedTerm("ノート pc", protect)).toBe(true); // pc を含むので守る（Claude に任せず、実績で判断）
    expect(isProtectedTerm("switch2 本体 ソフト", protect)).toBe(true); // 本体
    expect(isProtectedTerm("ps5 コントローラー", protect)).toBe(false);
    expect(termNorm("  ＰＳ５　コントローラー ")).toBe("ps5 コントローラー");
  });
  it("Claude の答え：知っている番号・決まった言葉だけ。守る語句と理由のない「関係ない」は「判断できない」に直す。入力にない数字の理由は消す", () => {
    const terms = [
      { id: 1, term: "ps5 コントローラー" },
      { id: 2, term: "zero-bit 修理" },
      { id: 3, term: "dvd ドライブ" },
      { id: 4, term: "マウス 安い" },
    ];
    const ok = (s: string) => !/\d/.test(s) || s.includes("5");
    const v = parseRelevance(
      { terms: [
        { id: 1, verdict: "unrelated", reason: "ゲーム機の周辺機器" },
        { id: 2, verdict: "unrelated", reason: "自社の修理" },
        { id: 3, verdict: "unrelated", reason: "" },
        { id: 4, verdict: "unrelated", reason: "3000円以下のマウス" },
        { id: 9, verdict: "related" },
        { id: 1, verdict: "related" },
        { id: 5, verdict: "maybe" },
      ] },
      terms,
      protect,
      ok,
    );
    expect(Object.fromEntries(v.verdicts)).toEqual({
      1: { verdict: "unrelated", reason: "ゲーム機の周辺機器" },
      2: { verdict: "unsure", reason: "自社の修理" },
      3: { verdict: "unsure", reason: "" },
      4: { verdict: "unsure", reason: "" },
    });
    expect(v.protectedCount).toBe(1);
    expect(v.dropped).toBe(3);
  });
});

describe("関連性の除外を自動にするかの材料（追加設計書 11章）", () => {
  const rows = (week: string, a: number, r: number, e = 0) => [
    ...Array.from({ length: a }, () => ({ week, status: "applied" })),
    ...Array.from({ length: r }, () => ({ week, status: "rejected" })),
    ...Array.from({ length: e }, () => ({ week, status: "expired" })),
  ];
  it("週ごとに承認（反映・反映に失敗）・却下・期限切れを数え、承認した割合は期限切れを除いて出す。新しい週から", () => {
    const w = weeklyRelevanceRate([...rows("2027-01-04", 9, 1, 3), { week: "2027-01-04", status: "failed" }, ...rows("2027-01-11", 0, 0, 2)]);
    expect(w).toEqual([
      { week: "2027-01-11", approved: 0, rejected: 0, expired: 2, ratePct: null },
      { week: "2027-01-04", approved: 10, rejected: 1, expired: 3, ratePct: 90.9 },
    ]);
  });
  it("終わった週が4週続けて、決めた案5件以上・9割を超えたら目安を満たす。今週は数えない。途切れたらそこまで", () => {
    const good = (week: string) => rows(week, 19, 1); // 95%
    const weeks = weeklyRelevanceRate([...good("2026-12-21"), ...good("2026-12-28"), ...good("2027-01-04"), ...good("2027-01-11"), ...rows("2027-01-18", 0, 5)]);
    expect(autoReady(weeks, "2027-01-18")).toEqual({ ready: true, streak: 4 });
    expect(autoReady(weeklyRelevanceRate([...good("2027-01-04"), ...rows("2027-01-11", 9, 1)]), "2027-01-18")).toEqual({ ready: false, streak: 0 }); // ちょうど9割は超えていない
    expect(autoReady(weeklyRelevanceRate([...good("2027-01-04"), ...rows("2027-01-11", 4, 0)]), "2027-01-18")).toEqual({ ready: false, streak: 0 }); // 5件未満
    expect(autoReady(weeklyRelevanceRate([...rows("2027-01-04", 1, 5), ...good("2027-01-11")]), "2027-01-18")).toEqual({ ready: false, streak: 1 });
  });
});
