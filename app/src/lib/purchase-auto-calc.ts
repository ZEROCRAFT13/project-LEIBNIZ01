import { createHash } from "node:crypto";
import { modelKey } from "@/lib/ai/read-order-mail-calc";
import type { LineHint, PartCat } from "@/lib/order-mail";

// 後仕入れの自動化の決め方（DB を使わない）。注文のメールから読んだ明細を、部品の型番・部品以外に振り分ける。
//   ・まず「ショップの商品名 → 型番」の覚え（確定したときに覚えたもの）
//   ・次に AI の見立ての型番と、登録してある部品の型番を比べる（そろえた形で同じもの）
//   ・なければ、PC の部品なら新しい部品を作る。部品でなければ「部品以外」（経費）

export type DraftLineIn = { description: string; qty: number; unitPrice: number | null; lineTotal: number; kind: "item" | "fee"; itemKey: string; hint?: LineHint };
export type ModelRow = { id: number; maker: string; modelNo: string; category: string };
export type LineDecision =
  | { kind: "part"; partModelId: number; via: "alias" | "model" }
  | { kind: "new_part"; maker: string; modelNo: string; name: string; category: PartCat; serialRequired: boolean }
  | { kind: "other"; reason: "fee" | "not_part" };

/** シリアルを組立のときに読む種類（読まない：ケース・ファン・OS・クーラー・そのほか） */
const SERIAL = new Set<PartCat>(["cpu", "gpu", "motherboard", "memory", "ssd", "psu"]);

export function decideLines(
  lines: DraftLineIn[],
  hints: (LineHint | null)[],
  aliases: Map<string, number>,
  models: ModelRow[],
): { decisions: LineDecision[]; needHints: boolean } {
  const byKey = new Map<string, ModelRow[]>();
  for (const m of models) {
    const k = modelKey(m.modelNo);
    if (k.length >= 3) byKey.set(k, [...(byKey.get(k) ?? []), m]);
  }
  let needHints = false;
  const decisions: LineDecision[] = lines.map((l, i) => {
    if (l.kind === "fee") return { kind: "other", reason: "fee" };
    const alias = aliases.get(l.itemKey);
    if (alias) return { kind: "part", partModelId: alias, via: "alias" };
    const hint = l.hint ?? hints[i] ?? null;
    if (!hint) {
      needHints = true;
      return { kind: "other", reason: "not_part" };
    }
    if (!hint.isPart) return { kind: "other", reason: "not_part" };
    if (hint.modelNo) {
      const hit = (byKey.get(modelKey(hint.modelNo)) ?? []).filter((m) => !hint.maker || modelKey(m.maker) === modelKey(hint.maker) || m.maker === "不明");
      if (hit.length === 1) return { kind: "part", partModelId: hit[0].id, via: "model" };
    }
    // 商品名に、登録してある部品の型番（6文字以上）がそのまま1つだけ入っていれば、それにする
    const desc = modelKey(l.description);
    const inName = models.filter((m) => modelKey(m.modelNo).length >= 6 && desc.includes(modelKey(m.modelNo)) && m.category === hint.category);
    if (inName.length === 1) return { kind: "part", partModelId: inName[0].id, via: "model" };
    return {
      kind: "new_part",
      maker: (hint.maker ?? "不明").slice(0, 60),
      modelNo: (hint.modelNo ?? l.description).slice(0, 60),
      name: l.description.slice(0, 100),
      category: hint.category,
      serialRequired: SERIAL.has(hint.category),
    };
  });
  return { decisions, needHints };
}

/** 注文番号がメールにないとき：受け取った日と、メールの記録から作る（同じメールなら同じ番号） */
export function fallbackOrderNo(sourceRef: string | null, day: string): string {
  const h = createHash("sha256").update(sourceRef ?? day).digest("hex").slice(0, 6).toUpperCase();
  return `MAIL-${day.replace(/-/g, "")}-${h}`;
}
