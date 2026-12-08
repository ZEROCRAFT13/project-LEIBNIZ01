// 部品の型番・仕入先の入力の確かめ
import { describe, expect, it } from "vitest";
import { formatThousandths, isValidJan, parsePartModelInput, parseSupplierInput, parseThousandths } from "./master-calc";

describe("JANコード", () => {
  it.each([
    ["4006381333931", true], // 13桁
    ["73513537", true], // 8桁
    ["2000000000015", true], // ダミーデータのもの
    ["4006381333932", false], // 最後の1桁がちがう（読み間違い・打ち間違い）
    ["400638133393", false], // 12桁
    ["ABCDEFGH", false],
  ])("%s → %s", (code, ok) => {
    expect(isValidJan(code)).toBe(ok);
  });
});

describe("部品の型番の入力", () => {
  const good = {
    category: "gpu",
    maker: " メーカーA ",
    modelNo: "rtx5070-a12g",
    name: "GeForce RTX 5070 12GB",
    janCode: "4006-3813-33931",
    serialRequired: "on",
    keepBox: "on",
    makerWarrantyMonths: "２４",
    provisionalCost: "98,000円",
    boxVolume: "１８.５",
    boxWeight: "1.25",
  };

  it("そろえて返す（型番は大文字、全角数字は半角、JANのハイフンは取る）", () => {
    expect(parsePartModelInput(good)).toEqual({
      ok: true,
      value: {
        category: "gpu",
        maker: "メーカーA",
        modelNo: "RTX5070-A12G",
        name: "GeForce RTX 5070 12GB",
        janCode: "4006381333931",
        serialRequired: true,
        keepBox: true,
        makerWarrantyMonths: 24,
        provisionalCost: 98000,
        boxVolumeMl: 18500,
        boxWeightG: 1250,
        active: true,
      },
    });
  });

  it("チェックボックスを外したものは false。空の項目は null", () => {
    const r = parsePartModelInput({ ...good, serialRequired: undefined, keepBox: undefined, janCode: "", makerWarrantyMonths: "", provisionalCost: "" });
    expect(r.ok && r.value).toMatchObject({ serialRequired: false, keepBox: false, janCode: null, makerWarrantyMonths: null, provisionalCost: null });
  });

  it("「使っている」を外すと使わないにできる（変更のとき）", () => {
    const r = parsePartModelInput({ ...good, active: undefined, id: "3" });
    expect(r.ok && r.value.active).toBe(true); // active の欄がない（追加のとき）は使う
    const r2 = parsePartModelInput({ ...good, active: "" });
    expect(r2.ok && r2.value.active).toBe(false);
  });

  it.each([
    [{ category: "toaster" }, "種類を選んでください。"],
    [{ maker: " " }, "メーカーを入れてください（60文字まで）。"],
    [{ modelNo: "" }, "型番を入れてください（60文字まで）。"],
    [{ name: "x".repeat(101) }, "名前を入れてください（100文字まで）。"],
    [{ janCode: "4006381333932" }, "JANコードが正しくありません（8桁か13桁。最後の1桁が合いません）。"],
    [{ makerWarrantyMonths: "1年" }, "メーカー保証は月数（0〜240）で入れてください。"],
    [{ makerWarrantyMonths: "300" }, "メーカー保証は月数（0〜240）で入れてください。"],
    [{ provisionalCost: "-100" }, "仮の単価は税抜の円（0〜10,000,000）で入れてください。"],
    [{ provisionalCost: "98000.5" }, "仮の単価は税抜の円（0〜10,000,000）で入れてください。"],
    [{ provisionalCost: "20000000" }, "仮の単価は税抜の円（0〜10,000,000）で入れてください。"],
  ])("%o → 「%s」", (patch, message) => {
    const r = parsePartModelInput({ ...good, ...patch });
    expect(!r.ok && r.errors).toContain(message);
  });
});

describe("仕入先の入力", () => {
  const good = {
    name: " Joshin ",
    kind: "shop",
    invoiceRegNo: "t-1234567890123",
    website: "https://joshin.example/top",
    rmaContact: "",
    notes: "  ",
  };

  it("そろえて返す", () => {
    expect(parseSupplierInput(good)).toEqual({
      ok: true,
      value: {
        name: "Joshin",
        kind: "shop",
        invoiceRegNo: "T1234567890123",
        website: "https://joshin.example/top",
        rmaContact: null,
        notes: null,
      },
    });
  });

  it.each([
    [{ name: "" }, "仕入先の名前を入れてください（60文字まで）。"],
    [{ kind: "bank" }, "種類を選んでください。"],
    [{ invoiceRegNo: "T123" }, "インボイス登録番号は「T」と13桁の数字です。"],
    [{ website: "javascript:alert(1)" }, "サイトのURLは https:// から入れてください。"],
    [{ website: "joshin.example" }, "サイトのURLは https:// から入れてください。"],
    [{ notes: "x".repeat(501) }, "メモが長すぎます（500文字まで）。"],
  ])("%o → 「%s」", (patch, message) => {
    const r = parseSupplierInput({ ...good, ...patch });
    expect(!r.ok && r.errors).toContain(message);
  });
});

describe("箱の容積・重さ（L・kg を mL・g の整数に）", () => {
  it("小数3桁までを1000倍の整数にする。空は null。全角も読む", () => {
    expect(parseThousandths("1.5", 1000)).toEqual({ ok: true, value: 1500 });
    expect(parseThousandths("０．３５", 1000)).toEqual({ ok: true, value: 350 });
    expect(parseThousandths("60", 1000)).toEqual({ ok: true, value: 60000 });
    expect(parseThousandths("0.001", 1000)).toEqual({ ok: true, value: 1 });
    expect(parseThousandths(" ", 1000)).toEqual({ ok: true, value: null });
    expect(parseThousandths(undefined, 1000)).toEqual({ ok: true, value: null });
  });

  it("0・マイナス・小数4桁・上限を超える値は断る", () => {
    for (const bad of ["0", "-1", "1.2345", "1000.001", "abc", "1.2.3"]) expect(parseThousandths(bad, 1000)).toEqual({ ok: false });
    expect(parseThousandths("1000", 1000)).toEqual({ ok: true, value: 1000000 });
  });

  it("画面に出すときは余分な 0 を付けない", () => {
    expect(formatThousandths(1500)).toBe("1.5");
    expect(formatThousandths(60000)).toBe("60");
    expect(formatThousandths(1)).toBe("0.001");
    expect(formatThousandths(null)).toBe("");
  });

  it("型番の入力でおかしな値ならエラーを出す", () => {
    const r = parsePartModelInput({ category: "fan", maker: "M", modelNo: "F1", name: "ファン", boxVolume: "0", boxWeight: "x" });
    expect(r).toEqual({
      ok: false,
      errors: ["箱の容積は L で入れてください（小数3桁まで、1000 L まで）。", "箱の重さは kg で入れてください（小数3桁まで、1000 kg まで）。"],
    });
  });
});
