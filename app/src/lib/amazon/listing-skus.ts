import "server-only";
import { DatabaseError } from "pg";
import { likelyParent, suggestSku } from "@/lib/amazon/listings-report-calc";
import { isActiveStatus, proposeSkus, type SkuProposal } from "@/lib/amazon/listing-skus-calc";
import { query, withActor } from "@/lib/db";

// 取り込んだ出品から、機種と構成（読めた枠と、見つかった型番）を作る。作るのは人がボタンを押したとき（画面：設定 → Amazon の出品）。
// 自社出荷の作り置きの目標は 0 台で作る（型番が決まるまで組めないので、組立の ToDo を出さない）。作り方は機種の画面で決める。

/** 案の対象：まだどの機種にもひもづいていない（止めた出品も含めて）・消えていない・販売中・ASIN あり・親ではない・既存の機種への提案がない */
export async function listSkuProposals(): Promise<SkuProposal[]> {
  const [rows, skus, used, models] = await Promise.all([
    query<{ seller_sku: string; asin: string | null; item_name: string | null; fulfillment: "fba" | "fbm"; status: string | null; price: number | null; quantity: number | null }>(
      `SELECT seller_sku, asin, item_name, fulfillment, status, price, quantity FROM core.amazon_report_listings WHERE gone_at IS NULL`,
    ),
    query<{ id: number; code: string; name: string; active: boolean }>(`SELECT id::int AS id, code, name, active FROM core.skus`),
    query<{ seller_sku: string }>(`SELECT seller_sku FROM core.amazon_listings`),
    query<{ id: number; category: string; maker: string; modelNo: string; name: string }>(
      `SELECT id::int AS id, category, maker, model_no AS "modelNo", name FROM core.part_models WHERE active AND category IN ('cpu', 'gpu', 'os')`,
    ),
  ]);
  const taken = new Set(used.map((u) => u.seller_sku));
  const activeSkus = skus.filter((k) => k.active);
  const source = rows
    .filter((r) => r.asin && r.item_name && !taken.has(r.seller_sku) && isActiveStatus(r.status) && !likelyParent(r) && !suggestSku(r.seller_sku, activeSkus))
    .map((r) => ({ sellerSku: r.seller_sku, asin: r.asin!, itemName: r.item_name!, fulfillment: r.fulfillment, price: r.price }));
  return proposeSkus(source, skus, models);
}

export type CreateResult = { ok: boolean; message: string };

async function createOne(userId: number, p: SkuProposal): Promise<{ ok: true } | { ok: false; why: string }> {
  try {
    await withActor({ kind: "user", userId }, async (c) => {
      const {
        rows: [{ id }],
      } = await c.query<{ id: number }>(
        `INSERT INTO core.skus (code, name, list_price, active, kind, amazon_fulfillment, fbm_stock_target)
         VALUES ($1, $2, $3, true, $4, $5, 0) RETURNING id`,
        [p.code, p.name, p.listPrice, p.kind, p.fulfillment],
      );
      for (const [i, s] of p.slots.entries()) {
        const {
          rows: [slot],
        } = await c.query<{ id: number }>(
          `INSERT INTO core.sku_slots (sku_id, slot, category, qty, sort_order, required, any_part) VALUES ($1, $2, $3, 1, $4, true, false) RETURNING id`,
          [id, s.slot, s.category, i + 1],
        );
        for (const pm of s.partModelIds) await c.query(`INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2)`, [slot.id, pm]);
      }
      for (const l of [p.fba, p.fbm]) {
        if (l) await c.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, $2, $3, $4)`, [id, l.fulfillment, l.sellerSku, l.asin]);
      }
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof DatabaseError && e.code === "23505") {
      return { ok: false, why: e.constraint === "skus_code_key" ? "同じ機種コードがあります" : "セラー SKU がもう使われています" };
    }
    if (e instanceof DatabaseError && (e.code === "23514" || e.code === "P0001")) return { ok: false, why: "登録できない値がありました" };
    throw e;
  }
}

/**
 * 案から機種を作る（人の操作）。押したときに案を計算し直し、その時点の案で作る。
 * keys を渡せばその案だけ（似た機種があっても作る）。渡さなければ、似た機種がない案をすべて
 */
export async function createSkusFromProposals(userId: number, keys?: string[]): Promise<CreateResult> {
  const all = await listSkuProposals();
  const todo = keys ? all.filter((p) => keys.includes(p.key)) : all.filter((p) => !p.similar);
  if (todo.length === 0) return { ok: false, message: keys ? "その案はもうありません（読み込み直したか、ほかで登録されました）。" : "まとめて作れる案はありません。" };
  const made: string[] = [];
  const failed: string[] = [];
  for (const p of todo) {
    const r = await createOne(userId, p);
    if (r.ok) made.push(p.code);
    else failed.push(`${p.code}（${r.why}）`);
  }
  const skipped = keys ? 0 : all.length - todo.length;
  return {
    ok: failed.length === 0 && made.length > 0,
    message:
      `${made.length}件の機種を作りました。` +
      (skipped > 0 ? `似た機種がある ${skipped} 件は作っていません（1件ずつなら作れます）。` : "") +
      (failed.length > 0 ? `作れなかったもの：${failed.slice(0, 5).join("／")}` : ""),
  };
}
