// 取り込んだ出品（出品詳細レポート）から、機種と構成の「案」を作る決め方。DB・通信を使わないので、そのままテストできる。
//   ・商品名から読むのは CPU・GPU・メモリ・SSD・OS だけ（ケース・電源などは書かれていないので、人が足す）
//   ・CPU・メモリ・SSD が読め、GPU（なければ「なし」）と再生品かどうかまで同じ出品は、1つの機種にまとめる
//     （FBA と自社出荷の出品を1つずつ。同じ出荷方法が2つあれば、機種を分ける）
//   ・CPU も GPU も読めないものは「部品の出品」（ポーチなど）。中身の枠は人が足す
//   ・読むのはプログラム（正規表現）。AI には読ませない（ルール5。型番の数字を取りちがえないように）

export type ListingSpec = {
  /** 例: "Ryzen 5 5500"、"Core i5-12400F" */
  cpu: string | null;
  /** 例: "RTX 3050"、"RX 6600"、"RTX 5070 Ti" */
  gpu: string | null;
  memoryGb: number | null;
  ssdGb: number | null;
  /** 例: "Windows 11 Home"、"Windows 11"（エディションが書かれていなければ） */
  os: string | null;
  /** 認定再生品・中古の部品を使っている（同じ構成でも別の機種にする） */
  refurb: boolean;
  pc: boolean;
};

export type SourceListing = {
  sellerSku: string;
  asin: string;
  itemName: string;
  fulfillment: "fba" | "fbm";
  price: number | null;
};

export type SlotPlan = { slot: "CPU" | "GPU" | "MEMORY" | "SSD" | "OS"; category: "cpu" | "gpu" | "memory" | "ssd" | "os"; label: string; partModelIds: number[] };

export type SkuProposal = {
  /** 案を指す鍵（出品のセラー SKU を並べたもの）。画面のボタンはこれで送る */
  key: string;
  code: string;
  name: string;
  kind: "pc" | "parts";
  listPrice: number | null;
  fulfillment: "fba" | "fbm" | "both";
  fba: SourceListing | null;
  fbm: SourceListing | null;
  spec: ListingSpec;
  slots: SlotPlan[];
  /** 注意（読めなかったもの・型番が見つからないもの） */
  notes: string[];
  /** 似た機種がもうある（まとめて作るときは作らない。1件ずつなら作れる） */
  similar: string | null;
};

export type PartModelLite = { id: number; category: string; maker: string; modelNo: string; name: string };

const nfkc = (s: string) => s.normalize("NFKC");
const MEMORY_SIZES = new Set([4, 8, 12, 16, 24, 32, 48, 64, 96, 128]);

type Hit = { label: string; re: RegExp; end: number };

