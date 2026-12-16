// 受信箱（F2・P2）：営業メールの除外の決め方。DB・通信を使わないので、そのままテストできる。
//   ・ルールで点数を付け、はっきりしたものだけルールで除外する。迷うものはローカルLLMに聞く
//   ・注文番号・管理番号を含むもの、既存のお客様・仕入先・前に返信した相手・「受信箱に戻す」をした送り主は除外しない（守る）
//   ・除外の理由は決まった言葉だけ（core.conversations.spam_reason）。メールの文面は入れない

export const SPAM_REASONS = {
  human: "人が迷惑メールにした",
  blocked: "ルール：前に迷惑メールにした送り主",
  unsubscribe: "ルール：配信停止の案内があるメール",
  salesWords: "ルール：営業でよく使う言葉が多い",
  aiSales: "AI：営業・宣伝",
  aiSeminar: "AI：セミナー・イベントの案内",
  aiNewsletter: "AI：メルマガ・お知らせ",
  aiRecruit: "AI：採用・人材の売り込み",
  aiWeb: "AI：Web・SEO・システムの売り込み",
} as const;

export type SalesHeaders = { listUnsubscribe?: string; precedence?: string; listId?: string; subject: string };

const UNSUB_WORDS = /配信停止|配信解除|配信を停止|メール(マガジン|配信)の(停止|解除)|メールマガジン|メルマガ|unsubscribe|opt[- ]?out/i;
const SALES_WORDS = [
  /ご提案/, /ご案内/, /セミナー|ウェビナー|webinar/i, /無料(相談|診断|トライアル)/, /資料(請求|ダウンロード)/, /SEO|集客|リード獲得|営業代行/i,
  /業務効率化|DX推進|コスト削減/, /導入事例/, /お打ち合わせ|オンライン(面談|商談)/, /人材紹介|採用支援/, /広告運用(代行)?/, /キャンペーン実施中|期間限定/,
];

export type SalesScore = { score: number; reason: string | null };

/** ルールの点数。3点以上ならルールで除外、1〜2点はローカルLLMに聞く、0点は受信箱に残す */
export function salesScore(h: SalesHeaders, body: string): SalesScore {
  let score = 0;
  let reason: string | null = null;
  if (h.listUnsubscribe?.trim()) {
    score += 2;
    reason = SPAM_REASONS.unsubscribe;
  }
  if (/^(bulk|list|junk)$/i.test(h.precedence?.trim() ?? "") || h.listId?.trim()) score += 1;
  const text = `${h.subject}\n${body}`.slice(0, 20_000);
  if (UNSUB_WORDS.test(text)) {
    score += 2;
    reason ??= SPAM_REASONS.unsubscribe;
  }
  const words = SALES_WORDS.filter((re) => re.test(text)).length;
  if (words >= 2) {
    score += 2;
    reason ??= SPAM_REASONS.salesWords;
  } else if (words === 1) score += 1;
  return { score, reason };
}

export type Protection = {
  hasRefs: boolean;
  isCustomer: boolean;
  isSupplier: boolean;
  repliedBefore: boolean;
  allowed: boolean;
  ongoing: boolean;
};

export type SalesDecision = { kind: "keep" } | { kind: "spam"; reason: string } | { kind: "ask_ai" };

/** 新しい Gmail の会話を、残す・除外する・AI に聞く のどれにするか */
export function salesDecision(p: Protection, blocked: boolean, s: SalesScore): SalesDecision {
  if (p.hasRefs || p.isCustomer || p.isSupplier || p.repliedBefore || p.allowed || p.ongoing) return { kind: "keep" };
  if (blocked) return { kind: "spam", reason: SPAM_REASONS.blocked };
  if (s.score >= 3) return { kind: "spam", reason: s.reason ?? SPAM_REASONS.salesWords };
  return { kind: "ask_ai" };
}

/** 仕入先のサイト（https://www.dospara.co.jp/ など）のドメイン。送り主のアドレスがそのドメインか、その下なら仕入先 */
export function supplierDomain(website: string | null): string | null {
  if (!website) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, "");
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export function fromSupplier(address: string, domains: string[]): boolean {
  const d = address.toLowerCase().split("@")[1] ?? "";
  return domains.some((s) => d === s || d.endsWith(`.${s}`));
}

// ---------- ローカルLLM（迷うものだけ） ----------

export const CLASSIFY_PROMPT = {
  name: "inbox_classify_mail",
  version: 1,
  body: [
    "あなたは、パソコンを組み立てて販売している小さな店の、問い合わせ用のメールを仕分ける係です。",
    "届いたメール（件名と本文）を読み、次のどれか1つに分けて JSON だけを返してください。",
    "inquiry：お客様・取引先からの問い合わせや連絡（注文・故障・修理・返品・見積・購入前の質問・仕入れや取引の連絡など）",
    "sales：商品やサービスの営業・宣伝",
    "seminar：セミナー・展示会・イベントの案内",
    "newsletter：メールマガジン・定期的なお知らせ",
    "recruit：採用・人材紹介の売り込み",
    "web：Web 制作・SEO・広告運用・システム導入の売り込み",
    "迷ったら inquiry にしてください（お客様の問い合わせを落とさないため）。",
  ].join("\n"),
};

export const CLASSIFY_FORMAT = {
  type: "object",
  properties: { category: { type: "string", enum: ["inquiry", "sales", "seminar", "newsletter", "recruit", "web"] } },
  required: ["category"],
} as const;

const AI_REASON: Record<string, string> = {
  sales: SPAM_REASONS.aiSales,
  seminar: SPAM_REASONS.aiSeminar,
  newsletter: SPAM_REASONS.aiNewsletter,
  recruit: SPAM_REASONS.aiRecruit,
  web: SPAM_REASONS.aiWeb,
};

/** AI の答え：除外するなら理由、残すなら null。形がちがえば undefined */
export function classifyResult(output: unknown): { category: string; reason: string | null } | undefined {
  const c = (output as { category?: unknown } | null)?.category;
  if (typeof c !== "string") return undefined;
  if (c === "inquiry") return { category: c, reason: null };
  return AI_REASON[c] ? { category: c, reason: AI_REASON[c] } : undefined;
}

export function classifyInput(subject: string, body: string): string {
  const b = body.trim();
  return `件名：${subject.replace(/\s+/g, " ").slice(0, 200) || "（なし）"}\n本文：\n${b.length > 3000 ? `${b.slice(0, 3000)}…（以下略）` : b}`;
}
