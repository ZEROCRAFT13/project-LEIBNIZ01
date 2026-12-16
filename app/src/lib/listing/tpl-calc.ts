// 出品台帳のタイトル・SKU・説明文の型（台帳と同じ決め方）。DB を使わないので、そのままテストできる。
//   ・{項目} … バリエーション項目の名前・固定の部品の枠の名前・部品の種類の名前。{項目.code} {項目.amazon} などで書き方を選ぶ
//   ・{シリーズ} {シリーズコード} {保証} {ブランド} と、シリーズの変数。{sku} {title} などは呼ぶ側が渡す
//   ・説明文の [ … {項目} … ] は、中の項目が空なら丸ごと消える。{特長} は構成ごとの文
//   ・AI は使わない（型と台帳のデータだけ）

export type TplPart = { name: string; title: string; amazon: string; code: string; desc: string; cost: number | null; attrs: Record<string, string> };
export type TplSeries = { name: string; code: string; warranty: string; vars: { k: string; v: string }[]; skuTpl: string };
export type ResolverInput = {
  series: TplSeries;
  brand: string;
  /** バリエーション項目（名前・部品・数・数を合計で書く種類か） */
  axes: { name: string; categoryName: string; part: TplPart; qty: number; sum: boolean }[];
  /** 固定の部品の枠（枠の名前・種類の名前） */
  slots: { defName: string; categoryName: string; part: TplPart; qty: number; sum: boolean }[];
  extra?: Record<string, string | number | null | undefined>;
};

/** 「8GB」×2 → 「16GB」。数字で始まらなければ「×2」を添える */
export function qtyText(text: string, n: number, sep?: string): string {
  if (!(n > 1) || text === "") return text;
  const m = /^(\d+(?:\.\d+)?)([\s\S]*)$/.exec(text);
  if (m) return String(Math.round(parseFloat(m[1]) * n * 1000) / 1000) + m[2];
  return text + (sep || "×") + n;
}

const CPU_SPEED: Record<string, number> = { "3400G": 3.7, "5500": 3.6, "5500F": 3.0, "5600": 3.5, "5600X": 3.7, "5700X": 3.4, "5700X3D": 3.0, "5800X3D": 3.4, "7500F": 3.7, "7600": 3.8, "7700": 3.8, "7800X3D": 4.2, "9600X": 3.9, "9700X": 3.8, "9800X3D": 4.7 };
const GPU_SPEC: Record<string, [string, number[]]> = {
  RTX3050: ["GDDR6", [6, 8]], RTX3060: ["GDDR6", [8, 12]], RTX3070: ["GDDR6", [8]], RTX4060: ["GDDR6", [8]], RTX4060TI: ["GDDR6", [8, 16]], RTX5050: ["GDDR6", [8]], RTX5060: ["GDDR7", [8]], RTX5060TI: ["GDDR7", [8, 16]],
  RTX5070: ["GDDR7", [12]], RTX5070TI: ["GDDR7", [16]], RX580: ["GDDR5", [4, 8]], RX7600: ["GDDR6", [8]], RX9050: ["GDDR6", [8]], RX9060XT: ["GDDR6", [8, 16]],
};
const NA_RE = /^\s*(n\s*\/\s*a|n\.a\.?|na|none|null|なし|無し)\s*$/i;
const cpuModel = (t: string) => {
  const m = /Ryzen\s*\d\s*(\d{4}(?:X3D|[A-Z]{1,2})?)(?![A-Za-z0-9])/i.exec(t);
  return m ? m[1].toUpperCase() : "";
};
const gpuModel = (t: string) => {
  const m = /\b(RTX|GTX|RX)\s*-?\s*(\d{3,4})\s*(Ti|XT|SUPER)?(?![A-Za-z0-9])/i.exec(t);
  return m ? (m[1] + m[2] + (m[3] || "")).toUpperCase() : "";
};

