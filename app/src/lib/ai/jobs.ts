// ローカルLLMの仕事の種類ごとの決まり（プロンプトの版・個人情報を含むか・入力の組み立て・結果の確かめ方）。
// プロンプトはコードの中で版を付けて持ち、使うときに core.prompts に同じ名前・版で残す（中身がちがえば止める）。
// 結果（result）には個人情報を入れない。種類ごとに決めた項目だけを残す。

import type { PoolClient } from "pg";
import {
  clipText,
  MAX_IMAGE_BYTES,
  parseDocumentReading,
  READ_DOCUMENT_FORMAT,
  READABLE_IMAGES,
} from "@/lib/ai/read-document-calc";
import { AI_DRAFT_NOTE, MAIL_SHOPS, MAX_MAIL_CHARS, parseLineHint, parseOrderMailReading, READ_ORDER_MAIL_FORMAT, shopInfoOf, UNKNOWN_SHOP_PREFIX } from "@/lib/ai/read-order-mail-calc";
import { PART_CATEGORIES, type LineHint } from "@/lib/order-mail";
import { pdfText } from "@/lib/documents";
import { readMailText, syncDraftTodo } from "@/lib/gmail/import";
import { looksLikeShopMail, normalizeMailText } from "@/lib/order-mail";
import { clearOwnSaleMail, isOwnSaleMail, OWN_SALE_DETAIL } from "@/lib/own-sale-mail";
import { insertDraft } from "@/lib/purchase-drafts";
import { applyWaitingMailEvents } from "@/lib/purchase-mail-events";
import { todayJst } from "@/lib/format";
import { loadFile } from "@/lib/storage";
import { replyDraftJob } from "@/lib/pii/reply-draft-job";
import { classifyMailJob } from "@/lib/pii/sales-job";

export type Prompt = { name: string; version: number; body: string };

export type BuiltJob = {
  /** images：画像（base64）。画像を読めるモデルに渡す */
  messages: { role: "system" | "user"; content: string; images?: string[] }[];
  /** Ollama の format（JSON スキーマ）。形を縛る */
  format: Record<string, unknown>;
};

/** 結果を確かめられなかった理由（形のちがいではなく、Gmail に届かないなど）。やり直しの理由として残す */
export class AcceptError extends Error {}

export type JobKind = {
  kind: string;
  prompt: Prompt;
  containsPii: boolean;
  /** 入力を組み立てる。読めない（元のデータがない・形式に対応していない）ときは理由を返す（その仕事は失敗にする） */
  build(c: PoolClient, job: { subjectType: string; subjectId: number }): Promise<BuiltJob | { error: string }>;
  /** 出力を確かめて、残す結果（個人情報なし）を返す。形がちがえば null */
  accept(c: PoolClient, job: { subjectType: string; subjectId: number }, output: unknown): Promise<Record<string, unknown> | null>;
  /** 呼び出しの記録（core.ai_calls）ができたあとに、結果と記録をひもづける（なくてよい） */
  linkCall?(c: PoolClient, job: { subjectType: string; subjectId: number }, result: Record<string, unknown>, callId: number): Promise<void>;
};

// ---------- 動作確認（ping）：決まったダミーの問い合わせを分類させる ----------

const PING_CATEGORIES = ["delivery", "defect", "return", "other"] as const;

export const PING_PROMPT: Prompt = {
  name: "ping_classify",
  version: 1,
  body: [
    "あなたはパソコン販売店の問い合わせを分類する係です。",
    "問い合わせを読み、次のどれか1つに分類して JSON だけを返してください。",
    "delivery：配送・到着についての問い合わせ",
    "defect：故障・不具合",
    "return：返品・交換の希望",
    "other：そのほか",
  ].join("\n"),
};

/** 個人情報を含まない、作ったダミーの問い合わせ（答えは delivery） */
const PING_INPUT = "先週注文したパソコンがまだ届きません。いつごろ届くか教えてください。";

