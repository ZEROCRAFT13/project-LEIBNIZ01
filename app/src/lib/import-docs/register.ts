import "server-only";
import type { PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import { allocateImportCosts, type CostKind } from "@/lib/import-calc";
import { DocError, docKindLabel, parseDoc, type OrderLine, type ParsedDoc } from "@/lib/import-docs/parse";
import { buildPlan, purchaseLines, type Choices, type Expense, type Plan, type RowMatch } from "@/lib/import-docs/plan";
import { readWorkbook, SheetError } from "@/lib/import-docs/sheet";
import { insertImportPurchase } from "@/lib/imports";
import { partCategoryLabel } from "@/lib/labels";
import { isDate } from "@/lib/purchase-calc";

// 輸入代行の書類から、便ごとの買い付け・諸費用・前払い・部品をまとめて登録する（仕様書 F7）。
//   ・ファイルは保存しない。画面は、同じファイルと人の選んだことを毎回送り、ここで最初から計算し直す（画面の数字は信じない）
//   ・同じ便（便の番号＝注文番号）と、同じ取引番号の前払いは、2回登録しない
//   ・商品ID → 部品は supplier_item_aliases に覚え、次の書類では自動で結ぶ
//   ・原価の確定はしない（関税などがそろってから、人が仕入れの画面で押す）

export type ItemChoice = { partModelId: number | null; name: string; category: string; volumeL: string };
export type Input = Choices & {
  supplierId?: number | null;
  items?: Record<string, ItemChoice>;
  deposits?: Record<string, { use: boolean; on: string }>;
  /** 推測した行（needsCheck）を、人が確かめた */
  checked?: boolean;
  /** 人が見て「登録」を押したときの合計。計算し直した額とちがえば、登録しないで見せ直す */
  seenTotal?: number | null;
};

export type ItemView = ItemChoice & { itemId: string; original: string; known: boolean; boxShared: boolean };
export type GoodView = { itemId: string; qty: number; goods: number; alloc: number; unitCost: number };
export type ShipmentView = {
  shipNo: string;
  via: "sea" | "ocs";
  shippedOn: string | null;
  purchaseId: number | null;
  rows: RowMatch[];
  goods: GoodView[];
  costs: { kind: CostKind; note: string; fen: number; yen: number }[];
  total: number;
  byVolume: boolean;
};
export type View = {
  files: { name: string; kind: string; error: string | null }[];
  agents: { id: number; name: string }[];
  supplierId: number | null;
  models: { id: number; name: string; modelNo: string }[];
  lines: { key: string; label: string }[];
  items: ItemView[];
  shipments: ShipmentView[];
  expenses: Expense[];
  deposits: { txnNo: string; on: string; fen: number; rate: number; yen: number; recorded: boolean; use: boolean; sameAmount: boolean }[];
  pending: { label: string; qty: number; yen: number }[];
  errors: string[];
  warnings: string[];
  needsCheck: boolean;
  /** これから登録する便の合計（円） */
  total: number;
};

/** 商品名から部品の種類の見当を付ける（中国語と日本語が混ざる）。人が直せる */
export function guessImportCategory(name: string): string {
  const t = name.normalize("NFKC");
  if (/(机箱|筐体|ケース)(风扇|ファン)/.test(t)) return "fan";
  if (/CPU散热器|水冷ラジエーター|CPUクーラー/i.test(t)) return "cooler";
  if (/电源|電源/.test(t)) return "psu";
  if (/机箱|PCケース/i.test(t)) return "case";
  if (/风扇|ファン/.test(t)) return "fan";
  if (/散热器|クーラー/.test(t)) return "cooler";
  return "other";
}

const specValue = (spec: string) => spec.split(/;\s*/).map((s) => s.replace(/^[^:：]{1,8}[:：]/, "").trim()).filter(Boolean).join(" ");
const defaultName = (o: OrderLine) => [o.nickname || o.name, specValue(o.spec)].filter(Boolean).join(" ").slice(0, 100);

export async function readFiles(files: { name: string; bytes: Uint8Array }[]): Promise<{ docs: ParsedDoc[]; files: View["files"] }> {
  const docs: ParsedDoc[] = [];
  const out: View["files"] = [];
  for (const f of files) {
    try {
      const doc = parseDoc(await readWorkbook(f.bytes));
      docs.push(doc);
      out.push({ name: f.name, kind: docKindLabel[doc.kind], error: doc.kind === "unknown" ? "注文一覧・入出金明細・出荷リスト・インボイスのどれでもないので、使いません。" : null });
    } catch (e) {
      if (!(e instanceof SheetError || e instanceof DocError)) throw e;
      out.push({ name: f.name, kind: docKindLabel.unknown, error: e.message });
    }
  }
  return { docs, files: out };
}

/** 容積（L）→ mL。空は null、読めない・範囲の外は undefined */
function parseVolume(raw: string): number | null | undefined {
  const v = raw.normalize("NFKC").trim();
  if (v === "") return null;
  const ml = /^\d{1,4}(\.\d{1,3})?$/.test(v) ? Math.round(Number(v) * 1000) : 0;
  return ml > 0 && ml <= 1_000_000 ? ml : undefined;
}

type Model = { id: number; name: string; modelNo: string; volumeMl: number | null; weightG: number | null };

/** 書類・人の選んだこと・DB から、画面に出すもの（登録もこの結果を使う） */
async function build(read: Awaited<ReturnType<typeof readFiles>>, input: Input, today: string): Promise<{ view: View; plan: Plan }> {
  const plan = buildPlan(read.docs, input);
  const errors = [...read.files.flatMap((f) => (f.error && f.kind === docKindLabel.unknown ? [`${f.name}：${f.error}`] : [])), ...plan.errors];
  const [agents, models] = await Promise.all([
    query<{ id: number; name: string }>(`SELECT id, name FROM core.suppliers WHERE kind = 'import_agent' ORDER BY name, id`),
    query<Model>(`SELECT id, name, model_no AS "modelNo", box_volume_ml AS "volumeMl", box_weight_g AS "weightG" FROM core.part_models WHERE active ORDER BY name, id`),
  ]);
  const supplierId = agents.find((a) => a.id === input.supplierId)?.id ?? (agents.length === 1 ? agents[0].id : null);
  if (supplierId === null && agents.length > 1) errors.push("代行業者を選んでください。");
  const [aliases, purchases, prepaid] =
    supplierId === null
      ? [[], [], []]
      : await Promise.all([
          query<{ key: string; id: number }>(`SELECT item_key AS key, part_model_id AS id FROM core.supplier_item_aliases WHERE supplier_id = $1`, [supplierId]),
          query<{ no: string; id: number }>(`SELECT supplier_order_no AS no, id FROM core.purchases WHERE supplier_id = $1 AND supplier_order_no = ANY($2)`, [supplierId, plan.shipments.map((s) => s.shipNo)]),
          query<{ amount: number; note: string | null }>(`SELECT amount, note FROM core.agent_prepayments WHERE supplier_id = $1`, [supplierId]),
        ]);
  const aliasOf = new Map(aliases.map((a) => [a.key, a.id]));
  const modelOf = new Map(models.map((m) => [m.id, m]));
  const lineOf = new Map(plan.lines.map((l) => [l.key, l]));

  // 便に入っている商品ごとに1つ：部品・名前・種類・容積
  const items: ItemView[] = [];
  const boxOf = new Map<string, { volumeMl: number | null; weightG: number | null }>();
  for (const g of plan.shipments.flatMap((s) => s.goods)) {
    if (boxOf.has(g.itemId)) continue;
    const o = lineOf.get(g.key)!;
    const alias = aliasOf.get(g.itemId);
    const known = alias !== undefined && modelOf.has(alias);
    const c = input.items?.[g.itemId];
    const picked = known ? alias : (c?.partModelId ?? null);
    const model = picked === null ? undefined : modelOf.get(picked);
    if (picked !== null && !model) errors.push(`「${defaultName(o)}」に選んだ部品がありません。`);
    const box = plan.boxes[g.itemId];
    const typed = parseVolume(c?.volumeL ?? (box ? String(box.volumeMl / 1000) : ""));
    if (typed === undefined) errors.push(`「${defaultName(o)}」の1個の容積を、0.001〜1000 L で入れてください。`);
    const volumeMl = model?.volumeMl ?? typed ?? null;
    const category = c?.category ?? guessImportCategory(o.name);
    const name = (c?.name ?? defaultName(o)).normalize("NFC").trim();
    if (!model && !(category in partCategoryLabel)) errors.push(`「${name}」の部品の種類を選んでください。`);
    if (!model && (name.length < 1 || name.length > 100)) errors.push(`「${defaultName(o)}」の部品の名前は1〜100文字にしてください。`);
    boxOf.set(g.itemId, { volumeMl, weightG: model?.weightG ?? box?.weightG ?? null });
    items.push({
      itemId: g.itemId,
      original: `${o.name} ${o.spec}`.trim(),
      known,
      partModelId: model?.id ?? null,
      name: model?.name ?? name,
      category,
      volumeL: typed === undefined ? c!.volumeL : volumeMl === null ? "" : String(volumeMl / 1000),
      boxShared: model?.volumeMl == null && c?.volumeL === undefined && (box?.shared ?? false),
    });
  }

  const shipments = plan.shipments.map((s): ShipmentView => {
    const p = purchaseLines(s);
    const lines = p.goods.map((g) => ({ qty: g.qty, goods: g.qty * g.unitPrice, ...boxOf.get(g.itemId)!, duty: null }));
    const alloc = allocateImportCosts(lines, p.costs.map((c) => ({ kind: c.kind, amount: c.yen })));
    const purchaseId = purchases.find((x) => x.no === s.shipNo)?.id ?? null;
    if (s.shippedOn !== null && (!isDate(s.shippedOn) || s.shippedOn > today)) errors.push(`便 ${s.shipNo} の発送の日（${s.shippedOn}）が正しくありません。`);
    return {
      shipNo: s.shipNo,
      via: s.via,
      shippedOn: s.shippedOn,
      purchaseId,
      rows: s.rows,
      goods: p.goods.map((g, i) => ({ itemId: g.itemId, qty: g.qty, goods: lines[i].goods, alloc: alloc.perLine[i], unitCost: g.unitPrice + Math.floor(alloc.perLine[i] / g.qty) })),
      costs: p.costs,
      total: p.total,
      byVolume: alloc.bases.filter((b) => b.kind === "intl_shipping").every((b) => b.basis === "volume"),
    };
  });
  const fresh = new Set(shipments.filter((s) => s.purchaseId === null).map((s) => s.shipNo));
  const deposits = plan.deposits.map((d) => {
    const recorded = prepaid.some((p) => p.note?.includes(d.txnNo));
    const sameAmount = !recorded && prepaid.some((p) => p.amount === d.yen);
    const c = input.deposits?.[d.txnNo];
    const on = c?.on ?? d.on;
    const use = !recorded && (c?.use ?? !sameAmount);
    if (use && (!isDate(on) || on > today)) errors.push(`入金 ${d.txnNo} の振り込んだ日を正しく入れてください。`);
    return { ...d, on, recorded, sameAmount, use };
  });
  const view: View = {
    files: read.files,
    agents,
    supplierId,
    models: models.map((m) => ({ id: m.id, name: m.name, modelNo: m.modelNo })),
    lines: plan.lines.map((l) => ({ key: l.key, label: `${l.orderNo} ${defaultName(l).slice(0, 60)}（${l.qty}個）` })),
    items,
    shipments,
    expenses: plan.expenses,
    deposits,
    pending: plan.pending.map((p) => ({ label: `${p.orderNo} ${defaultName(lineOf.get(p.key)!)}`, qty: p.qty, yen: p.yen })),
    errors,
    warnings: plan.warnings,
    needsCheck:
      shipments.some((s) => fresh.has(s.shipNo) && s.rows.some((r) => r.needsCheck)) || plan.expenses.some((e) => e.needsCheck && e.shipNo !== null && fresh.has(e.shipNo)),
    total: shipments.filter((s) => fresh.has(s.shipNo)).reduce((a, s) => a + s.total, 0),
  };
  return { view, plan };
}

export async function previewImport(files: { name: string; bytes: Uint8Array }[], input: Input, today: string): Promise<View> {
  return (await build(await readFiles(files), input, today)).view;
}

async function ensurePart(c: PoolClient, supplierId: number, item: ItemView, box: { weightG: number | null } | undefined, actorId: number): Promise<number> {
  const volumeMl = parseVolume(item.volumeL) ?? null;
  const weightG = box?.weightG && box.weightG <= 1_000_000 ? box.weightG : null;
  let id = item.partModelId;
  if (id === null) {
    const serial = item.category === "psu"; // 注文のメールから作る部品と同じ決まり（ケース・ファン・クーラー・そのほかは読まない）
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, auto_created) VALUES ($1, '不明', $2, $3, $4, true)
       ON CONFLICT (maker, model_no) DO UPDATE SET active = true RETURNING id`,
      [item.category, item.itemId.slice(0, 60), item.name, serial],
    );
    id = r.rows[0].id;
  }
  // 箱の大きさは、まだ入っていないときだけ入れる（人が入れた値は変えない）
  await c.query(
    `UPDATE core.part_models SET box_volume_ml = coalesce(box_volume_ml, $2), box_weight_g = coalesce(box_weight_g, $3)
      WHERE id = $1 AND ((box_volume_ml IS NULL AND $2::int IS NOT NULL) OR (box_weight_g IS NULL AND $3::int IS NOT NULL))`,
    [id, volumeMl, weightG],
  );
  await c.query(
    `INSERT INTO core.supplier_item_aliases (supplier_id, item_key, part_model_id, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (supplier_id, item_key) DO UPDATE SET part_model_id = EXCLUDED.part_model_id`,
    [supplierId, item.itemId, id, actorId],
  );
  return id;
}

/** 書類から登録する。止めるもの（エラー・確かめていない推測・見た額とのちがい）があれば、登録しないで画面を返す */
export async function registerImport(
  actorId: number,
  files: { name: string; bytes: Uint8Array }[],
  input: Input,
  today: string,
): Promise<{ ok: boolean; message: string; view: View }> {
  const read = await readFiles(files);
  const { view, plan } = await build(read, input, today);
  const stop = (message: string) => ({ ok: false, message, view });
  if (view.errors.length > 0) return stop("直すところがあるので、まだ登録していません。");
  const targets = view.shipments.filter((s) => s.purchaseId === null);
  const deposits = view.deposits.filter((d) => d.use);
  if (targets.length === 0 && deposits.length === 0) return stop("新しく登録するものがありません（どの便も、もう登録されています）。");
  if (input.seenTotal !== view.total) return stop("計算し直したら、合計が変わりました。中身を確かめてから、もう一度「登録」を押してください。");
  if (view.needsCheck && !input.checked) return stop("「要確認」の行を確かめて、チェックを入れてください。");

  const done = await withActor({ kind: "user", userId: actorId }, async (c) => {
    let supplierId = view.supplierId;
    if (supplierId === null) {
      const s = await c.query<{ id: number }>(
        `INSERT INTO core.suppliers (name, kind, auto_created, notes) VALUES ('イーウーパスポート', 'import_agent', true, '輸入の書類から自動で登録') ON CONFLICT (name) DO NOTHING RETURNING id`,
      );
      if (!s.rows[0]) return null; // 同じ名前の仕入先が、輸入代行でない種類で登録されている
      supplierId = s.rows[0].id;
    }
    // 同時に2回押しても1回だけにする
    await c.query(`SELECT 1 FROM core.suppliers WHERE id = $1 FOR UPDATE`, [supplierId]);
    const dup = await c.query(
      `SELECT 1 FROM core.purchases WHERE supplier_id = $1 AND supplier_order_no = ANY($2)
       UNION ALL SELECT 1 FROM core.agent_prepayments a, unnest($3::text[]) t WHERE a.supplier_id = $1 AND a.note LIKE '%' || t || '%'`,
      [supplierId, targets.map((s) => s.shipNo), deposits.map((d) => d.txnNo)],
    );
    if (dup.rowCount) return { ids: [], dup: true };
    for (const d of deposits)
      await c.query(`INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, note, created_by) VALUES ($1, $2, $3, $4, $5)`, [
        supplierId,
        d.on,
        d.yen,
        `${d.txnNo}（${(d.fen / 100).toLocaleString("ja-JP", { minimumFractionDigits: 2 })}元、1元＝${d.rate / 10000}円）`,
        actorId,
      ]);
    const used = new Set(targets.flatMap((s) => s.goods.map((g) => g.itemId)));
    const partOf = new Map<string, number>();
    for (const item of view.items) if (used.has(item.itemId)) partOf.set(item.itemId, await ensurePart(c, supplierId, item, plan.boxes[item.itemId], actorId));
    const names = new Map(view.items.map((i) => [i.itemId, i.name]));
    const ids: number[] = [];
    for (const s of targets) {
      const p = purchaseLines(plan.shipments.find((x) => x.shipNo === s.shipNo)!);
      ids.push(
        await insertImportPurchase(c, {
          supplierId,
          orderNo: s.shipNo,
          orderedOn: s.shippedOn ?? today,
          lines: p.goods.map((g) => ({ partModelId: partOf.get(g.itemId)!, qty: g.qty, unitPrice: g.unitPrice, description: names.get(g.itemId)! })),
          costs: p.costs.map((x) => ({ kind: x.kind, note: x.note.slice(0, 100), amount: x.yen })),
        }),
      );
    }
    return { ids, dup: false };
  });
  if (done === null) return stop("「イーウーパスポート」が、輸入代行でない種類で登録されています。設定 → 仕入先で、種類を「輸入代行」に変えてください。");
  if (done.dup) return stop("同じ便か前払いが、たったいま登録されました。「計算し直す」を押してください。");
  const what = [targets.length > 0 ? `買い付け ${targets.length}件（合計 ${view.total.toLocaleString("ja-JP")}円）` : "", deposits.length > 0 ? `前払い ${deposits.length}件` : ""].filter(Boolean).join("と、");
  return {
    ok: true,
    message: `${what}を登録しました。関税などの請求がそろったら、それぞれの仕入れの画面で足して「原価を確定」を押してください。`,
    view: (await build(read, { ...input, supplierId: input.supplierId ?? null }, today)).view,
  };
}