/** 名前から読み取れる値（追加の属性に同じ名前があれば、そちらが優先）。読み取れなければ null */
export function derivedProp(p: TplPart, prop: string, n: number, sum: boolean): string | null {
  const src = [p.amazon, p.title, p.name].map((x) => String(x ?? "").normalize("NFKC"));
  const all = src.join(" ");
  const gpu = GPU_SPEC[gpuModel(all)] ?? null;
  if (prop === "ベーススピード") {
    const v = CPU_SPEED[cpuModel(all)];
    return v == null ? null : v.toFixed(1);
  }
  if (prop === "グラフィック種別")
    return gpuModel(all)
      ? "専用"
      : src.some((t) => NA_RE.test(t)) || /内蔵|オンボード|一体型|iGPU|Vega|Radeon\s*(R\d\s*)?Graphics|UHD\s*Graphics|Iris|Intel\s*(HD\s*)?Graphics/i.test(all)
        ? "一体型"
        : null;
  if (prop === "容量" || prop === "容量単位") {
    for (const t of src) {
      const m = /(\d+(?:\.\d+)?)\s*(TB|GB|MB)(?![A-Za-z])/i.exec(t);
      if (m) return prop === "容量" ? String(Math.round(parseFloat(m[1]) * (sum && n > 1 ? n : 1) * 1000) / 1000) : m[2].toUpperCase();
    }
    if (gpu && prop === "容量") return gpu[1].length === 1 ? String(gpu[1][0]) : null;
    if (gpu && prop === "容量単位") return gpu[1].length === 1 || (p.attrs["容量"] != null && p.attrs["容量"] !== "") ? "GB" : null;
    return null;
  }
  if (prop === "メーカー")
    return /ryzen|athlon|radeon|threadripper|\brx\s?\d/i.test(all) ? "AMD" : /\bcore\b|celeron|pentium|xeon|\barc\s?[ab]\d/i.test(all) ? "Intel" : /rtx|gtx|geforce|quadro/i.test(all) ? "NVIDIA" : null;
  if (prop === "ファミリー") {
    const m = /Ryzen\s?Threadripper|Ryzen\s?\d|Core\s?Ultra\s?\d|Core\s?i\d|Athlon|Celeron|Pentium|Xeon/i.exec(all);
    if (!m) return null;
    return m[0]
      .replace(/\s+/g, " ")
      .replace(/^ryzen ?(\d)$/i, "Ryzen $1")
      .replace(/^ryzen ?threadripper$/i, "Ryzen Threadripper")
      .replace(/^core ?i(\d)$/i, "Core i$1")
      .replace(/^core ?ultra ?(\d)$/i, "Core Ultra $1")
      .replace(/^(athlon|celeron|pentium|xeon)$/i, (x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase());
  }
  if (prop === "規格") {
    const m = /G?DDR\d[A-Z]?/i.exec(all);
    return m ? m[0].toUpperCase() : gpu ? gpu[0] : null;
  }
  if (prop === "ソケット") {
    let m = /Ryzen\s?\d\s?(\d)\d{3}/i.exec(all);
    if (m) return +m[1] <= 5 ? "Socket AM4" : "Socket AM5";
    m = /Core\s?i\d[\s-]?(\d{2})\d{3}/i.exec(all);
    if (m) return +m[1] >= 12 && +m[1] <= 14 ? "LGA 1700" : +m[1] >= 10 ? "LGA 1200" : null;
    if (/Core\s?Ultra\s?\d\s?2\d{2}/i.test(all)) return "LGA 1851";
    return null;
  }
  return null;
}

/** 部品の値。qty ＝ 個数、sum ＝ 合計で書く種類（メモリなど）。そうでなければ個数を添える（ファンなど） */
export function partProp(p: TplPart, prop: string | null, qty: number, sum: boolean): string | null {
  const n = qty > 1 ? Math.round(qty) : 1;
  const q = (text: string, sep?: string) => (n === 1 || text === "" ? text : sum ? qtyText(text, n, sep) : text + (sep || "×") + n);
  switch (prop || "title") {
    case "title":
      return q(p.title || p.name);
    case "amazon":
      return q(p.amazon || p.title || p.name);
    case "code":
      return q(p.code || "", "x");
    case "name":
      return p.name;
    case "単体":
      return p.title || p.name;
    case "説明":
      return p.desc || q(p.title || p.name);
    case "数量":
      return String(n);
    case "cost":
      return p.cost == null ? null : String(p.cost * n);
    default: {
      const pr = prop!;
      if (/合計$/.test(pr)) {
        const v = Number(p.attrs[pr.replace(/合計$/, "")]);
        return p.attrs[pr.replace(/合計$/, "")] == null || !Number.isFinite(v) ? null : String(Math.round(v * n * 1000) / 1000);
      }
      if (p.attrs[pr] != null && p.attrs[pr] !== "") return p.attrs[pr];
      return derivedProp(p, pr, n, sum);
    }
  }
}

export function seriesVar(s: TplSeries, brand: string, name: string): string | null {
  switch (name) {
    case "シリーズ":
      return s.name;
    case "シリーズコード":
      return s.code;
    case "保証":
      return s.warranty;
    case "ブランド":
      return brand;
  }
  const v = s.vars.find((x) => x.k === name);
  return v ? v.v : null;
}

export type Resolver = (key: string) => string | null;

export function makeResolver(input: ResolverInput): Resolver {
  const byName = new Map<string, { part: TplPart; qty: number; sum: boolean }>();
  for (const x of input.slots) {
    const e = { part: x.part, qty: x.qty, sum: x.sum };
    byName.set(x.defName, e);
    if (!byName.has(x.categoryName)) byName.set(x.categoryName, e);
  }
  for (const x of input.axes) byName.set(x.name, { part: x.part, qty: x.qty, sum: x.sum });
  return (key) => {
    if (input.extra && Object.prototype.hasOwnProperty.call(input.extra, key)) {
      const v = input.extra[key];
      return v == null ? null : String(v);
    }
    const dot = key.indexOf(".");
    const name = dot < 0 ? key : key.slice(0, dot);
    const prop = dot < 0 ? null : key.slice(dot + 1);
    const e = byName.get(name);
    if (e) return partProp(e.part, prop, e.qty, e.sum);
    if (prop == null) return seriesVar(input.series, input.brand, name);
    return null;
  };
}

/** 型を値にする。値が入らなかった項目を missing に返す */
export function renderTpl(tpl: string, resolve: Resolver): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = String(tpl ?? "")
    .replace(/\{([^{}]+)\}/g, (_m, key: string) => {
      const v = resolve(key.trim());
      if (v == null || v === "") {
        missing.push(key.trim());
        return "";
      }
      return v;
    })
    .replace(/[ 　]{2,}/g, " ")
    .trim();
  return { text, missing };
}