const ping: JobKind = {
  kind: "ping",
  prompt: PING_PROMPT,
  containsPii: false,
  async build() {
    return {
      messages: [
        { role: "system", content: PING_PROMPT.body },
        { role: "user", content: PING_INPUT },
      ],
      format: {
        type: "object",
        properties: { category: { type: "string", enum: [...PING_CATEGORIES] } },
        required: ["category"],
      },
    };
  },
  async accept(_c, _job, output) {
    const category = (output as { category?: unknown } | null)?.category;
    if (typeof category !== "string" || !(PING_CATEGORIES as readonly string[]).includes(category)) return null;
    return { category, expected: "delivery", correct: category === "delivery" };
  },
};

// ---------- 書類の読み取り：日付・取引先・金額・インボイス登録番号・種類 ----------

export const READ_DOCUMENT_PROMPT: Prompt = {
  name: "read_document",
  version: 1,
  body: [
    "あなたは会社の経理の係です。渡された書類（領収書・請求書・納品書など）に書いてある値を読み取り、JSON だけを返してください。",
    "kind：書類の種類。receipt（領収書・レシート）、invoice（請求書）、delivery_note（納品書）、quote（見積書）、warranty_card（保証書）、other（そのほか）",
    "issued_on：発行日（YYYY-MM-DD）。書いていなければ null",
    "counterparty：書類を出した会社・お店の名前（宛名ではない）。分からなければ null",
    "total_amount：税込の合計金額（円、整数）。書いてある合計をそのまま読み、自分で計算しない。分からなければ null",
    "invoice_reg_no：インボイスの登録番号（T と13桁の数字）。書いていなければ null",
    "推測で埋めず、書いていない値は null にしてください。",
  ].join("\n"),
};

const DOCUMENT_FIELDS = { issuedOn: "issued_on", counterparty: "counterparty", amount: "amount", invoiceRegNo: "invoice_reg_no" } as const;

const readDocument: JobKind = {
  kind: "read_document",
  prompt: READ_DOCUMENT_PROMPT,
  containsPii: true, // 宛名・住所などが入りうる（ローカルLLMだけで扱う）
  async build(c, job) {
    const r = await c.query<{ storage_uri: string; mime_type: string; review_status: string; byte_size: number }>(
      `SELECT storage_uri, mime_type, review_status, byte_size FROM core.documents WHERE id = $1`,
      [job.subjectId],
    );
    const d = r.rows[0];
    if (!d) return { error: "その書類はありません" };
    if (d.review_status === "done") return { error: "もう確認済みの書類です" };
    const system = { role: "system" as const, content: READ_DOCUMENT_PROMPT.body };
    if (d.mime_type === "application/pdf") {
      const text = clipText(await pdfText(await loadFile(d.storage_uri)));
      if (text.length < 20) return { error: "文字のない PDF（スキャンしたもの）は、まだ読めません" };
      return { messages: [system, { role: "user", content: `次の書類の文字を読んでください。\n---\n${text}` }], format: READ_DOCUMENT_FORMAT };
    }
    if (READABLE_IMAGES.includes(d.mime_type)) {
      if (d.byte_size > MAX_IMAGE_BYTES) return { error: "画像が大きすぎます（8MB まで）" };
      const bytes = await loadFile(d.storage_uri);
      return {
        messages: [system, { role: "user", content: "この画像の書類を読んでください。", images: [Buffer.from(bytes).toString("base64")] }],
        format: READ_DOCUMENT_FORMAT,
      };
    }
    return { error: "この形式のファイル（iPhone の HEIC など）は、まだ読めません" };
  },
  async accept(c, job, output) {
    const reading = parseDocumentReading(output, todayJst());
    if (!reading) return null;
    const r = await c.query<{ kind: string; issued_on: string | null; counterparty: string | null; amount: number | null; invoice_reg_no: string | null; review_status: string }>(
      `SELECT kind, issued_on, counterparty, amount, invoice_reg_no, review_status FROM core.documents WHERE id = $1 FOR UPDATE`,
      [job.subjectId],
    );
    const cur = r.rows[0];
    // 読んでいる間に人が確認済みにしたら、何も変えない
    if (!cur || cur.review_status === "done") return { filled: [], note: "確認済みだったので入れなかった" };
    // 空いている項目だけに入れる（人が入れた値は書き換えない）
    const filled: string[] = [];
    const values: Record<string, unknown> = {};
    const current: Record<string, unknown> = { issuedOn: cur.issued_on, counterparty: cur.counterparty, amount: cur.amount, invoiceRegNo: cur.invoice_reg_no };
    for (const [key, col] of Object.entries(DOCUMENT_FIELDS)) {
      const v = reading[key as keyof typeof DOCUMENT_FIELDS];
      if (v !== null && current[key] === null) {
        values[col] = v;
        filled.push(col);
      }
    }
    if (reading.kind && reading.kind !== "other" && (cur.kind === "other" || cur.kind === "photo")) {
      values.kind = reading.kind;
      filled.push("kind");
    }
    await c.query(
      `UPDATE core.documents
          SET kind = coalesce($2, kind), issued_on = coalesce($3::date, issued_on), counterparty = coalesce($4, counterparty),
              amount = coalesce($5::bigint, amount), invoice_reg_no = coalesce($6, invoice_reg_no),
              ai_read_at = now(), ai_fields = ARRAY(SELECT DISTINCT unnest(ai_fields || $7::text[]) ORDER BY 1)
        WHERE id = $1`,
      [job.subjectId, values.kind ?? null, values.issued_on ?? null, values.counterparty ?? null, values.amount ?? null, values.invoice_reg_no ?? null, filled],
    );
    // 結果には、どの項目を入れたかだけを残す（値は書類の画面で見る）
    return { filled };
  },
};

