import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { MAIL_SHOPS, SHOP_OF_PARSER, UNKNOWN_SHOP_PREFIX } from "@/lib/ai/read-order-mail-calc";
import { enqueueOrderMailJob, syncDraftTodo } from "@/lib/gmail/import";
import { splitLineTotal, type LineHint } from "@/lib/order-mail";
import { decideLines, fallbackOrderNo, type DraftLineIn, type LineDecision } from "@/lib/purchase-auto-calc";
import { PAYMENT_METHODS, splitTax10, type LineInput, type PaymentMethod } from "@/lib/purchase-calc";
import { PurchaseError, insertPurchase } from "@/lib/purchasing";

// 後仕入れの自動化（代表の決定：読めたら全部自動で確定）。
//   注文のメール → 下書き（決まった形で読む・AI が読む）→ ここで自動で確定して仕入れにする → 届いたらバーコードで紐づける
//   ・仕入先がなければ作る（自動で作った印。決まったショップ以外は送り主のドメインを website に残し、発送のメールと結びつける）
//   ・明細：覚えた商品名 → 型番の見立て → なければ部品を作る（自動で作った印）。PC の部品でないものは「部品以外」
//   ・部品が1つもない注文（工具・梱包材など）は仕入れにせず、経費に回す（支払いの明細は「経費」で区分する）
//   ・合計がメールと合わなくても確定し（明細の合計にする）、直すように ToDo を出す
//   ・見立てがない明細があれば、明細の仕分けの仕事（AI）を積んで待つ
//   どれも「システム」の操作として監査ログに残り、下書きの auto_note に理由を残す

const MISMATCH_TODO = "purchase-auto:mismatch";
const MIXED_TODO = "purchase-auto:mixed";
const MAX_PER_RUN = 50;

type DraftRow = {
  id: number;
  source_ref: string | null;
  parser: string;
  supplier_id: number | null;
  supplier_name: string | null;
  supplier_order_no: string | null;
  ordered_on: string | null;
  payment_method: string | null;
  total_amount: number | null;
  tax_amount: number | null;
  lines: DraftLineIn[];
  line_hints: (LineHint | null)[] | null;
  created_at: Date;
};

export type AutoResult = { confirmed: number; expense: number; waiting: number; duplicate: number; failed: number };

/** 開いている、メールから作った下書きを、自動で確定する */
export async function runPurchaseAutomation(): Promise<AutoResult> {
  const out: AutoResult = { confirmed: 0, expense: 0, waiting: 0, duplicate: 0, failed: 0 };
  // 決まった形で読んだが明細か合計が読めていない下書き（前の読み方で作ったもの）は、AI に読み直させる
  await withActor({ kind: "system" }, (c) => resendIncompleteDrafts(c));
  const ids = await query<{ id: number }>(`SELECT id::int AS id FROM core.purchase_drafts WHERE status = 'open' AND source = 'email' ORDER BY id LIMIT $1`, [MAX_PER_RUN]);
  for (const { id } of ids) {
    try {
      const r = await withActor({ kind: "system" }, (c) => autoConfirmDraft(c, id));
      out[r] += 1;
    } catch (e) {
      out.failed += 1;
      await withActor({ kind: "system" }, (c) =>
        c.query(`UPDATE core.purchase_drafts SET auto_note = $2 WHERE id = $1`, [id, `自動で確定できませんでした：${e instanceof Error ? e.message : "不明なエラー"}`.slice(0, 500)]),
      );
    }
  }
  // 確かめる下書きが残っていなければ、下書きの ToDo を閉じる
  await withActor({ kind: "system" }, (c) => syncDraftTodo(c));
  return out;
}

