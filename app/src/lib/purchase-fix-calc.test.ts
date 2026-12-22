// 「明細と合計を直す」の計算と入力の確かめ（DB を使わない。数字は作ったダミー）
import { describe, expect, it } from "vitest";
import { parseFixInput, planFix, type ExtraInput, type FixCurrent, type FixLine } from "@/lib/purchase-fix-calc";

const part = (id: number, qty: number, unitPrice: number, more: Partial<FixLine> = {}): FixLine => ({
  id, part: true, kind: null, description: `部品${id}`, qty, closedQty: 0, unitPrice, unitTax: unitPrice - Math.round((unitPrice * 10) / 11), alloc: 0, ...more,
});
const fee = (id: number, unitPrice: number, more: Partial<FixLine> = {}): FixLine => ({ ...part(id, 1, unitPrice), part: false, description: "送料", ...more });
const cur = (lines: FixLine[], more: Partial<FixCurrent> = {}): FixCurrent => {
  const total = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  return { total, tax: total - Math.round((total * 10) / 11), matched: 0, lines, ...more };
};
const ex = (kind: ExtraInput["kind"], amount: number, id: number | null = null, description = kind === "shipping" ? "送料" : "x"): ExtraInput => ({ id, kind, amount, description });
const plan = (c: FixCurrent, extras: ExtraInput[], tax: number | null = null) => {
  const r = planFix(c, { extras, tax });
  if (!r.ok) throw new Error(r.message);
  return r.plan;
};
const refuse = (c: FixCurrent, extras: ExtraInput[], tax: number | null = null) => {
  const r = planFix(c, { extras, tax });
  return r.ok ? "（断られなかった）" : r.message;
};

describe("直したあとの合計・消費税・振り分け", () => {
  it("送料を足す：合計と税を計算し直し、税抜の額を部品に振り分ける", () => {
    const p = plan(cur([part(1, 2, 9000)]), [ex("shipping", 800)]);
    expect(p).toMatchObject({ total: 18_800, tax: 1_709, removed: [] });
    expect(p.lines.map((l) => [l.id, l.kind, l.unitPrice, l.unitTax, l.alloc])).toEqual([[1, null, 9000, 818, 727], [null, "shipping", 800, 73, 0]]);
  });
  it("値引き・ポイントはプラスで入れてもマイナスの行になり、種類は分かれる。調整はどちらにもできる", () => {
    const p = plan(cur([part(1, 1, 9000)]), [ex("discount", 500), ex("points", 300), ex("adjustment", -1), ex("adjustment", 2)]);
    expect(p.lines.slice(1).map((l) => [l.kind, l.unitPrice])).toEqual([["discount", -500], ["points", -300], ["adjustment", -1], ["adjustment", 2]]);
    expect(p.total).toBe(8_201);
  });
  it("前からある行：変えなければ数や種類もそのまま、変えれば書き換え、なくせば消す", () => {
    const c = cur([part(1, 1, 9000, { alloc: 1455 }), fee(2, 400, { qty: 2 }), fee(3, 800, { description: "手数料" })]);
    const p = plan(c, [ex("shipping", 800, 2), ex("discount", 100)]);
    expect(p.lines[1]).toBe(c.lines[1]);
    expect(p.removed).toEqual([3]);
    expect(plan(c, [ex("shipping", 900, 2), ex("shipping", 800, 3, "手数料")]).lines[1]).toMatchObject({ id: 2, kind: "shipping", qty: 1, unitPrice: 900 });
  });
  it("領収書の消費税を入れたらその額。税だけを直すこともできる", () => {
    const p = plan(cur([part(1, 1, 9000)]), [], 817);
    expect([p.total, p.tax]).toEqual([9000, 817]);
  });
});

describe("断る直し方", () => {
  const c = cur([part(1, 1, 9000)], { matched: 8500 });
  it("照合した額より小さい合計。同じ額まではよい", () => {
    expect(refuse(c, [ex("discount", 501)])).toContain("明細と照合した額（8,500円）より小さくなります");
    expect(plan(c, [ex("discount", 500)]).total).toBe(8500);
  });
  it("変わったところがない・0円以下・消費税が合計より大きい・知らない行", () => {
    expect(refuse(c, [])).toBe("変わったところがありません。");
    expect(refuse(cur([part(1, 1, 9000)]), [ex("discount", 9000)])).toContain("0円以下");
    expect(refuse(c, [], 9001)).toContain("合計より大きく");
    expect(refuse(c, [ex("shipping", 1, 99)])).toContain("ほかの画面で変わっています");
    expect(refuse(c, [ex("shipping", 1, 1)])).toContain("ほかの画面で変わっています"); // 部品の行は変えられない
  });
  it("部品の額を超える値引き。届かない分を閉じた行は、届く数だけで見る", () => {
    expect(refuse(cur([part(1, 2, 1100, { closedQty: 1 })]), [ex("discount", 1320)])).toContain("部品の額（税抜）を超えます");
    expect(plan(cur([part(1, 2, 1100, { closedQty: 1 })]), [ex("discount", 1100)]).lines[0].alloc).toBe(-1000);
  });
});

describe("画面の値の確かめ", () => {
  const ok = { extras: [{ id: 5, kind: "discount", description: "", amount: "１,０００円" }], tax: "", reason: " クーポン " };
  it("全角・カンマ・円を読む。内容が空なら種類の名前にする", () => {
    expect(parseFixInput(ok)).toEqual({ ok: true, value: { extras: [{ id: 5, kind: "discount", description: "値引き", amount: 1000 }], tax: null, reason: "クーポン" } });
    expect(parseFixInput({ ...ok, extras: [{ kind: "adjustment", amount: "−12", description: "端数" }] })).toMatchObject({ ok: true, value: { extras: [{ id: null, amount: -12 }] } });
  });
  it("理由なし・金額でない・マイナスの値引き・0円・知らない種類・小数・壊れた形は断る", () => {
    const bad = (x: Record<string, unknown>) => (parseFixInput({ ...ok, ...x }) as { message?: string }).message;
    const row = (x: Record<string, unknown>) => bad({ extras: [{ ...ok.extras[0], ...x }] });
    expect(bad({ reason: "　" })).toContain("理由");
    expect(bad({ reason: "あ".repeat(201) })).toContain("理由");
    expect(bad({ tax: "abc" })).toContain("消費税");
    expect(bad({ tax: "-1" })).toContain("消費税");
    expect(bad({ extras: "x" })).toContain("読めませんでした");
    expect(row({ amount: "" })).toContain("金額");
    expect(row({ amount: "-100" })).toContain("金額");
    expect(row({ amount: "10.5" })).toContain("金額");
    expect(row({ amount: "0" })).toContain("0円");
    expect(row({ kind: "part" })).toContain("種類");
  });
});