function findCpu(s: string): Hit | null {
  let m = /Ryzen\s*([3579])\s*(?:PRO\s*)?(\d{4,5}[A-Z0-9]{0,3})(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const model = m[2].toUpperCase();
    return { label: `Ryzen ${m[1]} ${model}`, re: new RegExp(`Ryzen\\s*${m[1]}\\s*(?:PRO\\s*)?${model}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  m = /Core\s*Ultra\s*([3579])\s*(\d{3}[A-Z]{0,2})(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const model = m[2].toUpperCase();
    return { label: `Core Ultra ${m[1]} ${model}`, re: new RegExp(`Ultra\\s*${m[1]}\\s*${model}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  m = /(?:Core\s*)?(?<![0-9A-Za-z])(i[3579])\s*[-‐ ]?\s*(\d{4,5}[A-Z]{0,2})(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const tier = m[1].toLowerCase();
    const model = m[2].toUpperCase();
    return { label: `Core ${tier}-${model}`, re: new RegExp(`${tier}\\s*[-‐ ]?\\s*${model}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  return null;
}

function findGpu(s: string): Hit | null {
  let m = /(?<![0-9A-Za-z])(RTX|GTX)\s*-?\s*(\d{4})(\s*Ti)?(\s*SUPER)?(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const ti = m[3] ? " Ti" : "";
    const sup = m[4] ? " SUPER" : "";
    const series = m[1].toUpperCase();
    // 「RTX 5060」の型番に「RTX 5060 Ti」を入れないよう、後ろに Ti・SUPER が続かないことも見る
    const tail = `${ti ? "\\s*Ti" : "(?!\\s*Ti)"}${sup ? "\\s*SUPER" : "(?!\\s*SUPER)"}`;
    return { label: `${series} ${m[2]}${ti}${sup}`, re: new RegExp(`${series}\\s*-?\\s*${m[2]}${tail}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  m = /(?<![0-9A-Za-z])(?:Radeon\s*)?RX\s*-?\s*(\d{4})(\s*(?:XTX|XT|GRE))?(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const suf = m[2] ? ` ${m[2].trim().toUpperCase()}` : "";
    const tail = suf ? `\\s*${suf.trim()}` : "(?!\\s*(?:XTX|XT|GRE))";
    return { label: `RX ${m[1]}${suf}`, re: new RegExp(`RX\\s*-?\\s*${m[1]}${tail}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  m = /(?<![0-9A-Za-z])Arc\s*([AB]\d{3})(?![0-9A-Za-z])/i.exec(s);
  if (m) {
    const model = m[1].toUpperCase();
    return { label: `Arc ${model}`, re: new RegExp(`Arc\\s*${model}(?![0-9A-Za-z])`, "i"), end: m.index + m[0].length };
  }
  return null;
}

function findMemory(s: string, gpuEnd: number | null): number | null {
  const explicit =
    /(?:メモリ|DDR[45](?:-\d{4})?|RAM)\s*[:：]?\s*(\d{1,3})\s*GB/i.exec(s) ?? /(\d{1,3})\s*GB\s*(?:\([^)]*\)\s*)?(?:メモリ|DDR[45]|RAM)/i.exec(s);
  if (explicit && MEMORY_SIZES.has(Number(explicit[1]))) return Number(explicit[1]);
  for (const m of s.matchAll(/(?<![0-9.])(\d{1,3})\s*GB(?!\s*(?:SSD|HDD|NVMe|M\.2|eMMC))/gi)) {
    const n = Number(m[1]);
    if (!MEMORY_SIZES.has(n)) continue;
    // GPU のすぐ後ろの「8GB」はビデオメモリ
    if (gpuEnd !== null && m.index! >= gpuEnd && m.index! - gpuEnd <= 3) continue;
    // 「8GB×2」の 8 は1枚の容量。その後の合計を探す
    if (/^\s*[x×*]\s*\d/i.test(s.slice(m.index! + m[0].length))) continue;
    return n;
  }
  return null;
}

function findSsd(s: string): number | null {
  for (const m of s.matchAll(/(?<![0-9.])(\d(?:\.\d)?)\s*TB|(?<![0-9.])(\d{3,4})\s*GB/gi)) {
    const after = s.slice(m.index! + m[0].length, m.index! + m[0].length + 6);
    if (/HDD/i.test(after)) continue;
    const gb = m[1] ? Math.round(Number(m[1]) * 1000) : Number(m[2]);
    if (gb >= 120) return gb;
  }
  return null;
}

function findOs(s: string): string | null {
  const m = /Windows\s*(11|10)\s*(Pro|Home)?/i.exec(s);
  if (!m) return null;
  return `Windows ${m[1]}${m[2] ? ` ${m[2][0].toUpperCase()}${m[2].slice(1).toLowerCase()}` : ""}`;
}

export function ssdLabel(gb: number): string {
  return gb >= 1000 && gb % 1000 === 0 ? `${gb / 1000}TB` : gb >= 1000 ? `${(gb / 1000).toFixed(1)}TB` : `${gb}GB`;
}

/** 商品名から構成を読む */
export function parseSpec(itemName: string): ListingSpec {
  const s = nfkc(itemName);
  const cpu = findCpu(s);
  const gpu = findGpu(s);
  const pc = !!(cpu || gpu);
  return {
    cpu: cpu?.label ?? null,
    gpu: gpu?.label ?? null,
    memoryGb: pc ? findMemory(s, gpu?.end ?? null) : null,
    ssdGb: pc ? findSsd(s) : null,
    os: pc ? findOs(s) : null,
    refurb: /再生|リファービッシュ|リファビッシュ|中古|refurbished/i.test(s),
    pc,
  };
}

/** 型番の候補：部品マスタのうち、種類が同じで、メーカー・型番・名前に読んだ型番が（前後の別の型番を含まずに）書かれているもの */
export function matchPartModels(category: "cpu" | "gpu" | "os", label: string, models: PartModelLite[]): number[] {
  const s = nfkc(label);
  let re: RegExp | null = null;
  if (category === "cpu") re = findCpu(s)?.re ?? null;
  else if (category === "gpu") re = findGpu(s)?.re ?? null;
  else {
    const m = /Windows (11|10) (Pro|Home)$/.exec(s);
    if (m) re = new RegExp(`Windows\\s*${m[1]}\\s*${m[2]}`, "i");
  }
  if (!re) return [];
  return models.filter((p) => p.category === category && re.test(nfkc(`${p.maker} ${p.modelNo} ${p.name}`))).map((p) => p.id);
}

/** セラー SKU から機種コード（英大文字・数字・ハイフン、3〜30文字）を作る。使っているコードとぶつかれば -2、-3… を付ける */
export function codeFromSellerSku(sellerSku: string, used: Set<string>, asin: string): string {
  let base = nfkc(sellerSku)
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^A-Z0-9]+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  if (base.length < 3) base = `AMZ-${asin}`;
  let code = base;
  for (let i = 2; used.has(code); i++) code = `${base.slice(0, 30 - String(i).length - 1).replace(/-+$/, "")}-${i}`;
  used.add(code);
  return code;
}

const specKey = (x: ListingSpec) =>
  x.pc && x.cpu && x.memoryGb && x.ssdGb ? [x.cpu, x.gpu ?? "-", x.memoryGb, x.ssdGb, x.refurb ? "R" : ""].join("|").toUpperCase() : null;

function pcName(itemName: string, x: ListingSpec): string {
  const head = /ゲーミング/.test(itemName) ? "ゲーミングPC" : "PC";
  const parts = [x.cpu, x.gpu, x.memoryGb ? `メモリ${x.memoryGb}GB` : null, x.ssdGb ? `SSD ${ssdLabel(x.ssdGb)}` : null].filter(Boolean);
  return `${head} ${parts.join(" / ")}${x.refurb ? "（再生部品）" : ""}`.slice(0, 100);
}

/**
 * 出品から機種の案を作る。
 * listings … 機種にまだひもづいておらず、販売中で、親 ASIN ではなく、既存の機種への提案もない出品
 * existing … 今ある機種（コードがぶつからないように。名前から読んだ構成が同じなら「似た機種」として知らせる）
 */
export function proposeSkus(listings: SourceListing[], existing: { code: string; name: string }[], models: PartModelLite[]): SkuProposal[] {
  const used = new Set(existing.map((k) => k.code.toUpperCase()));
  const existingByKey = new Map<string, string>();
  for (const k of existing) {
    const key = specKey(parseSpec(k.name));
    if (key && !existingByKey.has(key)) existingByKey.set(key, k.code);
  }
  // 同じ構成をまとめる（読めないものは1つずつ）
  const groups = new Map<string, { spec: ListingSpec; items: SourceListing[] }>();
  for (const l of [...listings].sort((a, b) => a.sellerSku.localeCompare(b.sellerSku))) {
    const spec = parseSpec(l.itemName);
    const key = specKey(spec) ?? `SKU:${l.sellerSku}`;
    const g = groups.get(key);
    if (g) g.items.push(l);
    else groups.set(key, { spec, items: [l] });
  }
  const out: SkuProposal[] = [];
  for (const [key, g] of groups) {
    // 1つの機種には、FBA と自社出荷の出品を1つずつ
    const buckets: { fba: SourceListing | null; fbm: SourceListing | null }[] = [];
    for (const l of g.items) {
      const b = buckets.find((x) => x[l.fulfillment] === null);
      if (b) b[l.fulfillment] = l;
      else buckets.push(l.fulfillment === "fba" ? { fba: l, fbm: null } : { fba: null, fbm: l });
    }
    for (const b of buckets) {
      const items = [b.fba, b.fbm].filter((x): x is SourceListing => x !== null);
      // 機種コード・名前は FBA の出品から（なければ自社出荷）
      const first = (b.fba ?? b.fbm)!;
      const code = codeFromSellerSku(first.sellerSku, used, first.asin);
      const spec = g.spec;
      const notes: string[] = [];
      const slots: SlotPlan[] = [];
      if (spec.pc) {
        const add = (slot: SlotPlan["slot"], category: SlotPlan["category"], label: string | null, match: boolean) => {
          if (!label) return;
          const ids = match ? matchPartModels(category as "cpu" | "gpu" | "os", label, models) : [];
          slots.push({ slot, category, label, partModelIds: ids });
        };
        add("CPU", "cpu", spec.cpu, true);
        add("GPU", "gpu", spec.gpu, true);
        add("MEMORY", "memory", spec.memoryGb ? `${spec.memoryGb}GB` : null, false);
        add("SSD", "ssd", spec.ssdGb ? ssdLabel(spec.ssdGb) : null, false);
        add("OS", "os", spec.os, true);
        const unread = [!spec.cpu && "CPU", !spec.memoryGb && "メモリ", !spec.ssdGb && "SSD", !spec.os && "OS"].filter(Boolean);
        if (unread.length > 0) notes.push(`商品名から読めなかった：${unread.join("・")}`);
        if (!spec.gpu) notes.push("GPU が書かれていません（内蔵グラフィックスなら、そのままで構いません）");
        const noModel = slots.filter((s) => s.partModelIds.length === 0).map((s) => s.slot);
        if (noModel.length > 0) notes.push(`型番は人が選ぶ枠：${noModel.join("・")}`);
        if (key.startsWith("SKU:")) notes.push("構成を読み切れないので、ほかの出品とはまとめていません");
      } else {
        notes.push("部品の出品として作ります。中身（例：FAN を3個）の枠は、機種の画面で足してください");
      }
      out.push({
        key: items.map((x) => x.sellerSku).sort().join(","),
        code,
        name: spec.pc ? pcName(first.itemName, spec) : nfkc(first.itemName).replace(/\s+/g, " ").trim().slice(0, 100),
        kind: spec.pc ? "pc" : "parts",
        listPrice: (b.fba ?? b.fbm)!.price ?? b.fbm?.price ?? null,
        fulfillment: b.fba && b.fbm ? "both" : b.fba ? "fba" : "fbm",
        fba: b.fba,
        fbm: b.fbm,
        spec,
        slots,
        notes,
        similar: spec.pc && !key.startsWith("SKU:") ? (existingByKey.get(key) ?? null) : null,
      });
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.code.localeCompare(b.code));
}

/** 販売中か（英語・日本語のレポートの両方） */
export function isActiveStatus(status: string | null): boolean {
  return status !== null && /^(active|出品中|アクティブ|販売中)$/i.test(status.trim());
}
