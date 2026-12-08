import "server-only";
import { query, withActor } from "@/lib/db";
import { freeeGet, freeePost, type Fetch, type FreeeConfig } from "@/lib/freee/client";
import { getFreeeAccess, getFreeeConnection } from "@/lib/freee/connection";
import { buildPurchaseDeal, type DealDraft, type DealSettings, type PurchaseForDeal } from "@/lib/freee/purchase-deal-calc";

// 国内の仕入れを freee の取引（支出）として登録する（仕様書 F8）。
//   下書きは毎回 DB の値から作り直す（画面の値は信じない）。登録は人が1件ずつ押したときだけ（ルール4）。
//   同じ仕入れからは1つの取引だけ：送る前に freee_deals に「送っている」を入れてから送り、番号を残す。

type Result = { ok: true; message: string } | { ok: false; message: string };
type Key = "purchase_account_item" | "purchase_tax_code" | "section_manufacturing";

export type SettingView = Record<Key, { value: number; label: string } | null>;

export async function getDealSettingView(companyId: number): Promise<SettingView> {
  const rows = await query<{ key: Key; value: number; label: string }>(
    `SELECT key, value, label FROM core.freee_settings WHERE company_id = $1`,
    [companyId],
  );
  const out = { purchase_account_item: null, purchase_tax_code: null, section_manufacturing: null } as SettingView;
  for (const r of rows) out[r.key] = { value: r.value, label: r.label };
  return out;
}

function settingsOf(v: SettingView): DealSettings | null {
  if (!v.purchase_account_item || !v.purchase_tax_code || !v.section_manufacturing) return null;
  return { accountItemId: v.purchase_account_item.value, taxCode: v.purchase_tax_code.value, sectionId: v.section_manufacturing.value };
}

export type Option = { value: number; label: string };
export type SettingOptions = { accountItems: Option[]; taxes: Option[]; sections: Option[] };

const arr = (b: unknown, k: string): Record<string, unknown>[] => {
  const v = (b as Record<string, unknown>)?.[k];
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
};