/** ゲートウェイが今扱える仕事（足すまでは列に残ったまま） */
// ---------- 読めなかったショップのメール：注文確認メールから仕入れの下書きを作る ----------

export const READ_ORDER_MAIL_PROMPT: Prompt = {
  name: "read_order_mail",
  version: 4,
  body: [
    "あなたはパソコン部品を仕入れる会社の係です。ショップから届いたメールを読み、書いてある値を JSON だけで返してください。",
    "mail_type：注文を受け付けた・確定したメールなら order、発送・出荷のお知らせなら shipping、配達済み・お届け済みのお知らせなら delivered、そのほか（広告など）は other",
    "order_no：ショップの注文番号（書いてあるとおり）。なければ null",
    "ordered_on：注文日（YYYY-MM-DD）。なければ null",
    "payment：支払い方法。card（クレジットカード）、bank（銀行振込）、cod（代金引換）、cash（現金）、other（そのほか）。分からなければ null",
    "total：お支払いの合計金額（税込・円・整数）。書いてある合計をそのまま読む",
    "tax：うち消費税（円・整数）。書いていなければ null",
    "lines：注文の明細。商品ごとに description（商品名・型番）、qty（数量）、unit_price（税込の単価。なければ null）、line_total（税込の金額）、kind（商品は item、送料・手数料は fee）",
    "lines の商品ごとに、is_pc_part（パソコンの部品なら true。CPU・グラボ・マザーボード・メモリ・SSD・電源・CPUクーラー・ケース・ケースファン・OS。工具・梱包材・ケーブル・消耗品・送料などは false）、category（cpu・gpu・motherboard・memory・ssd・psu・cooler・case・fan・os・other のどれか）、maker（メーカー名。分からなければ null）、model_no（商品名に書いてある型番をそのまま。なければ null）も入れてください",
    "shop_name：メールを送ってきたショップの名前（メールに書いてあるとおり）。分からなければ null",
    "1通のメールに注文が2つ以上あるとき（注文番号が2つ以上）：1つ目の注文を order_no・ordered_on・payment・total・tax・lines に、2つ目からを other_orders に同じ形で入れてください。1つだけなら other_orders は空にしてください",
    "shipments：発送のお知らせの荷物。荷物ごとに order_no（その荷物の注文番号）、carrier（yamato＝ヤマト運輸、sagawa＝佐川急便、japanpost＝日本郵便、seino＝西濃運輸、amazon＝Amazon の配送、other＝そのほか）、tracking_no（追跡番号・伝票番号・送り状番号）",
    "金額と番号は書いてあるとおりに読み、自分で計算したり作ったりしないでください。書いていない値は推測で埋めず null にしてください。",
    "お届け先・ご注文者の名前・住所・電話番号・メールアドレスは、どの項目にも入れないでください。",
    "order のときは shipments を空に、shipping のときは lines を空にしてください。delivered と other のときは lines と shipments を空にしてください。",
  ].join("\n"),
};

