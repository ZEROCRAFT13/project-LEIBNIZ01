import "server-only";
import type { PoolClient } from "pg";
import { withActor } from "@/lib/db";
import { parseFixInput, parseReason, planFix, type FixCurrent, type FixLine, type PlannedLine } from "@/lib/purchase-fix-calc";

// 国内の仕入れの「明細と合計を直す」（docs/purchase-fix-design.md。仕様書 F3）。
//   ・直せるのは人だけ。freee に送ったあとは直さない。どちらも DB（0092）でも止める
//   ・直す前に、前の値・後の値・理由を purchase_corrections に残す（追記だけ）。記録がなければ DB が金額の変更を断る
//   ・入荷済み・組立済みの部品への当て直しは DB がする（0091）。支払いの状態も DB が決め直す（0034）
// actorId は、呼ぶ側が requirePurchaser（仕入れを確定できる人＝代表・工場長）でログインから決めたものを渡す。

type Result = { ok: true; message: string } | { ok: false; message: string };

/** 仕入れの行を押さえて、今の明細と、最後に直した記録の番号（なければ 0）を読む */
async function lockCurrent(c: PoolClient, purchaseId: number): Promise<{ ok: true; cur: FixCurrent; lastId: number; sent: boolean } | { ok: false; message: string }> {
  if (!Number.isSafeInteger(purchaseId) || purchaseId <= 0) return { ok: false, message: "その仕入れはありません。" };
  const p = (
    await c.query<{ kind: string; status: string; total: number; tax: number }>(
      `SELECT kind, status, total_amount AS total, tax_amount AS tax FROM core.purchases WHERE id = $1 FOR UPDATE`,
      [purchaseId],
    )
  ).rows[0];
  if (!p) return { ok: false, message: "その仕入れはありません。" };
  if (p.kind !== "domestic") return { ok: false, message: "輸入の買い付けは、この画面では直せません。" };
  if (p.status === "cancelled") return { ok: false, message: "取り消した仕入れは直せません。" };
  const x = (
    await c.query<{ matched: number; lastId: number; sent: boolean }>(
      `SELECT coalesce((SELECT sum(amount) FROM core.statement_lines WHERE purchase_id = $1 AND match_status = 'matched'), 0)::bigint AS matched,
              coalesce((SELECT max(id) FROM core.purchase_corrections WHERE purchase_id = $1), 0)::bigint AS "lastId",
              EXISTS (SELECT 1 FROM core.freee_deals WHERE source_type = 'purchase' AND source_id = $1) AS sent`,
      [purchaseId],
    )
  ).rows[0];
  const lines = (
    await c.query<FixLine>(
      `SELECT id, part_model_id IS NOT NULL AS part, extra_kind AS kind, description, qty, closed_qty AS "closedQty",
              unit_price AS "unitPrice", unit_tax AS "unitTax", alloc_excl_tax AS alloc
         FROM core.purchase_lines WHERE purchase_id = $1 ORDER BY id FOR UPDATE`,
      [purchaseId],
    )
  ).rows;
  return { ok: true, cur: { total: p.total, tax: p.tax, matched: x.matched, lines }, lastId: x.lastId, sent: x.sent };
}

const snapshot = (total: number, tax: number, lines: PlannedLine[]) => JSON.stringify({ total, tax, lines });

async function record(c: PoolClient, actorId: number, purchaseId: number, kind: "fix" | "keep", reason: string, before: string, after: string) {
  await c.query(`INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [purchaseId, kind, reason, before, after, actorId]);
}

/** 部品以外の行と消費税を直す。lastId は画面を開いたときの最後の記録の番号（そのあとに直されていたら断る） */
export async function fixPurchase(actorId: number, purchaseId: number, lastId: number, raw: { extras: unknown; tax: unknown; reason: unknown }): Promise<Result> {
  const input = parseFixInput(raw);
  if (!input.ok) return input;
  return withActor({ kind: "user", userId: actorId }, async (c): Promise<Result> => {
    const now = await lockCurrent(c, purchaseId);
    if (!now.ok) return now;
    if (now.sent) return { ok: false, message: "freee に送った記録があるので、ここでは直せません。freee で直してください。" };
    if (now.lastId !== lastId) return { ok: false, message: "ほかの画面で直されています。画面を読み込み直してください。" };
    const r = planFix(now.cur, input.value);
    if (!r.ok) return r;
    const { total, tax, lines, removed } = r.plan;

    await record(c, actorId, purchaseId, "fix", input.value.reason, snapshot(now.cur.total, now.cur.tax, now.cur.lines), snapshot(total, tax, lines));
    if (removed.length > 0) await c.query(`DELETE FROM core.purchase_lines WHERE purchase_id = $1 AND part_model_id IS NULL AND id = ANY($2)`, [purchaseId, removed]);
    for (const l of lines) {
      const old = now.cur.lines.find((x) => x.id === l.id);
      if (l.part) {
        if (old!.alloc !== l.alloc) await c.query(`UPDATE core.purchase_lines SET alloc_excl_tax = $2 WHERE id = $1`, [l.id, l.alloc]);
      } else if (l.id === null) {
        await c.query(`INSERT INTO core.purchase_lines (purchase_id, description, qty, unit_price, unit_tax, extra_kind) VALUES ($1, $2, $3, $4, $5, $6)`, [purchaseId, l.description, l.qty, l.unitPrice, l.unitTax, l.kind]);
      } else if (old !== l) {
        await c.query(`UPDATE core.purchase_lines SET description = $2, qty = $3, unit_price = $4, unit_tax = $5, extra_kind = $6 WHERE id = $1`, [l.id, l.description, l.qty, l.unitPrice, l.unitTax, l.kind]);
      }
    }
    await c.query(`UPDATE core.purchases SET total_amount = $2, tax_amount = $3 WHERE id = $1`, [purchaseId, total, tax]);
    // 照合した額と同じになれば「支払い済み（明細と照合）」に、ちがえば戻す
    await c.query(`SELECT core.refresh_purchase_payment($1)`, [purchaseId]);
    const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
    return { ok: true, message: `直しました（合計 ${yen(now.cur.total)} → ${yen(total)}）。${total === now.cur.matched ? "明細と照合した額と合い、支払い済みになりました。" : ""}` };
  });
}

/** 合計がちがうが、このままでよい（一覧から外す）。金額は変えない。freee に送ったあとでも付けられる */
export async function keepPurchase(actorId: number, purchaseId: number, rawReason: unknown): Promise<Result> {
  const reason = parseReason(rawReason);
  if (!reason) return { ok: false, message: "このままでよい理由を入れてください（200文字まで）。" };
  return withActor({ kind: "user", userId: actorId }, async (c): Promise<Result> => {
    const now = await lockCurrent(c, purchaseId);
    if (!now.ok) return now;
    const same = snapshot(now.cur.total, now.cur.tax, now.cur.lines);
    await record(c, actorId, purchaseId, "keep", reason, same, same);
    return { ok: true, message: "このままでよいと記録しました。一覧には出なくなります。" };
  });
}