/** freee の勘定科目・税区分・部門の選択肢（読むだけ） */
export async function loadSettingOptions(config: FreeeConfig, actorId: number, f: Fetch = fetch): Promise<{ ok: true; companyId: number; options: SettingOptions } | { ok: false; error: string }> {
  const a = await getFreeeAccess(config, { kind: "user", userId: actorId }, f);
  if (!a.ok) return { ok: false, error: a.error };
  const { accessToken, companyId } = a.access;
  try {
    const q = { company_id: String(companyId) };
    const [items, taxes, sections] = await Promise.all([
      freeeGet(accessToken, "/api/1/account_items", q, f),
      freeeGet(accessToken, `/api/1/taxes/companies/${companyId}`, {}, f),
      freeeGet(accessToken, "/api/1/sections", q, f),
    ]);
    const opt = (rows: Record<string, unknown>[], idKey: string, nameKeys: string[]) =>
      rows.flatMap((r) => {
        const id = r[idKey];
        const name = nameKeys.map((k) => r[k]).find((x): x is string => typeof x === "string" && x.length > 0);
        return typeof id === "number" && Number.isSafeInteger(id) && name && r.available !== false ? [{ value: id, label: name.slice(0, 200) }] : [];
      });
    return {
      ok: true,
      companyId,
      options: {
        accountItems: opt(arr(items, "account_items"), "id", ["name"]),
        taxes: opt(arr(taxes, "taxes"), "code", ["name_ja", "name"]),
        sections: opt(arr(sections, "sections"), "id", ["name"]),
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "不明なエラー" };
  }
}

/** 科目・税区分・部門を選ぶ（freee の選択肢にあるものだけ。名前は freee のものを残す） */
export async function saveDealSettings(
  actorId: number,
  config: FreeeConfig,
  chosen: { accountItem: number; taxCode: number; section: number },
  f: Fetch = fetch,
): Promise<Result> {
  const o = await loadSettingOptions(config, actorId, f);
  if (!o.ok) return { ok: false, message: `freee の選択肢を読めませんでした：${o.error}` };
  const pick = (list: Option[], v: number) => list.find((x) => x.value === v);
  const item = pick(o.options.accountItems, chosen.accountItem);
  const tax = pick(o.options.taxes, chosen.taxCode);
  const section = pick(o.options.sections, chosen.section);
  if (!item || !tax || !section) return { ok: false, message: "勘定科目・税区分・部門を freee の選択肢から選んでください。" };
  await withActor({ kind: "user", userId: actorId }, async (c) => {
    for (const [key, opt] of [
      ["purchase_account_item", item],
      ["purchase_tax_code", tax],
      ["section_manufacturing", section],
    ] as const) {
      await c.query(
        `INSERT INTO core.freee_settings (company_id, key, value, label) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, updated_at = now()`,
        [o.companyId, key, opt.value, opt.label],
      );
    }
  });
  return { ok: true, message: `保存しました：${item.label}・${tax.label}・${section.label}` };
}

type PurchaseRow = Omit<PurchaseForDeal, "lines" | "payments"> & { deal: { id: number; status: string; error: string | null } | null };

async function loadPurchases(ids: number[] | null, limit: number): Promise<(PurchaseForDeal & { deal: DealRow["pending"] })[]> {
  const rows = await query<PurchaseRow>(
    `SELECT p.id, s.name AS supplier, p.supplier_order_no AS "orderNo", p.ordered_on AS "orderedOn", p.total_amount AS total,
            p.paid_source AS "paidSource",
            (SELECT json_build_object('id', d.id, 'status', d.status, 'error', d.error) FROM core.freee_deals d
              WHERE d.source_type = 'purchase' AND d.source_id = p.id) AS deal
       FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id
      WHERE p.kind = 'domestic' AND p.status <> 'cancelled'
        AND ($1::bigint[] IS NULL OR p.id = ANY($1))
        AND NOT EXISTS (SELECT 1 FROM core.freee_deals d WHERE d.source_type = 'purchase' AND d.source_id = p.id AND d.status = 'registered')
      ORDER BY p.ordered_on, p.id
      LIMIT $2`,
    [ids, limit],
  );
  if (rows.length === 0) return [];
  const pids = rows.map((r) => r.id);
  const lines = await query<{ purchaseId: number; description: string; qty: number; unitPrice: number }>(
    `SELECT purchase_id AS "purchaseId", description, qty, unit_price AS "unitPrice" FROM core.purchase_lines
      WHERE purchase_id = ANY($1) ORDER BY id`,
    [pids],
  );
  const pays = await query<{ purchaseId: number; date: string; walletableType: PurchaseForDeal["payments"][number]["walletableType"]; walletableFreeeId: number; amount: number }>(
    `SELECT s.purchase_id AS "purchaseId", s.txn_date AS date, w.type AS "walletableType", w.freee_id AS "walletableFreeeId", s.amount
       FROM core.statement_lines s JOIN core.freee_walletables w ON w.id = s.walletable_id
      WHERE s.purchase_id = ANY($1) AND s.match_status = 'matched' ORDER BY s.txn_date, s.id`,
    [pids],
  );
  return rows.map((r) => ({
    ...r,
    lines: lines.filter((l) => l.purchaseId === r.id),
    payments: pays.filter((x) => x.purchaseId === r.id),
  }));
}

export type DealRow = {
  purchaseId: number;
  supplier: string;
  orderNo: string | null;
  orderedOn: string;
  draft: DealDraft;
  pending: { id: number; status: string; error: string | null } | null;
};

/** まだ freee に登録していない国内の仕入れと、その下書き（古い順） */
export async function listPurchaseDeals(today: string, limit = 200): Promise<{ companyId: number | null; settings: SettingView | null; rows: DealRow[] }> {
  const conn = await getFreeeConnection();
  if (!conn) return { companyId: null, settings: null, rows: [] };
  const view = await getDealSettingView(conn.companyId);
  const settings = settingsOf(view);
  const purchases = await loadPurchases(null, limit);
  return {
    companyId: conn.companyId,
    settings: view,
    rows: purchases.map((p) => ({
      purchaseId: p.id,
      supplier: p.supplier,
      orderNo: p.orderNo,
      orderedOn: p.orderedOn,
      draft: buildPurchaseDeal(p, conn.companyId, settings, today),
      pending: p.deal,
    })),
  };
}

export type RegisteredDeal = { id: number; purchaseId: number; supplier: string; orderNo: string | null; issueDate: string; amount: number; settled: boolean; freeeDealId: number; registeredAt: Date };

export async function listRegisteredDeals(limit = 30): Promise<RegisteredDeal[]> {
  return query<RegisteredDeal>(
    `SELECT d.id, p.id AS "purchaseId", s.name AS supplier, p.supplier_order_no AS "orderNo", d.issue_date AS "issueDate", d.amount, d.settled,
            d.freee_deal_id AS "freeeDealId", d.registered_at AS "registeredAt"
       FROM core.freee_deals d JOIN core.purchases p ON p.id = d.source_id JOIN core.suppliers s ON s.id = p.supplier_id
      WHERE d.source_type = 'purchase' AND d.status = 'registered'
      ORDER BY d.registered_at DESC LIMIT $1`,
    [limit],
  );
}

/** 1件を freee に登録する。下書きは DB から作り直し、登録できる状態のときだけ送る */
export async function registerPurchaseDeal(actorId: number, config: FreeeConfig, purchaseId: number, today: string, f: Fetch = fetch): Promise<Result> {
  const conn = await getFreeeConnection();
  if (!conn || conn.status !== "active") return { ok: false, message: "freee につながっていません（設定の「freee との接続」から）。" };
  const settings = settingsOf(await getDealSettingView(conn.companyId));
  const [p] = await loadPurchases([purchaseId], 1);
  if (!p) return { ok: false, message: "その仕入れは、もう登録したか、記帳の対象ではありません。" };
  if (p.deal) return { ok: false, message: "この仕入れは送った記録があります。freee で確かめてから、下のボタンで片づけてください。" };
  const draft = buildPurchaseDeal(p, conn.companyId, settings, today);
  if (draft.state !== "ready") return { ok: false, message: draft.reason };

  // 送る前に「送っている」を残す（同じ仕入れを二重に送らない）
  let rowId: number;
  try {
    rowId = await withActor({ kind: "user", userId: actorId }, async (c) => {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
         VALUES ('purchase', $1, $2, 'sending', $3, $4, $5, $6, $7) RETURNING id`,
        [purchaseId, conn.companyId, draft.body.issue_date, draft.amount, draft.settled, JSON.stringify(draft.body), actorId],
      );
      return r.rows[0].id;
    });
  } catch {
    return { ok: false, message: "この仕入れは、ほかの画面で登録しているところです。" };
  }

  const a = await getFreeeAccess(config, { kind: "user", userId: actorId }, f);
  if (!a.ok) {
    await withActor({ kind: "user", userId: actorId }, (c) => c.query(`DELETE FROM core.freee_deals WHERE id = $1 AND status = 'sending'`, [rowId]));
    return { ok: false, message: a.error };
  }
  const r = await freeePost(a.access.accessToken, "/api/1/deals", draft.body, f);
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (r.ok) {
      const id = (r.body as { deal?: { id?: unknown } })?.deal?.id;
      if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
        await c.query(`UPDATE core.freee_deals SET status = 'registered', freee_deal_id = $2, registered_at = now(), error = NULL WHERE id = $1`, [rowId, id]);
        return { ok: true, message: `freee に登録しました（取引 ${id}、${draft.settled ? "支払い済み" : "未決済"}）。` };
      }
      await c.query(`UPDATE core.freee_deals SET status = 'unknown', error = $2 WHERE id = $1`, [rowId, "freee の返事に取引の番号がありません"]);
      return { ok: false, message: "freee の返事に取引の番号がありません。freee で登録されたか確かめてください。" };
    }
    if (r.uncertain) {
      await c.query(`UPDATE core.freee_deals SET status = 'unknown', error = $2 WHERE id = $1`, [rowId, r.message.slice(0, 300)]);
      return { ok: false, message: `${r.message} freee で確かめてから、この画面で片づけてください。` };
    }
    await c.query(`DELETE FROM core.freee_deals WHERE id = $1`, [rowId]);
    return { ok: false, message: r.message };
  });
}

/** 送ったか分からない記録を片づける：freee に無かった → 消してやり直せるように／有った → 番号を入れて登録済みに */
export async function resolveUnknownDeal(actorId: number, rowId: number, freeeDealId: number | null): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (freeeDealId === null) {
      const r = await c.query(`DELETE FROM core.freee_deals WHERE id = $1 AND status IN ('unknown', 'sending') AND created_at < now() - interval '1 minute'`, [rowId]);
      return r.rowCount === 1 ? { ok: true, message: "片づけました。もう一度登録できます。" } : { ok: false, message: "片づけられる記録ではありません（送っている途中なら、1分ほど待ってください）。" };
    }
    if (!Number.isSafeInteger(freeeDealId) || freeeDealId <= 0) return { ok: false, message: "freee の取引の番号を数字で入れてください。" };
    const r = await c.query(
      `UPDATE core.freee_deals SET status = 'registered', freee_deal_id = $2, registered_at = now(), error = NULL WHERE id = $1 AND status IN ('unknown', 'sending')`,
      [rowId, freeeDealId],
    );
    return r.rowCount === 1 ? { ok: true, message: `取引 ${freeeDealId} として登録済みにしました。` } : { ok: false, message: "その記録はありません。" };
  });
}