type GmailRow = { message_id: string; shop: string | null; result: string; received_at: Date | null };

const MAIL_TYPE_LABEL = { shipping: "発送の知らせ", delivered: "配達済みの知らせ" } as const;

const readOrderMail: JobKind = {
  kind: "read_order_mail",
  prompt: READ_ORDER_MAIL_PROMPT,
  containsPii: true, // 宛名・住所が入ったメール（ローカルLLMだけで扱う）
  async build(c, job) {
    const row = (await c.query<GmailRow>(`SELECT message_id, shop, result, received_at FROM core.gmail_messages WHERE id = $1`, [job.subjectId])).rows[0];
    if (!row) return { error: "そのメールの記録はありません" };
    if (row.result !== "error") return { error: "もう読めているメールです" };
    const mail = await readMailText(row.message_id);
    if (!mail.ok) return { error: mail.error };
    // 自社の販売の知らせには、お客様の宛名・住所が入っていることがあるので、AI に渡さない
    if (await isOwnSaleMail(c, mail.text)) {
      await clearOwnSaleMail(c, row.message_id, 0);
      return { error: OWN_SALE_DETAIL };
    }
    const shop = row.shop ?? looksLikeShopMail(mail.text);
    if (!shop) return { error: "ショップのメールではありません" };
    if (!row.shop) await c.query(`UPDATE core.gmail_messages SET shop = $2 WHERE id = $1`, [job.subjectId, shop]);
    const text = clipText(normalizeMailText(mail.text), MAX_MAIL_CHARS);
    return {
      messages: [
        { role: "system", content: READ_ORDER_MAIL_PROMPT.body },
        {
          role: "user",
          content: `ショップ：${MAIL_SHOPS[shop] ? shop : `不明（送り主：${shop.startsWith(UNKNOWN_SHOP_PREFIX) ? shop.slice(1) : shop}）`}\n次のメールを読んでください。\n---\n${text}`,
        },
      ],
      format: READ_ORDER_MAIL_FORMAT,
    };
  },
  async accept(c, job, output) {
    const row = (
      await c.query<GmailRow>(`SELECT message_id, shop, result, received_at FROM core.gmail_messages WHERE id = $1 FOR UPDATE`, [job.subjectId])
    ).rows[0];
    if (!row || !row.shop) return null;
    // 読んでいる間に、ほかの読み込みで読めていたら何もしない
    if (row.result !== "error") return { note: "もう読めていたので何もしなかった" };
    // 番号が本当に書いてあるかを確かめるため、もう一度 Gmail から読む（本文は持っていない）
    const mail = await readMailText(row.message_id);
    if (!mail.ok) throw new AcceptError(mail.error);
    if (await isOwnSaleMail(c, mail.text)) {
      await clearOwnSaleMail(c, row.message_id, 0);
      return { mailType: "other" };
    }
    const reading = parseOrderMailReading(
      output,
      row.shop,
      row.received_at ? todayJst(row.received_at) : null,
      todayJst(),
      normalizeMailText(mail.text),
    );
    if (!reading) return null;
    if (reading.mailType === "other") {
      await c.query(`UPDATE core.gmail_messages SET ai_read_at = now(), detail = $2 WHERE id = $1`, [
        job.subjectId,
        `${row.shop}のメール。AI の見立てでは、注文・発送のメールではない`,
      ]);
      return { mailType: "other" };
    }
    if (reading.mailType === "shipping" || reading.mailType === "delivered") {
      const label = MAIL_TYPE_LABEL[reading.mailType];
      if (reading.events.length === 0) {
        await c.query(`UPDATE core.gmail_messages SET ai_read_at = now(), detail = $2 WHERE id = $1`, [
          job.subjectId,
          `${row.shop}の${label}（AI の見立て）。注文番号・追跡番号がメールに見つからないので、手で登録してください`,
        ]);
        return { mailType: reading.mailType, events: 0, dropped: reading.dropped };
      }
      const info = shopInfoOf(row.shop, null);
      // 決まったショップでなければ、送り主のドメインで自動で作った仕入先を探す（注文のメールで作った仕入先と同じ名前にする）
      const byDomain = row.shop.startsWith(UNKNOWN_SHOP_PREFIX)
        ? (await c.query<{ name: string }>(`SELECT name FROM core.suppliers WHERE website = $1 ORDER BY id LIMIT 1`, [row.shop.slice(1)])).rows[0]?.name
        : undefined;
      const supplierName = byDomain ?? info.supplierName;
      for (const e of reading.events) {
        await c.query(
          `INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at, by_ai)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true) ON CONFLICT DO NOTHING`,
          [row.message_id, info.parser, supplierName, e.orderNo, e.event, e.carrier, e.trackingNo, row.received_at ?? new Date()],
        );
      }
      const shipped = reading.events.filter((e) => e.event === "shipped").length;
      await c.query(`UPDATE core.gmail_messages SET result = 'shipping', ai_read_at = now(), detail = $2 WHERE id = $1`, [
        job.subjectId,
        `${row.shop}：AI が読んだ${shipped > 0 ? `発送の知らせ（${shipped}個口）` : "配達済みの知らせ"}`,
      ]);
      // 見つかった仕入れに反映する（下書きのままなら、確定されるのを待つ）
      await applyWaitingMailEvents(c);
      return { mailType: reading.mailType, events: reading.events.length, dropped: reading.dropped };
    }
    if (reading.mailType !== "order") return null; // ここには来ない（型を絞るため）
    // 1通に注文が2つ以上なら注文ごとに下書きを作る（2つ目からは「#2」…を付ける）
    for (const [i, extra] of reading.orders.slice(1).entries()) {
      await insertDraft(c, null, extra, "email", `gmail:${row.message_id}#${i + 2}`);
    }
    const d = await insertDraft(c, null, reading.order, "email", `gmail:${row.message_id}`);
    if (!d.ok) {
      await c.query(`UPDATE core.gmail_messages SET result = 'duplicate', ai_read_at = now(), detail = $2 WHERE id = $1`, [
        job.subjectId,
        `AI が読んだ：${d.message}`.slice(0, 200),
      ]);
      return { mailType: "order", duplicate: true };
    }
    await c.query(
      `UPDATE core.gmail_messages SET result = 'draft', draft_id = $2, ai_read_at = now(), detail = 'AI が読んで仕入れを作る' WHERE id = $1`,
      [job.subjectId, d.id],
    );
    await syncDraftTodo(c);
    // 結果には件数だけ（商品名・金額は下書きにだけ置く）
    return {
      mailType: "order",
      draftId: d.id,
      lines: reading.order.lines.length,
      ...(reading.orders.length > 1 ? { orders: reading.orders.length } : {}),
      dropped: reading.dropped,
      issues: reading.order.issues.filter((i) => i !== AI_DRAFT_NOTE).length,
    };
  },
};