/** SKU の型を値にし、値のない項目で「--」が続かないよう詰める。シリーズコードが続けて2つ並ぶときは1つにする */
export function skuFromTpl(tpl: string, resolve: Resolver, seriesCode: string): string {
  const raw = renderTpl(tpl, resolve).text.replace(/\s+/g, "");
  let segs = raw.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").split("-");
  const c = seriesCode.trim().toUpperCase();
  if (c) segs = segs.filter((x, i) => !(i > 0 && x.toUpperCase() === c && segs[i - 1].toUpperCase() === c));
  return segs.join("-");
}

/** 親 SKU の自動：SKU の型の先頭の固定の文字 ＋ シリーズコード ＋ -PARENT */
export function autoParentSku(code: string, skuTpl: string): string {
  const c = code.trim().replace(/\s+/g, "");
  const pre = (/^[^{]*/.exec(skuTpl) ?? [""])[0].replace(/\s+/g, "");
  return c ? `${pre}${c}-PARENT` : "";
}

// ---------- 説明文 ----------

export type DescTpl = { bullets: string[]; highlight: string; body: string };
export type DescSettings = { bulletLimit: number; highlightLimit: number; bodyLimit: number; bodyBreak: "br" | "keep" | "space" };
export type TextIssue = { level: "error" | "warn"; code: string; message: string };
export type DescView = { bullets: string[]; highlight: string; body: string; bodyText: string; issues: TextIssue[]; empty: boolean; total: number };

export const DESC_RE = /\[([^[\]\n]*\{[^{}\n]+\}[^[\]\n]*)\]|\{([^{}\n]+)\}/g;
const DESC_BAD = /[™®€…†‡¢£¥©±~]/g;
const EMOJI = /\p{Extended_Pictographic}/u;
const len = (t: string) => Array.from(t).length;

/** 説明文（箇条書き5つ・商品のハイライト・商品説明）。known ＝ 使える項目の名前か */
export function descView(d: DescTpl, resolve: Resolver, known: (key: string) => boolean, featRaw: string, st: DescSettings): DescView {
  const tpls = [0, 1, 2, 3, 4].map((i) => String(d.bullets[i] ?? ""));
  if (!tpls.concat([d.highlight, d.body]).some((t) => t.trim())) return { bullets: ["", "", "", "", ""], highlight: "", body: "", bodyText: "", issues: [], empty: true, total: 0 };
  const missing = new Set<string>();
  let needFeat = false;
  let featText: string | null = null;
  const tok = (key: string, opt: boolean): string | null => {
    key = key.trim();
    if (key === "特長") {
      if (featText == null) {
        missing.add(key);
        return null;
      }
      if (!opt) needFeat = true;
      return featText || null;
    }
    const v = resolve(key);
    if (v == null || v === "") {
      if (!opt || !known(key)) missing.add(key);
      return null;
    }
    return v;
  };
  const fill = (text: string, opt: boolean) => {
    let miss = false;
    const out = text.replace(/\{([^{}\n]+)\}/g, (_m, key: string) => {
      const x = tok(key, opt);
      if (x == null) {
        miss = true;
        return "";
      }
      return x;
    });
    return { text: out, miss };
  };
  const line = (t: string): string | null => {
    let dropped = false;
    const text = t.replace(DESC_RE, (_m, inner: string | undefined, key: string | undefined) => {
      if (inner != null) {
        const o = fill(inner, true);
        if (o.miss) {
          dropped = true;
          return "";
        }
        return o.text;
      }
      return tok(key!, false) ?? "";
    });
    return dropped && !text.trim() ? null : text;
  };
  const tidy = (t: string) => t.replace(/[ \t　]{2,}/g, " ").replace(/[ \t　]+\n/g, "\n").trim();
  const multi = (t: string) =>
    tidy(
      String(t)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map(line)
        .filter((x): x is string => x != null)
        .join("\n"),
    ).replace(/\n{3,}/g, "\n\n");
  const one = (t: string) => multi(t).replace(/\s*\n\s*/g, " ");
  featText = one(String(featRaw ?? ""));
  const bullets = tpls.map(one);
  const highlight = one(d.highlight);
  const bodyText = multi(d.body);
  const body = st.bodyBreak === "br" ? bodyText.replace(/\n/g, "<br>") : st.bodyBreak === "space" ? bodyText.replace(/\n+/g, " ") : bodyText;
  const issues: TextIssue[] = [];
  const I = (level: TextIssue["level"], code: string, message: string) => issues.push({ level, code, message });
  if (needFeat && !featText) I("error", "feat", "特長が未入力");
  missing.delete("特長");
  if (/\{\s*特長\s*\}/.test(String(featRaw ?? ""))) I("error", "token", "特長の文の中に {特長} は書けません");
  if (missing.size) I("error", "token", `値が入らない項目：${[...missing].map((k) => `{${k}}`).join(" ")}`);
  bullets.forEach((b, i) => {
    if (st.bulletLimit && len(b) > st.bulletLimit) I("error", "blen", `箇条書き${i + 1}が ${len(b)}文字（上限 ${st.bulletLimit}）`);
  });
  if (st.highlightLimit && len(highlight) > st.highlightLimit) I("error", "hlen", `商品のハイライトが ${len(highlight)}文字（上限 ${st.highlightLimit}）`);
  if (st.bodyLimit && len(body) > st.bodyLimit) I("error", "dlen", `商品説明が ${len(body)}文字（上限 ${st.bodyLimit}）`);
  const total = bullets.reduce((t, b) => t + len(b), 0);
  if (total > 1000) I("warn", "btotal", `箇条書きの合計が ${total}文字（Amazon の目安は合計1,000文字未満）`);
  const text = bullets.join("") + highlight;
  const syms = [...new Set(text.match(DESC_BAD) ?? [])];
  if (syms.length) I("warn", "sym", `Amazon が箇条書きで制限している記号：${syms.join(" ")}`);
  if (EMOJI.test(text.replace(DESC_BAD, ""))) I("warn", "emoji", "絵文字が入っています");
  const dangling = (t: string) => /[/／]$/.test(t);
  bullets.forEach((b, i) => {
    if (dangling(b)) I("warn", "sep", `箇条書き${i + 1}の最後が「/」で終わっています（区切りが1つ余っています）`);
  });
  if (dangling(highlight)) I("warn", "sep", "商品のハイライトの最後が「/」で終わっています（区切りが1つ余っています）");
  if (bodyText.split("\n").some(dangling)) I("warn", "sep", "商品説明に「/」で終わる行があります（区切りが1つ余っています）");
  const nb = bullets.filter(Boolean).length;
  if (nb > 0 && nb < 3) I("warn", "bfew", `箇条書きが ${nb} つ（3つ以上が目安）`);
  return { bullets, highlight, body, bodyText, issues, empty: false, total };
}

/** タイトルと SKU の注意。skuCount ＝ 全シリーズの SKU（親も）の数 */
export function titleSkuIssues(c: { sku: string; title: string; titleMissing: string[] }, skuCount: Map<string, number>, titleLimit: number): TextIssue[] {
  const out: TextIssue[] = [];
  if (!c.sku) out.push({ level: "error", code: "sku", message: "SKU が空" });
  else {
    if (c.sku.length > 40) out.push({ level: "error", code: "skulen", message: "SKU が40文字を超えている" });
    if (/[^\x21-\x7e]/.test(c.sku)) out.push({ level: "error", code: "skuchar", message: "SKU に全角文字か空白が入っている" });
    if ((skuCount.get(c.sku) ?? 0) > 1) out.push({ level: "error", code: "skudup", message: `SKU が重複：${c.sku}` });
  }
  if (c.titleMissing.length) out.push({ level: "error", code: "title", message: `タイトルの型で値が入らない項目：${c.titleMissing.map((k) => `{${k}}`).join(" ")}` });
  const tl = len(c.title);
  if (titleLimit && tl > titleLimit) out.push({ level: "warn", code: "titlelen", message: `タイトルが ${tl}文字（上限 ${titleLimit}）` });
  return out;
}
