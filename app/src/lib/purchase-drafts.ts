import "server-only";
import { DatabaseError, type PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import { PART_CATEGORIES, SUPPORTED_SHOPS, itemKey, parseOrderMails, splitLineTotal, type ParsedLine, type ParsedOrder, type PartCat } from "@/lib/order-mail";
import { PAYMENT_METHODS, draftTotals, type LineInput, type PaymentMethod } from "@/lib/purchase-calc";
import { notifyMismatch } from "@/lib/purchase-mismatch";
import { PurchaseError, duplicatePurchaseError, insertPurchase } from "@/lib/purchasing";
import { parseShippingMail } from "@/lib/shipping-mail";
import { guessCategory } from "@/lib/purchase-auto-calc";

// 仕入れの下書き。注文確認メールを読んで作り、人が確かめて「確定」すると仕入れになる。
// メールの本文は保存しない（宛名・住所が入っているため）。読み取った項目だけを残す。
// actorId は、呼ぶ側（app/purchases/drafts/actions.ts）が requirePurchaser でログインから決めたものを渡す。

export type DraftLine = ParsedLine & { itemKey: string };

export type DraftResult =
  /** ids：作った下書き（1通に注文が2つ以上あれば2つ以上。id は最初のもの） */
  | { ok: true; id: number; ids: number[] }
  | { ok: false; message: string; existingDraftId?: number; existingPurchaseId?: number; needsAi?: string };

/** 注文確認メールの本文から下書きを作る（貼り付け、または Gmail から自動で） */
export async function createDraftFromMail(
  actorId: number | null,
  text: string,
  /** receivedOn：メールを受け取った日（本文に注文日がないショップは、この日を注文日にする） */
  source: { kind: "paste" } | { kind: "email"; ref: string; receivedOn?: string | null } = { kind: "paste" },
): Promise<DraftResult> {
  if (text.trim() === "") return { ok: false, message: "メールの本文を貼り付けてください。" };
  if (text.length > 200_000) return { ok: false, message: "本文が長すぎます。注文の部分だけを貼り付けてください。" };
  if (parseShippingMail(text)) {
    return {
      ok: false,
      message: "これは発送・配達のお知らせのメールです。下書きは注文確認メールから作ります（Gmail につないでいれば、発送・配達のメールは自動で仕入れに反映します）。",
    };
  }
  const orders = parseOrderMails(text);
  if (orders.length === 0) {
    return {
      ok: false,
      message: `対応しているショップの注文確認メールではないようです（今の対応：${SUPPORTED_SHOPS.join("・")}）。`,
    };
  }
  // Gmail から読んだメールで、明細か合計が読めない注文があれば、決まった形では読まずに AI に読ませる
  //（ショップがメールの形を変えたとき。中途半端な下書きを作らない）
  if (source.kind === "email" && orders.some((o) => o.lines.length === 0 || o.total === null)) {
    return { ok: false, message: "決まった形では明細か合計が読めない", needsAi: orders[0].parser };
  }
  // 1通に注文が2つ以上あれば注文ごとに下書きを作る。もうある注文は飛ばす
  const ids: number[] = [];
  let firstFailure: Extract<DraftResult, { ok: false }> | null = null;
  for (const [i, parsed] of orders.entries()) {
    const ref = source.kind === "email" ? (i === 0 ? source.ref : `${source.ref}#${i + 1}`) : null;
    const r = await createOne(actorId, withReceivedDate(parsed, source.kind === "email" ? source.receivedOn : null), source.kind, ref);
    if (r.ok) ids.push(r.id);
    else firstFailure ??= r;
  }
  if (ids.length > 0) return { ok: true, id: ids[0], ids };
  return firstFailure!;
}

/** 本文に注文日がなければ、メールを受け取った日を注文日にする（確定のときに人が確かめる） */
function withReceivedDate(parsed: ParsedOrder, receivedOn: string | null | undefined): ParsedOrder {
  if (parsed.orderedOn || !receivedOn || !/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) return parsed;
  return {
    ...parsed,
    orderedOn: receivedOn,
    issues: [
      ...parsed.issues.filter((i) => i !== "注文日が読み取れませんでした。"),
      `注文日はメールを受け取った日（${receivedOn}）にしました。ちがっていたら直してください。`,
    ],
  };
}

async function createOne(
  actorId: number | null,
  parsed: ParsedOrder,
  sourceKind: "paste" | "email",
  sourceRef: string | null,
): Promise<{ ok: true; id: number } | Extract<DraftResult, { ok: false }>> {
  // Gmail から自動で読んだときは、人でなくシステムが作る（created_by は空）
  return withActor(actorId === null ? { kind: "system" } : { kind: "user", userId: actorId }, (c) =>
    insertDraft(c, actorId, parsed, sourceKind, sourceRef),
  );
}

/**
 * 読み取った注文から下書きを1つ作る（呼ぶ側のトランザクションの中で。実行者は呼ぶ側が決める）。
 * もうある注文・下書きなら作らずに知らせる（トランザクションは壊さない）
 */
export async function insertDraft(
  c: PoolClient,
  actorId: number | null,
  parsed: ParsedOrder,
  sourceKind: "paste" | "email",
  sourceRef: string | null,
): Promise<{ ok: true; id: number } | Extract<DraftResult, { ok: false }>> {
  // 仕入先がなければ自動で登録する（自動で作った印を付ける）
  let supplier = (await c.query<{ id: number }>(`SELECT id FROM core.suppliers WHERE name = $1`, [parsed.supplierName])).rows[0];
  if (!supplier && parsed.supplierName.trim()) {
    supplier = (
      await c.query<{ id: number }>(
        `INSERT INTO core.suppliers (name, kind, auto_created, notes) VALUES ($1, 'shop', true, '注文のメールから自動で登録')
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [parsed.supplierName.trim().slice(0, 100)],
      )
    ).rows[0];
  }
  const issues = [...parsed.issues];

  if (supplier && parsed.orderNo) {
    const dup = (
      await c.query<{ id: number }>(`SELECT id FROM core.purchases WHERE supplier_id = $1 AND supplier_order_no = $2`, [supplier.id, parsed.orderNo])
    ).rows[0];
    if (dup) {
      return { ok: false, message: "この注文は、もう仕入れとして登録されています。", existingPurchaseId: dup.id };
    }
  }

  const lines: DraftLine[] = parsed.lines.map((l) => ({ ...l, itemKey: itemKey(l.key ?? l.description) }));
  await c.query("SAVEPOINT insert_draft");
  try {
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.purchase_drafts (source, source_ref, parser, supplier_id, supplier_order_no, ordered_on,
                                         payment_method, total_amount, tax_amount, lines, issues, created_by, supplier_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [
        sourceKind,
        sourceRef,
        parsed.parser,
        supplier?.id ?? null,
        parsed.orderNo,
        parsed.orderedOn,
        parsed.paymentMethod,
        parsed.total,
        parsed.tax,
        JSON.stringify(lines),
        issues,
        actorId,
        parsed.supplierName.slice(0, 100) || null,
      ],
    );
    await c.query("RELEASE SAVEPOINT insert_draft");
    return { ok: true, id: r.rows[0].id };
  } catch (error) {
    if (error instanceof DatabaseError && error.code === "23505") {
      await c.query("ROLLBACK TO SAVEPOINT insert_draft");
      const d = (
        await c.query<{ id: number }>(
          `SELECT id FROM core.purchase_drafts
            WHERE status <> 'discarded' AND ((parser = $1 AND supplier_order_no = $2) OR source_ref = $3)`,
          [parsed.parser, parsed.orderNo, sourceRef],
        )
      ).rows[0];
      return { ok: false, message: "この注文の下書きは、もうあります。", existingDraftId: d?.id };
    }
    throw error;
  }
}

export type DraftRow = {
  id: number;
  parser: string;
  supplier: string | null;
  orderNo: string | null;
  orderedOn: string | null;
  total: number | null;
  issues: string[];
  lineCount: number;
  createdAt: Date;
};

export async function listOpenDrafts(): Promise<DraftRow[]> {
  return query<DraftRow>(
    `SELECT d.id, d.parser, coalesce(s.name, d.supplier_name) AS supplier, d.supplier_order_no AS "orderNo", d.ordered_on AS "orderedOn",
            d.total_amount AS total, d.issues, jsonb_array_length(d.lines) AS "lineCount", d.created_at AS "createdAt"
       FROM core.purchase_drafts d LEFT JOIN core.suppliers s ON s.id = d.supplier_id
      WHERE d.status = 'open'
      ORDER BY d.created_at DESC`,
  );
}

export async function countOpenDrafts(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.purchase_drafts WHERE status = 'open'`);
  return r.n;
}

export type DraftView = {
  id: number;
  parser: string;
  supplierId: number | null;
  orderNo: string | null;
  orderedOn: string | null;
  paymentMethod: PaymentMethod | null;
  total: number | null;
  /** メールに書いてあった「うち消費税」 */
  tax: number | null;
  issues: string[];
  status: string;
  purchaseId: number | null;
  lines: (DraftLine & { suggestedModelId: number | null; guessedCategory: PartCat | null })[];
};

/** 下書きと、覚えている対応から当てた型番 */
export async function getDraft(id: number): Promise<DraftView | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [d] = await query<Omit<DraftView, "lines"> & { lines: DraftLine[] }>(
    `SELECT id, parser, supplier_id AS "supplierId", supplier_order_no AS "orderNo", ordered_on AS "orderedOn",
            payment_method AS "paymentMethod", total_amount AS total, tax_amount AS tax, issues, status, purchase_id AS "purchaseId", lines
       FROM core.purchase_drafts WHERE id = $1`,
    [id],
  );
  if (!d) return null;
  const aliases = d.supplierId
    ? await query<{ itemKey: string; partModelId: number }>(
        `SELECT a.item_key AS "itemKey", a.part_model_id AS "partModelId"
           FROM core.supplier_item_aliases a JOIN core.part_models m ON m.id = a.part_model_id AND m.active
          WHERE a.supplier_id = $1 AND a.item_key = ANY($2)`,
        [d.supplierId, d.lines.map((l) => l.itemKey)],
      )
    : [];
  const byKey = new Map(aliases.map((a) => [a.itemKey, a.partModelId]));
  return {
    ...d,
    lines: d.lines.map((l) => ({
      ...l,
      suggestedModelId: l.kind === "item" ? (byKey.get(l.itemKey) ?? null) : null,
      guessedCategory: l.kind === "item" ? (l.hint?.isPart ? l.hint.category : guessCategory(l.description)) : null,
    })),
  };
}

/** 確定のときの、明細ごとの選択（部品の型番、または部品以外） */
/** シリアルを組立のときに読む種類 */
const SERIAL_CATEGORIES = new Set<PartCat>(["cpu", "gpu", "motherboard", "memory", "ssd", "psu"]);

export type LineChoice = { partModelId: number } | { other: true } | { newPart: PartCat };

export type ConfirmInput = {
  supplierId: number;
  orderedOn: string;
  paymentMethod: string;
  choices: LineChoice[];
};

export type ConfirmResult = { ok: true; purchaseId: number } | { ok: false; message: string; existingPurchaseId?: number };

/**
 * 下書きを確定して仕入れにする。選んだ型番は「ショップの商品名 → 型番」として覚える。
 * 明細の合計がメールの合計と合わなくても、明細の合計で確定し、直すように ToDo を出す（自動で確定するときと同じ）。
 */
export async function confirmDraft(actorId: number, draftId: number, input: ConfirmInput): Promise<ConfirmResult> {
  const draft = await getDraft(draftId);
  if (!draft || draft.status !== "open") return { ok: false, message: "この下書きは、もう確定したか捨てられています。" };
  if (!draft.orderNo) return { ok: false, message: "注文番号のない下書きは確定できません。手で登録してください。" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.orderedOn)) return { ok: false, message: "注文日を入れてください。" };
  const paymentMethod = PAYMENT_METHODS.find((m) => m === input.paymentMethod);
  if (!paymentMethod) return { ok: false, message: "支払い方法を選んでください。" };
  if (input.choices.length !== draft.lines.length) return { ok: false, message: "明細ごとに部品を選んでください。" };

  const lines: LineInput[] = [];
  for (const [i, line] of draft.lines.entries()) {
    const choice = input.choices[i];
    if ("partModelId" in choice && !(Number.isSafeInteger(choice.partModelId) && choice.partModelId > 0)) {
      return { ok: false, message: `${i + 1}行目：部品を選んでください。` };
    }
    if ("newPart" in choice && !(PART_CATEGORIES as readonly string[]).includes(choice.newPart)) {
      return { ok: false, message: `${i + 1}行目：新しい部品の種類を選んでください。` };
    }
    // 新しい部品は確定のトランザクションの中で作る（ここでは印だけ。-1 - 行番号）
    const partModelId = "other" in choice ? null : "newPart" in choice ? -1 - i : choice.partModelId;
    // 単価×数量が金額と合えばそのまま。合わなければ（金額だけのメール）、合計が合うように分ける
    const parts =
      line.unitPrice !== null && line.unitPrice * line.qty === line.lineTotal
        ? [{ qty: line.qty, unitPrice: line.unitPrice }]
        : splitLineTotal(line.lineTotal, line.qty);
    for (const p of parts) {
      lines.push({ partModelId, description: line.description.slice(0, 100), qty: p.qty, unitPrice: p.unitPrice });
    }
  }
  if (!lines.some((l) => l.partModelId !== null)) return { ok: false, message: "部品の明細が1行もありません。" };

  const totals = draftTotals(lines, { total: draft.total, tax: draft.tax });
  const purchase = {
    supplierId: input.supplierId,
    orderNo: draft.orderNo,
    orderedOn: input.orderedOn,
    paymentMethod,
    lines,
    total: totals.total,
    tax: totals.tax,
  };
  try {
    const purchaseId = await withActor({ kind: "user", userId: actorId }, async (client) => {
      const locked = await client.query(`SELECT 1 FROM core.purchase_drafts WHERE id = $1 AND status = 'open' FOR UPDATE`, [
        draftId,
      ]);
      if (locked.rowCount !== 1) throw new PurchaseError("この下書きは、もう確定したか捨てられています。");
      // 「新しい部品として登録」の明細は、商品名から部品を作る（作った印を付ける。あとで部品の一覧で直せる）
      const made = new Map<number, number>();
      for (const [i, choice] of input.choices.entries()) {
        if (!("newPart" in choice)) continue;
        const line = draft.lines[i];
        const r = await client.query<{ id: number }>(
          `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, auto_created) VALUES ($1, '不明', $2, $3, $4, true)
           ON CONFLICT (maker, model_no) DO UPDATE SET active = true RETURNING id`,
          [choice.newPart, line.description.slice(0, 60), line.description.slice(0, 100), SERIAL_CATEGORIES.has(choice.newPart)],
        );
        made.set(-1 - i, Number(r.rows[0].id));
      }
      for (const l of purchase.lines) if (l.partModelId !== null && l.partModelId < 0) l.partModelId = made.get(l.partModelId) ?? null;
      const id = await insertPurchase(client, purchase);
      // 合計がちがったことは、両方の金額と一緒に下書きに残す（自動で確定するときと同じ場所）
      await client.query(`UPDATE core.purchase_drafts SET status = 'confirmed', purchase_id = $2, auto_note = coalesce($3, auto_note) WHERE id = $1`, [
        draftId,
        id,
        totals.note && `人が確定しました。${totals.note}`,
      ]);
      if (totals.mismatchedMailTotal !== null) await notifyMismatch(client, id, totals.mismatchedMailTotal, totals.total);
      // ショップの商品名と型番の対応を覚える（次の下書きで自動で当てる）
      for (const [i, line] of draft.lines.entries()) {
        const choice = input.choices[i];
        if (line.kind !== "item" || "other" in choice) continue;
        const partId = "newPart" in choice ? made.get(-1 - i) : choice.partModelId;
        await client.query(
          `INSERT INTO core.supplier_item_aliases (supplier_id, item_key, part_model_id, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (supplier_id, item_key) DO UPDATE SET part_model_id = EXCLUDED.part_model_id
           WHERE supplier_item_aliases.part_model_id <> EXCLUDED.part_model_id`,
          [input.supplierId, line.itemKey, partId, actorId],
        );
      }
      return id;
    });
    return { ok: true, purchaseId };
  } catch (error) {
    if (error instanceof PurchaseError) return { ok: false, message: error.message, existingPurchaseId: error.existingId };
    const dup = await duplicatePurchaseError(error, purchase);
    if (dup) return { ok: false, message: dup.message, existingPurchaseId: dup.existingId };
    throw error;
  }
}

/** 下書きを捨てる（間違って作った・キャンセルした注文） */
export async function discardDraft(actorId: number, draftId: number): Promise<boolean> {
  const r = await withActor({ kind: "user", userId: actorId }, (client) =>
    client.query(`UPDATE core.purchase_drafts SET status = 'discarded' WHERE id = $1 AND status = 'open'`, [draftId]),
  );
  return r.rowCount === 1;
}