// ---------- 後仕入れの自動化：仕入れの明細を「PC の部品か・種類・メーカー・型番」に仕分ける ----------
//   入れるのは商品名と数量だけ（宛名・住所は入らない）。結果は下書きの line_hints に入れ、次の自動の確定で使う

export const CLASSIFY_PURCHASE_LINES_PROMPT: Prompt = {
  name: "classify_purchase_lines",
  version: 1,
  body: [
    "あなたはパソコンを組み立てる会社の係です。ショップで買った商品の一覧を見て、商品ごとに JSON だけで答えてください。",
    "lines：商品ごとに index（与えた番号）、is_pc_part（パソコンの部品なら true。CPU・グラボ・マザーボード・メモリ・SSD・電源・CPUクーラー・ケース・ケースファン・OS。工具・梱包材・ケーブル・消耗品・事務用品などは false）、category（cpu・gpu・motherboard・memory・ssd・psu・cooler・case・fan・os・other）、maker（メーカー名。分からなければ null）、model_no（商品名に書いてある型番をそのまま。なければ null）",
    "型番は商品名に書いてあるものだけを使い、作らないでください。",
  ].join("\n"),
};

const CLASSIFY_FORMAT = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          is_pc_part: { type: "boolean" },
          category: { type: "string", enum: [...PART_CATEGORIES] },
          maker: { type: ["string", "null"] },
          model_no: { type: ["string", "null"] },
        },
        required: ["index", "is_pc_part", "category", "maker", "model_no"],
      },
    },
  },
  required: ["lines"],
} as const;