/** 下書きを1つ自動で確定する（呼ぶ側のトランザクションの中で） */
export async function autoConfirmDraft(c: PoolClient, draftId: number): Promise<"confirmed" | "expense" | "waiting" | "duplicate"> {
  const d = (
    await c.query<DraftRow>(
      `SELECT id::int AS id, source_ref, parser, supplier_id::int AS supplier_id, supplier_name, supplier_order_no, to_char(ordered_on, 'YYYY-MM-DD') AS ordered_on,
              payment_method, total_amount::int AS total_amount, tax_amount::int AS tax_amount, lines, line_hints, created_at
         FROM core.purchase_drafts WHERE id = $1 AND status = 'open' FOR UPDATE`,
      [draftId],
    )
  ).rows[0];
  if (!d) throw new PurchaseError("この下書きは、もう確定したか捨てられています。");

  // 仕入先（なければ作る）
  const supplierId = d.supplier_id ?? (await ensureSupplier(c, d));
  const aliases = new Map(
    (await c.query<{ item_key: string; part_model_id: number }>(`SELECT item_key, part_model_id::int AS part_model_id FROM core.supplier_item_aliases WHERE supplier_id = $1`, [supplierId])).rows.map(
      (r) => [r.item_key, r.part_model_id],
    ),
  );
  const models = (await c.query<{ id: number; maker: string; model_no: string; category: string }>(`SELECT id::int AS id, maker, model_no, category FROM core.part_models WHERE active`)).rows.map((m) => ({
    id: m.id,
    maker: m.maker,
    modelNo: m.model_no,
    category: m.category,
  }));
  const { decisions, needHints } = decideLines(d.lines, d.line_hints ?? [], aliases, models);
  if (needHints) {
    await enqueueClassify(c, d.id);
    await c.query(`UPDATE core.purchase_drafts SET supplier_id = $2, auto_note = $3 WHERE id = $1`, [d.id, supplierId, "明細が部品かどうかを AI が仕分けるのを待っています。"]);
    return "waiting";
  }

  // 部品が1つもない注文は経費に回す
  if (!decisions.some((x) => x.kind === "part" || x.kind === "new_part")) {
    await c.query(`UPDATE core.purchase_drafts SET status = 'discarded', supplier_id = $2, auto_note = $3 WHERE id = $1`, [
      d.id,
      supplierId,
      "PC の部品がない注文なので、仕入れにせず経費に回しました（支払いの明細は「経費」で区分します）。",
    ]);
    return "expense";
  }

  // 新しい部品を作る
  const partIds: (number | null)[] = [];
  const made: string[] = [];
  for (const x of decisions) partIds.push(await partIdOf(c, x, made));

  const lines: LineInput[] = [];
  for (const [i, l] of d.lines.entries()) {
    for (const p of l.unitPrice !== null && l.unitPrice * l.qty === l.lineTotal ? [{ qty: l.qty, unitPrice: l.unitPrice }] : splitLineTotal(l.lineTotal, l.qty)) {
      lines.push({ partModelId: partIds[i], description: l.description.slice(0, 100), qty: p.qty, unitPrice: p.unitPrice });
    }
  }
  const total = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const notes: string[] = [];
  if (d.total_amount !== null && d.total_amount !== total) {
    notes.push(`明細の合計（${total.toLocaleString("ja-JP")}円）がメールの合計（${d.total_amount.toLocaleString("ja-JP")}円）と合いません。明細の合計で登録しました。`);
  }
  const nonPartItems = d.lines.filter((l, i) => l.kind === "item" && decisions[i].kind === "other");
  if (nonPartItems.length > 0) notes.push(`部品以外の明細（${nonPartItems.map((l) => l.description).slice(0, 3).join("、")}）を含みます。`);
  if (made.length > 0) notes.push(`新しい部品を登録しました：${made.slice(0, 5).join("、")}`);
  const day = d.ordered_on ?? todayJst(d.created_at);
  const payment = (PAYMENT_METHODS as readonly string[]).includes(d.payment_method ?? "") ? (d.payment_method as PaymentMethod) : "card";
  const orderNo = d.supplier_order_no ?? fallbackOrderNo(d.source_ref, day);
  if (!d.supplier_order_no) notes.push(`注文番号がメールにないので ${orderNo} にしました。`);

  await c.query("SAVEPOINT auto_confirm");
  let purchaseId: number;
  try {
    purchaseId = await insertPurchase(c, {
      supplierId,
      orderNo,
      orderedOn: day,
      paymentMethod: payment,
      lines,
      total,
      tax: d.tax_amount !== null && d.tax_amount <= total && d.total_amount === total ? d.tax_amount : splitTax10(total).tax,
    });
    await c.query("RELEASE SAVEPOINT auto_confirm");
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT auto_confirm");
    // 同じ注文がもう仕入れにある（手で登録した・別のメールで登録した）→ 下書きは閉じる
    const dup = (await c.query<{ id: number }>(`SELECT id::int AS id FROM core.purchases WHERE supplier_id = $1 AND supplier_order_no = $2`, [supplierId, orderNo])).rows[0];
    if (!dup) throw e;
    await c.query(`UPDATE core.purchase_drafts SET status = 'discarded', supplier_id = $2, auto_note = $3 WHERE id = $1`, [d.id, supplierId, `同じ注文がもう仕入れにあります（仕入れ ${dup.id}）。`]);
    return "duplicate";
  }
  await c.query(`UPDATE core.purchase_drafts SET status = 'confirmed', purchase_id = $2, supplier_id = $3, auto_note = $4 WHERE id = $1`, [
    d.id,
    purchaseId,
    supplierId,
    (["自動で確定しました。", ...notes].join(" ")).slice(0, 500),
  ]);
  // 商品名 → 型番を覚える（次から同じ商品は AI に聞かない）
  for (const [i, l] of d.lines.entries()) {
    if (l.kind !== "item" || partIds[i] === null) continue;
    await c.query(
      `INSERT INTO core.supplier_item_aliases (supplier_id, item_key, part_model_id) VALUES ($1, $2, $3) ON CONFLICT (supplier_id, item_key) DO NOTHING`,
      [supplierId, l.itemKey, partIds[i]],
    );
  }
  if (notes.some((n) => n.includes("合いません")))
    await notifyOnce(c, MISMATCH_TODO, "自動で登録した仕入れの合計を確かめてください", "メールの合計と明細の合計が合わない仕入れがあります。仕入れの一覧で「自動」の印のものを確かめてください：/purchases", "factory_manager");
  if (nonPartItems.length > 0)
    await notifyOnce(c, MIXED_TODO, "部品以外を含む仕入れを確かめてください", "部品と一緒に部品以外（工具・梱包材など）を買った注文を、仕入れとして登録しました。経費に分けるなら仕入れを直してください：/purchases", "factory_manager");
  return "confirmed";
}

