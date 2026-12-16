// 出品用の部品（例：RTX 5060、B550 (AM4)、DDR4 16GB）に合う型番（部品マスタ）の候補を出す。DB を使わないので、そのままテストできる。
//   ・CPU・GPU・OS は、型番の決まった読み方で（「RTX 5060」に「RTX 5060 Ti」を入れない）
//   ・ほかは、名前の英数字のかたまり（数字を含むものを1つ以上）がすべて型番・名前に入っているもの
//   ・候補は人が見て選ぶ（自動ではひもづけない）

import { matchPartModels, type PartModelLite } from "@/lib/amazon/listing-skus-calc";

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/(\d)\s+(GB|TB|W|MM)\b/g, "$1$2");

export function suggestPartModels(part: { name: string; titleText?: string }, partCategory: string, models: PartModelLite[]): number[] {
  const same = models.filter((m) => m.category === partCategory);
  if (partCategory === "cpu" || partCategory === "gpu" || partCategory === "os") {
    for (const label of [part.name, part.titleText ?? ""]) {
      if (!label) continue;
      const ids = matchPartModels(partCategory, label, same);
      if (ids.length > 0) return ids;
    }
    if (partCategory !== "os") return [];
  }
  const tokens = [...new Set(norm(part.name).split(/[^A-Z0-9.]+/).filter((t) => t.length >= 2))];
  if (!tokens.some((t) => /\d/.test(t))) return [];
  const res = tokens.map((t) => new RegExp(`(?<![A-Z0-9])${t.replace(/\./g, "\\.")}(?![A-Z0-9])`));
  return same.filter((m) => {
    const text = norm(`${m.maker} ${m.modelNo} ${m.name}`);
    return res.every((re) => re.test(text));
  }).map((m) => m.id);
}