const classifyPurchaseLines: JobKind = {
  kind: "classify_purchase_lines",
  prompt: CLASSIFY_PURCHASE_LINES_PROMPT,
  containsPii: false,
  async build(c, job) {
    const d = (await c.query<{ lines: { description: string; qty: number; kind: string }[]; status: string }>(`SELECT lines, status FROM core.purchase_drafts WHERE id = $1`, [job.subjectId])).rows[0];
    if (!d || d.status !== "open") return { error: "その下書きはもう閉じています" };
    const list = d.lines.map((l, i) => (l.kind === "item" ? `${i}. ${l.description}（${l.qty}個）` : null)).filter(Boolean);
    if (list.length === 0) return { error: "商品の明細がありません" };
    return {
      messages: [
        { role: "system", content: CLASSIFY_PURCHASE_LINES_PROMPT.body },
        { role: "user", content: `次の商品を仕分けてください。\n${list.join("\n")}` },
      ],
      format: CLASSIFY_FORMAT,
    };
  },
  async accept(c, job, output) {
    const d = (await c.query<{ lines: { description: string; kind: string }[]; status: string }>(`SELECT lines, status FROM core.purchase_drafts WHERE id = $1 FOR UPDATE`, [job.subjectId])).rows[0];
    if (!d || d.status !== "open") return { note: "下書きはもう閉じていた" };
    const o = (output ?? {}) as { lines?: unknown };
    if (!Array.isArray(o.lines)) return null;
    const hints: (LineHint | null)[] = d.lines.map(() => null);
    for (const raw of o.lines.slice(0, 200)) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const i = typeof r.index === "number" && Number.isInteger(r.index) ? r.index : -1;
      if (i < 0 || i >= d.lines.length || d.lines[i].kind !== "item") continue;
      hints[i] = parseLineHint(r, d.lines[i].description);
    }
    const missing = d.lines.filter((l, i) => l.kind === "item" && !hints[i]).length;
    if (missing > 0) return null; // 足りなければもう一度
    await c.query(`UPDATE core.purchase_drafts SET line_hints = $2 WHERE id = $1`, [job.subjectId, JSON.stringify(hints)]);
    return { lines: hints.filter(Boolean).length, parts: hints.filter((h) => h?.isPart).length };
  },
};

export const JOB_KINDS: Record<string, JobKind> = { ping, read_document: readDocument, read_order_mail: readOrderMail, draft_reply: replyDraftJob, classify_mail: classifyMailJob, classify_purchase_lines: classifyPurchaseLines };

export function supportedKinds(): string[] {
  return Object.keys(JOB_KINDS);
}