async function ensureSupplier(c: PoolClient, d: DraftRow): Promise<number> {
  // 名前：下書きに残した名前、なければ読み方（決まったショップ）から
  const byParser = MAIL_SHOPS[SHOP_OF_PARSER[d.parser] ?? ""]?.supplierName;
  const name = (d.supplier_name ?? "").trim() || byParser || "不明なショップ";
  const domain = await c
    .query<{ shop: string | null }>(`SELECT shop FROM core.gmail_messages WHERE draft_id = $1 OR ('gmail:' || message_id) = $2 LIMIT 1`, [d.id, d.source_ref])
    .then((r) => r.rows[0]?.shop ?? null);
  const website = domain && domain.startsWith(UNKNOWN_SHOP_PREFIX) ? domain.slice(1) : null;
  if (website) {
    const byDomain = (await c.query<{ id: number }>(`SELECT id::int AS id FROM core.suppliers WHERE website = $1 ORDER BY id LIMIT 1`, [website])).rows[0];
    if (byDomain) return byDomain.id;
  }
  const r = await c.query<{ id: number }>(
    `INSERT INTO core.suppliers (name, kind, website, auto_created, notes) VALUES ($1, 'shop', $2, true, '注文のメールから自動で登録') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id::int AS id`,
    [name.slice(0, 100), website],
  );
  return r.rows[0].id;
}

async function partIdOf(c: PoolClient, x: LineDecision, made: string[]): Promise<number | null> {
  if (x.kind === "part") return x.partModelId;
  if (x.kind === "other") return null;
  const r = await c.query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, auto_created) VALUES ($1, $2, $3, $4, $5, true)
     ON CONFLICT (maker, model_no) DO UPDATE SET active = true RETURNING id::int AS id`,
    [x.category, x.maker, x.modelNo, x.name, x.serialRequired],
  );
  made.push(x.name);
  return r.rows[0].id;
}

/** 明細の仕分け（PC の部品か・種類・メーカー・型番）の仕事を積む（待っている・読んでいる仕事があれば積まない） */
async function enqueueClassify(c: PoolClient, draftId: number): Promise<void> {
  const open = await c.query(
    `SELECT 1 FROM core.ai_jobs WHERE kind = 'classify_purchase_lines' AND subject_type = 'purchase_draft' AND subject_id = $1 AND status IN ('queued', 'claimed')`,
    [draftId],
  );
  if (open.rowCount) return;
  const failed = await c.query(`SELECT 1 FROM core.ai_jobs WHERE kind = 'classify_purchase_lines' AND subject_type = 'purchase_draft' AND subject_id = $1 AND route = 'claude'`, [draftId]);
  if (failed.rowCount) return; // Claude でも仕分けられなかった（手で確かめる）
  await c.query(`INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id) VALUES ('classify_purchase_lines', 'local', 'purchase_draft', $1)`, [draftId]);
}

/** 明細か合計がない、メールから作った下書きを捨てて、そのメールを AI に読み直させる */
async function resendIncompleteDrafts(c: PoolClient): Promise<number> {
  const bad = (
    await c.query<{ ref: string; parser: string }>(
      `SELECT DISTINCT split_part(source_ref, '#', 1) AS ref, parser FROM core.purchase_drafts
        WHERE status = 'open' AND source = 'email' AND source_ref LIKE 'gmail:%' AND parser <> 'ai'
          AND (jsonb_array_length(lines) = 0 OR total_amount IS NULL)`,
    )
  ).rows;
  for (const b of bad) {
    const messageId = b.ref.slice("gmail:".length);
    await c.query(
      `UPDATE core.purchase_drafts SET status = 'discarded', auto_note = '明細か合計が読めていないので、AI に読み直させました。'
        WHERE status = 'open' AND (source_ref = $1 OR source_ref LIKE $1 || '#%')`,
      [b.ref],
    );
    const m = (
      await c.query<{ id: number }>(
        `UPDATE core.gmail_messages SET result = 'error', draft_id = NULL, shop = coalesce(shop, $2), detail = '決まった形では明細か合計が読めないので、AI が読む'
          WHERE message_id = $1 RETURNING id::int AS id`,
        [messageId, SHOP_OF_PARSER[b.parser] ?? null],
      )
    ).rows[0];
    if (m) await enqueueOrderMailJob(c, m.id, null);
  }
  return bad.length;
}
