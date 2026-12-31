// 受信箱の返信の下書きを、ローカルLLMに作らせるときの決め方（DB・通信を使わないので、そのままテストできる）。
//   ・お客様の文面（個人情報）を含むので、ローカルLLMだけに渡す（ルール3）。Claude API には送らない
//   ・日付（保証の期限など）はプログラムが計算して渡す。モデルには計算させない（ルール5）
//   ・下書きは人が確かめて直し、「承認して送る」を押したときだけ送る（ルール4）。モデルには約束・金額・日付を決めさせない
import { ymd } from "@/lib/format";
import { unitStatusLabel } from "@/lib/labels";
import { normalizeReplyBody } from "@/lib/pii/reply-calc";

export type DraftPrompt = { name: string; version: number; body: string };

export const REPLY_DRAFT_PROMPT: DraftPrompt = {
  name: "inbox_reply_draft",
  version: 1,
  body: [
    "あなたは、パソコンを組み立てて販売している小さな店の、問い合わせ対応の係です。",
    "お客様とのやり取りと、店の記録（個体・注文）を読み、店からの返信の下書きを日本語で書いてください。下書きは店の人が確かめて直してから送ります。",
    "",
    "書き方：",
    "- ていねいな言葉で、短く分かりやすく。最初に「お問い合わせいただき、ありがとうございます。」のようなお礼を書く",
    "- 宛名は「お客様」とする。名前は書かない",
    "- 最後は「どうぞよろしくお願いいたします。」で終える。店の名前・署名・担当者名は書かない（店の人が付ける）",
    "- 故障・不具合なら、まず確かめてほしいこと（電源ケーブル・コンセント・モニターのケーブルなど、一般的なもの）を1〜3つ挙げ、症状をくわしく聞く",
    "- 管理番号（ZB- で始まる番号。本体の背面のシールにある）が分からないときは、教えてほしいと書く",
    "",
    "してはいけないこと：",
    "- 返金・交換・無償修理・値引き・送料の負担を約束しない。「確認してご連絡します」とする",
    "- 金額・日付・期間を自分で計算したり、作ったりしない。店の記録に書いてある日付だけを使う",
    "- 店の記録にないこと（在庫・出荷の予定・部品の型番など）を作らない",
    "- URL・メールアドレス・電話番号・ほかの店やサイトの案内を書かない",
    "",
    "答えは JSON だけで、reply（返信の本文。改行は \\n）を返してください。",
  ].join("\n"),
};

export const REPLY_DRAFT_FORMAT = {
  type: "object",
  properties: { reply: { type: "string" } },
  required: ["reply"],
} as const;

export const DRAFT_MAX_CHARS = 2000;
const MSG_MAX_CHARS = 1500;
const TOTAL_MAX_CHARS = 6000;

export type DraftContext = {
  channel: "amazon" | "gmail" | "page" | "line";
  subject: string;
  messages: { direction: "in" | "out"; at: Date; text: string }[];
  unit: { mgmtNo: string; skuName: string; status: string; warrantyStart: string | null; warrantyEnd: string | null } | null;
  order: { orderNo: string; isFba: boolean; /** 直販の注文の、いまの段階（お客様のページに出ているもの） */ progress?: string; orderedAt: Date | null; deliveredAt: Date | null } | null;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…（以下略）` : s);

/** モデルに渡す文（店の記録と、やり取り）。古いやり取りは、長すぎれば落とす（新しいものを残す） */
export function buildDraftInput(ctx: DraftContext, today: string): string {
  const head: string[] = [
    `今日：${today}`,
    ctx.channel === "amazon"
      ? "チャネル：Amazon の購入者とのメッセージ（Amazon の決まりで、URL・メールアドレス・電話番号・ほかのサイトの案内は書けない）"
      : ctx.channel === "page"
        ? ctx.unit === null
          ? "チャネル：ご注文のページ（お客様は、下の注文のページから書いている。注文番号は聞かなくてよい）"
          : "チャネル：製品のページ（お客様は、下の個体のページから書いている。管理番号は聞かなくてよい）"
        : ctx.channel === "line"
          ? "チャネル：LINE のトーク（スマホで読まれるので、短く書く。件名・署名・メールの形式の書き出しは付けない）"
          : "チャネル：メール",
    `件名：${clip(ctx.subject.replace(/\s+/g, " "), 200) || "（なし）"}`,
  ];
  if (ctx.unit) {
    const { warrantyStart: start, warrantyEnd: until } = ctx.unit; // 計算は core.v_unit_warranty
    head.push(
      `店の記録・個体：管理番号 ${ctx.unit.mgmtNo}、機種 ${ctx.unit.skuName}、状態 ${unitStatusLabel[ctx.unit.status] ?? ctx.unit.status}` +
        (start ? `、お客様への発送日 ${start}` : "") +
        (until ? `、保証の期限 ${until}（${until >= today ? "保証期間内" : "保証期間外"}）` : "、保証の期限は分からない"),
    );
  } else {
    head.push("店の記録・個体：見つかっていない（管理番号が分からない）");
  }
  if (ctx.order) {
    head.push(
      `店の記録・注文：注文番号 ${ctx.order.orderNo}、${ctx.order.isFba ? "Amazon から発送" : "店から発送"}` +
        (ctx.order.orderedAt ? `、注文日 ${ymd(ctx.order.orderedAt)}` : "") +
        (ctx.order.deliveredAt ? `、配達日 ${ymd(ctx.order.deliveredAt)}` : "") +
        (ctx.order.progress ? `、いまの段階 ${ctx.order.progress}` : ""),
    );
  }
  const lines = ctx.messages.map((m) => `[${m.direction === "in" ? "お客様" : "店"} ${ymd(m.at)}]\n${clip(m.text.trim(), MSG_MAX_CHARS)}`);
  const kept: string[] = [];
  let total = 0;
  for (const l of lines.reverse()) {
    if (kept.length > 0 && total + l.length > TOTAL_MAX_CHARS) break;
    kept.unshift(l);
    total += l.length;
  }
  return [...head, "", `これまでのやり取り（古い順${kept.length < ctx.messages.length ? "。古いものは省いた" : ""}）：`, ...kept].join("\n");
}

/** モデルの答えを確かめる。本文として使えなければ null */
export function parseDraftOutput(output: unknown): string | null {
  const reply = (output as { reply?: unknown } | null)?.reply;
  if (typeof reply !== "string") return null;
  const t = normalizeReplyBody(reply.replace(/\\n/g, "\n"));
  return t && t.length <= DRAFT_MAX_CHARS ? t : null;
}
