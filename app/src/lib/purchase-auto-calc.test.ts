// 後仕入れの自動化：明細の振り分け（DB なし。商品名・型番は作ったダミー）
import { describe, expect, it } from "vitest";
import { parseLineHint } from "@/lib/ai/read-order-mail-calc";
import { decideLines, fallbackOrderNo, type DraftLineIn } from "@/lib/purchase-auto-calc";

const L = (description: string, kind: "item" | "fee" = "item", itemKey = description): DraftLineIn => ({ description, qty: 1, unitPrice: 1000, lineTotal: 1000, kind, itemKey });
const models = [
  { id: 1, maker: "TESTMAKER", modelNo: "TM-RTX5070-12G", category: "gpu" },
  { id: 2, maker: "不明", modelNo: "AB123456", category: "ssd" },
];

describe("明細の振り分け", () => {
  it("覚えた商品名 → AI の型番 → 商品名の型番 の順。送料は部品以外。見立てがなければ待つ", () => {
    const lines = [
      L("送料", "fee"),
      L("覚えた商品", "item", "k-known"),
      L("TESTMAKER TM-RTX5070-12G グラボ"),
      L("SSD 1TB AB123456 テスト"),
      L("新しい CPU TCPU-999X"),
      L("ドライバーセット"),
      L("見立てのない商品"),
    ];
    const hints = [
      null,
      null,
      { isPart: true, category: "gpu" as const, maker: "TESTMAKER", modelNo: "TM-RTX5070-12G" },
      { isPart: true, category: "ssd" as const, maker: null, modelNo: null },
      { isPart: true, category: "cpu" as const, maker: "テストCPU社", modelNo: "TCPU-999X" },
      { isPart: false, category: "other" as const, maker: null, modelNo: null },
      null,
    ];
    const r = decideLines(lines, hints, new Map([["k-known", 9]]), models);
    expect(r.needHints).toBe(true);
    expect(r.decisions).toEqual([
      { kind: "other", reason: "fee" },
      { kind: "part", partModelId: 9, via: "alias" },
      { kind: "part", partModelId: 1, via: "model" },
      { kind: "part", partModelId: 2, via: "model" },
      { kind: "new_part", maker: "テストCPU社", modelNo: "TCPU-999X", name: "新しい CPU TCPU-999X", category: "cpu", serialRequired: true },
      { kind: "other", reason: "not_part" },
      { kind: "other", reason: "not_part" },
    ]);
    expect(decideLines([L("ケースファン")], [{ isPart: true, category: "fan", maker: null, modelNo: null }], new Map(), []).decisions[0]).toMatchObject({
      kind: "new_part",
      maker: "不明",
      modelNo: "ケースファン",
      serialRequired: false,
    });
  });

  it("AI の見立て：型番は商品名にあるものだけ。部品かどうかが分からなければ null", () => {
    expect(parseLineHint({ is_pc_part: true, category: "gpu", maker: "X", model_no: "TM-RTX5070" }, "TESTMAKER TM-RTX5070 12G")).toEqual({ isPart: true, category: "gpu", maker: "X", modelNo: "TM-RTX5070" });
    expect(parseLineHint({ is_pc_part: true, category: "gpu", maker: "X", model_no: "ZZZ-999" }, "TESTMAKER TM-RTX5070")).toMatchObject({ modelNo: null });
    expect(parseLineHint({ is_pc_part: true, category: "nope", maker: null, model_no: null }, "x")).toMatchObject({ category: "other" });
    expect(parseLineHint({ category: "gpu" }, "x")).toBeNull();
  });

  it("注文番号がないとき：同じメールなら同じ番号", () => {
    expect(fallbackOrderNo("gmail:abc", "2026-12-21")).toMatch(/^MAIL-20261221-[0-9A-F]{6}$/);
    expect(fallbackOrderNo("gmail:abc", "2026-12-21")).toBe(fallbackOrderNo("gmail:abc", "2026-12-21"));
    expect(fallbackOrderNo("gmail:abd", "2026-12-21")).not.toBe(fallbackOrderNo("gmail:abc", "2026-12-21"));
  });
});

describe("商品名から部品の種類の見当", () => {
  it("よくある商品名", async () => {
    const { guessCategory } = await import("@/lib/purchase-auto-calc");
    expect(guessCategory("ID-COOLING SE-904-XT BLACK")).toBe("cooler");
    expect(guessCategory("CoolerMaster Hyper 212 3DHP Black MAY-T2HP-217PK-R1")).toBe("cooler");
    expect(guessCategory("PNY M280CS1031-1TB-CL (M.2 2280 Gen3 1TB)")).toBe("ssd");
    expect(guessCategory("Biwin RU100 BMU43232UD-D22BG (DDR4 PC4-25600 16GB 2枚組)")).toBe("memory");
    expect(guessCategory("MSI H810M GAMING WIFI6E (H810 1851 MicroATX)")).toBe("motherboard");
    expect(guessCategory("Intel Core Ultra 5 250KF Plus")).toBe("cpu");
    expect(guessCategory("玄人志向 GG-RTX5060-E8GB/OC")).toBe("gpu");
    expect(guessCategory("梱包用 OPPテープ")).toBeNull();
  });
});
