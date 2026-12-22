import "server-only";
import { query, withActor } from "@/lib/db";
import { freeeGet, freeePost, type Fetch, type FreeeConfig } from "@/lib/freee/client";
import { getFreeeAccess, getFreeeConnection } from "@/lib/freee/connection";
import { listSettlements } from "@/lib/amazon-finance";
import { buildAmazonDeal, type AmazonDealDraft, type AmazonDealSettings } from "@/lib/freee/amazon-deal-calc";
import {
  buildImportDeal,
  buildPrepaymentTransfer,
  type ImportDealDraft,
  type ImportDealSettings,
  type ImportForDeal,
  type TransferBody,
  type TransferDraft,
} from "@/lib/freee/import-deal-calc";
import { buildPurchaseDeal, type DealBody, type DealDraft, type DealSettings, type PurchaseForDeal } from "@/lib/freee/purchase-deal-calc";

// 国内の仕入れを freee の取引（支出）として登録する（仕様書 F8）。
//   下書きは毎回 DB の値から作り直す（画面の値は信じない）。登録は人が1件ずつ押したときだけ（ルール4）。
//   同じ仕入れからは1つの取引だけ：送る前に freee_deals に「送っている」を入れてから送り、番号を残す。

type Result = { ok: true; message: string } | { ok: false; message: string };
const PURCHASE_KEYS = ["purchase_account_item", "purchase_tax_code", "section_manufacturing"] as const;
export const AMAZON_KEYS = [
  "amazon_sales_account",
  "amazon_sales_tax_code",
  "amazon_fee_account",
  "amazon_fee_tax_code",
  "amazon_ads_account",
  "section_sales",
  "section_marketing",
  "amazon_deposit_walletable",
] as const;
export const IMPORT_KEYS = [
  "import_goods_account",
  "import_goods_tax_code",
  "import_vat_account",
  "import_vat_tax_code",
  "import_prepaid_wallet",
  "prepay_from_bank",
] as const;
type Key = (typeof PURCHASE_KEYS)[number] | (typeof AMAZON_KEYS)[number] | (typeof IMPORT_KEYS)[number];

export type SettingView = Record<Key, { value: number; label: string } | null>;

export async function getDealSettingView(companyId: number): Promise<SettingView> {
  const rows = await query<{ key: Key; value: number; label: string }>(
    `SELECT key, value, label FROM core.freee_settings WHERE company_id = $1`,
    [companyId],
  );
  const out = Object.fromEntries([...PURCHASE_KEYS, ...AMAZON_KEYS, ...IMPORT_KEYS].map((k) => [k, null])) as SettingView;
  for (const r of rows) out[r.key] = { value: r.value, label: r.label };
  return out;
}

function settingsOf(v: SettingView): DealSettings | null {
  if (!v.purchase_account_item || !v.purchase_tax_code || !v.section_manufacturing) return null;
  return { accountItemId: v.purchase_account_item.value, taxCode: v.purchase_tax_code.value, sectionId: v.section_manufacturing.value };
}

export type Option = { value: number; label: string };
export type SettingOptions = { accountItems: Option[]; taxes: Option[]; sections: Option[]; banks: Option[]; wallets: Option[] };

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
    const [items, taxes, sections, walletables] = await Promise.all([
      freeeGet(accessToken, "/api/1/account_items", q, f),
      freeeGet(accessToken, `/api/1/taxes/companies/${companyId}`, {}, f),
      freeeGet(accessToken, "/api/1/sections", q, f),
      freeeGet(accessToken, "/api/1/walletables", q, f),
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
        banks: opt(arr(walletables, "walletables").filter((w) => w.type === "bank_account"), "id", ["name"]),
        wallets: opt(arr(walletables, "walletables").filter((w) => w.type === "wallet"), "id", ["name"]),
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
      WHERE d.source_type = 'purchase' AND d.status = 'registered' AND p.kind = 'domestic'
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

  return sendDeal(actorId, config, conn.companyId, "purchase", purchaseId, draft, f);
}

/**
 * 取引を freee に送る（仕入れ・Amazon の入金で共通）。送る前に「送っている」を残し（同じ元データを二重に送らない）、
 * 成功したら番号を残す。4xx は記録を消してやり直せるように、通信の失敗・5xx は「分からない」にする
 */
async function sendDeal(
  actorId: number,
  config: FreeeConfig,
  companyId: number,
  sourceType: "purchase" | "amazon_settlement" | "agent_prepayment",
  sourceId: number,
  draft: { body: DealBody | TransferBody; amount: number; settled: boolean },
  f: Fetch = fetch,
): Promise<Result> {
  // 取引（収入・支出）か、取引（振替）か
  const kind = sourceType === "agent_prepayment" ? "transfer" : "deal";
  const issueDate = "issue_date" in draft.body ? draft.body.issue_date : draft.body.date;
  let rowId: number;
  try {
    rowId = await withActor({ kind: "user", userId: actorId }, async (c) => {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by, freee_kind)
         VALUES ($1, $2, $3, 'sending', $4, $5, $6, $7, $8, $9) RETURNING id`,
        [sourceType, sourceId, companyId, issueDate, draft.amount, draft.settled, JSON.stringify(draft.body), actorId, kind],
      );
      return r.rows[0].id;
    });
  } catch {
    return { ok: false, message: "これは、もう送った記録があるか、ほかの画面で登録しているところか、金額が変わっています。画面を読み込み直してください。" };
  }

  const a = await getFreeeAccess(config, { kind: "user", userId: actorId }, f);
  if (!a.ok) {
    await withActor({ kind: "user", userId: actorId }, (c) => c.query(`DELETE FROM core.freee_deals WHERE id = $1 AND status = 'sending'`, [rowId]));
    return { ok: false, message: a.error };
  }
  const r = await freeePost(a.access.accessToken, kind === "transfer" ? "/api/1/transfers" : "/api/1/deals", draft.body, f);
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (r.ok) {
      const id = (r.body as { deal?: { id?: unknown }; transfer?: { id?: unknown } })?.[kind]?.id;
      if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
        await c.query(`UPDATE core.freee_deals SET status = 'registered', freee_deal_id = $2, registered_at = now(), error = NULL WHERE id = $1`, [rowId, id]);
        return {
          ok: true,
          message: kind === "transfer" ? `freee に口座振替として登録しました（振替 ${id}）。` : `freee に登録しました（取引 ${id}、${draft.settled ? "決済あり" : "未決済"}）。`,
        };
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

// ---------- Amazon の入金（作る順の9番目） ----------

function amazonSettingsOf(v: SettingView): AmazonDealSettings | null {
  const need = [v.amazon_sales_account, v.amazon_sales_tax_code, v.amazon_fee_account, v.amazon_fee_tax_code, v.amazon_ads_account, v.section_sales, v.section_marketing];
  if (need.some((x) => x === null)) return null;
  return {
    salesAccount: v.amazon_sales_account!.value,
    salesTax: v.amazon_sales_tax_code!.value,
    feeAccount: v.amazon_fee_account!.value,
    feeTax: v.amazon_fee_tax_code!.value,
    adsAccount: v.amazon_ads_account!.value,
    sectionSales: v.section_sales!.value,
    sectionMarketing: v.section_marketing!.value,
    depositWalletable: v.amazon_deposit_walletable?.value ?? null,
  };
}

export type AmazonChoice = {
  salesAccount: number;
  salesTax: number;
  feeAccount: number;
  feeTax: number;
  adsAccount: number;
  sectionSales: number;
  sectionMarketing: number;
  /** 0 なら選ばない（未決済で登録する） */
  depositWalletable: number;
};

/** Amazon の入金の科目・税区分・部門・入金先を選ぶ（freee の選択肢にあるものだけ） */
export async function saveAmazonDealSettings(actorId: number, config: FreeeConfig, chosen: AmazonChoice, f: Fetch = fetch): Promise<Result> {
  const o = await loadSettingOptions(config, actorId, f);
  if (!o.ok) return { ok: false, message: `freee の選択肢を読めませんでした：${o.error}` };
  const pick = (list: Option[], v: number) => list.find((x) => x.value === v);
  const rows = [
    ["amazon_sales_account", pick(o.options.accountItems, chosen.salesAccount)],
    ["amazon_sales_tax_code", pick(o.options.taxes, chosen.salesTax)],
    ["amazon_fee_account", pick(o.options.accountItems, chosen.feeAccount)],
    ["amazon_fee_tax_code", pick(o.options.taxes, chosen.feeTax)],
    ["amazon_ads_account", pick(o.options.accountItems, chosen.adsAccount)],
    ["section_sales", pick(o.options.sections, chosen.sectionSales)],
    ["section_marketing", pick(o.options.sections, chosen.sectionMarketing)],
  ] as const;
  if (rows.some(([, x]) => !x)) return { ok: false, message: "勘定科目・税区分・部門を freee の選択肢から選んでください。" };
  const bank = chosen.depositWalletable ? pick(o.options.banks, chosen.depositWalletable) : null;
  if (chosen.depositWalletable && !bank) return { ok: false, message: "入金先の口座を freee の選択肢から選んでください。" };
  await withActor({ kind: "user", userId: actorId }, async (c) => {
    for (const [key, opt] of rows) {
      await c.query(
        `INSERT INTO core.freee_settings (company_id, key, value, label) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, updated_at = now()`,
        [o.companyId, key, opt!.value, opt!.label],
      );
    }
    if (bank) {
      await c.query(
        `INSERT INTO core.freee_settings (company_id, key, value, label) VALUES ($1, 'amazon_deposit_walletable', $2, $3)
         ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, updated_at = now()`,
        [o.companyId, bank.value, bank.label],
      );
    } else {
      await c.query(`DELETE FROM core.freee_settings WHERE company_id = $1 AND key = 'amazon_deposit_walletable'`, [o.companyId]);
    }
  });
  return { ok: true, message: "保存しました。" };
}

export type AmazonDealRow = {
  settlementRowId: number;
  settlementId: string;
  periodStart: Date;
  periodEnd: Date | null;
  draft: AmazonDealDraft;
  pending: { id: number; status: string; error: string | null } | null;
};

/** まだ freee に登録していない Amazon の入金のまとまり（新しい順、直近24） */
export async function listAmazonDeals(): Promise<{ companyId: number | null; settings: SettingView | null; rows: AmazonDealRow[] }> {
  const conn = await getFreeeConnection();
  if (!conn) return { companyId: null, settings: null, rows: [] };
  const view = await getDealSettingView(conn.companyId);
  const settings = amazonSettingsOf(view);
  const [settlements, deals] = await Promise.all([
    listSettlements(24),
    query<{ sourceId: number; id: number; status: string; error: string | null }>(
      `SELECT source_id AS "sourceId", id, status, error FROM core.freee_deals WHERE source_type = 'amazon_settlement'`,
    ),
  ]);
  const byId = new Map(deals.map((d) => [d.sourceId, d]));
  return {
    companyId: conn.companyId,
    settings: view,
    rows: settlements
      .filter((s) => byId.get(s.id)?.status !== "registered")
      .map((s) => {
        const d = byId.get(s.id);
        return {
          settlementRowId: s.id,
          settlementId: s.settlementId,
          periodStart: s.periodStart,
          periodEnd: s.periodEnd,
          draft: buildAmazonDeal(s, conn.companyId, settings),
          pending: d ? { id: d.id, status: d.status, error: d.error } : null,
        };
      }),
  };
}

export type RegisteredAmazonDeal = { id: number; settlementId: string; issueDate: string; amount: number; settled: boolean; freeeDealId: number; registeredAt: Date };

export async function listRegisteredAmazonDeals(limit = 30): Promise<RegisteredAmazonDeal[]> {
  return query<RegisteredAmazonDeal>(
    `SELECT d.id, s.settlement_id AS "settlementId", d.issue_date AS "issueDate", d.amount, d.settled, d.freee_deal_id AS "freeeDealId",
            d.registered_at AS "registeredAt"
       FROM core.freee_deals d JOIN core.amazon_settlements s ON s.id = d.source_id
      WHERE d.source_type = 'amazon_settlement' AND d.status = 'registered'
      ORDER BY d.registered_at DESC LIMIT $1`,
    [limit],
  );
}

/** Amazon の入金のまとまりを1つ freee に登録する。下書きは DB から作り直し、登録できる状態のときだけ送る */
export async function registerAmazonDeal(actorId: number, config: FreeeConfig, settlementRowId: number, f: Fetch = fetch): Promise<Result> {
  const conn = await getFreeeConnection();
  if (!conn || conn.status !== "active") return { ok: false, message: "freee につながっていません（設定の「freee との接続」から）。" };
  const { rows } = await listAmazonDeals();
  const row = rows.find((r) => r.settlementRowId === settlementRowId);
  if (!row) return { ok: false, message: "その入金のまとまりは、もう登録したか、ありません。" };
  if (row.pending) return { ok: false, message: "このまとまりは送った記録があります。freee で確かめてから、片づけてください。" };
  if (row.draft.state !== "ready") return { ok: false, message: row.draft.reason };
  return sendDeal(actorId, config, conn.companyId, "amazon_settlement", settlementRowId, row.draft, f);
}

// ---------- 前払いと輸入の買い付け（作る順の10番目） ----------

function importSettingsOf(v: SettingView): ImportDealSettings | null {
  const need = [v.import_goods_account, v.import_goods_tax_code, v.import_vat_account, v.import_vat_tax_code, v.import_prepaid_wallet, v.prepay_from_bank, v.section_manufacturing];
  if (need.some((x) => x === null)) return null;
  return {
    goodsAccount: v.import_goods_account!.value,
    goodsTax: v.import_goods_tax_code!.value,
    vatAccount: v.import_vat_account!.value,
    vatTax: v.import_vat_tax_code!.value,
    section: v.section_manufacturing!.value,
    prepaidWallet: v.import_prepaid_wallet!.value,
    fromBank: v.prepay_from_bank!.value,
  };
}

export type ImportChoice = { goodsAccount: number; goodsTax: number; vatAccount: number; vatTax: number; prepaidWallet: number; fromBank: number };

/** 輸入の科目・税区分・前払いの口座・振込元を選ぶ（部門は国内の仕入れと同じ「製造」） */
export async function saveImportDealSettings(actorId: number, config: FreeeConfig, chosen: ImportChoice, f: Fetch = fetch): Promise<Result> {
  const o = await loadSettingOptions(config, actorId, f);
  if (!o.ok) return { ok: false, message: `freee の選択肢を読めませんでした：${o.error}` };
  const pick = (list: Option[], v: number) => list.find((x) => x.value === v);
  const rows = [
    ["import_goods_account", pick(o.options.accountItems, chosen.goodsAccount)],
    ["import_goods_tax_code", pick(o.options.taxes, chosen.goodsTax)],
    ["import_vat_account", pick(o.options.accountItems, chosen.vatAccount)],
    ["import_vat_tax_code", pick(o.options.taxes, chosen.vatTax)],
    ["import_prepaid_wallet", pick(o.options.wallets, chosen.prepaidWallet)],
    ["prepay_from_bank", pick(o.options.banks, chosen.fromBank)],
  ] as const;
  if (rows.some(([, x]) => !x)) return { ok: false, message: "勘定科目・税区分・口座を freee の選択肢から選んでください。" };
  await withActor({ kind: "user", userId: actorId }, async (c) => {
    for (const [key, opt] of rows) {
      await c.query(
        `INSERT INTO core.freee_settings (company_id, key, value, label) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, updated_at = now()`,
        [o.companyId, key, opt!.value, opt!.label],
      );
    }
  });
  return { ok: true, message: "保存しました。" };
}

export type ImportDealRow =
  | { kind: "prepayment"; id: number; title: string; date: string; draft: TransferDraft; pending: DealRow["pending"] }
  | { kind: "import"; id: number; title: string; date: string; draft: ImportDealDraft; pending: DealRow["pending"] };

async function loadImports(): Promise<(ImportForDeal & { deal: DealRow["pending"] })[]> {
  const rows = await query<Omit<ImportForDeal, "lines"> & { deal: DealRow["pending"] }>(
    `SELECT p.id, s.name AS agent, p.supplier_order_no AS "orderNo", p.ordered_on AS "orderedOn", p.total_amount AS total,
            p.cost_confirmed_at IS NOT NULL AS confirmed,
            (SELECT json_build_object('id', d.id, 'status', d.status, 'error', d.error) FROM core.freee_deals d
              WHERE d.source_type = 'purchase' AND d.source_id = p.id) AS deal
       FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id
      WHERE p.kind = 'import' AND p.status <> 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM core.freee_deals d WHERE d.source_type = 'purchase' AND d.source_id = p.id AND d.status = 'registered')
      ORDER BY p.ordered_on, p.id`,
  );
  if (rows.length === 0) return [];
  const lines = await query<{ purchaseId: number; description: string; qty: number; unitPrice: number; costKind: ImportForDeal["lines"][number]["costKind"] }>(
    `SELECT purchase_id AS "purchaseId", description, qty, unit_price AS "unitPrice", cost_kind AS "costKind"
       FROM core.purchase_lines WHERE purchase_id = ANY($1) ORDER BY part_model_id IS NULL, id`,
    [rows.map((r) => r.id)],
  );
  return rows.map((r) => ({ ...r, lines: lines.filter((l) => l.purchaseId === r.id) }));
}

async function loadPrepayments() {
  return query<{ id: number; agent: string; paidOn: string; amount: number; note: string | null; deal: DealRow["pending"] }>(
    `SELECT a.id, s.name AS agent, a.paid_on AS "paidOn", a.amount, a.note,
            (SELECT json_build_object('id', d.id, 'status', d.status, 'error', d.error) FROM core.freee_deals d
              WHERE d.source_type = 'agent_prepayment' AND d.source_id = a.id) AS deal
       FROM core.agent_prepayments a JOIN core.suppliers s ON s.id = a.supplier_id
      WHERE NOT EXISTS (SELECT 1 FROM core.freee_deals d WHERE d.source_type = 'agent_prepayment' AND d.source_id = a.id AND d.status = 'registered')
      ORDER BY a.paid_on, a.id`,
  );
}

/** まだ freee に登録していない前払いと買い付け（古い順） */
export async function listImportDeals(): Promise<{ companyId: number | null; settings: SettingView | null; rows: ImportDealRow[] }> {
  const conn = await getFreeeConnection();
  if (!conn) return { companyId: null, settings: null, rows: [] };
  const view = await getDealSettingView(conn.companyId);
  const settings = importSettingsOf(view);
  const [prepays, imports] = await Promise.all([loadPrepayments(), loadImports()]);
  const rows: ImportDealRow[] = [
    ...prepays.map((p) => ({
      kind: "prepayment" as const,
      id: p.id,
      title: `${p.agent} への前払い`,
      date: p.paidOn,
      draft: buildPrepaymentTransfer(p, conn.companyId, settings),
      pending: p.deal,
    })),
    ...imports.map((p) => ({
      kind: "import" as const,
      id: p.id,
      title: `${p.agent}${p.orderNo ? `（${p.orderNo}）` : ""} の買い付け`,
      date: p.orderedOn,
      draft: buildImportDeal(p, conn.companyId, settings),
      pending: p.deal,
    })),
  ].sort((a, b) => (a.date === b.date ? (a.kind === "prepayment" ? -1 : 1) : a.date < b.date ? -1 : 1));
  return { companyId: conn.companyId, settings: view, rows };
}

/** 前払いか買い付けを1件 freee に登録する。下書きは DB から作り直し、登録できる状態のときだけ送る */
export async function registerImportDeal(actorId: number, config: FreeeConfig, kind: "prepayment" | "import", id: number, f: Fetch = fetch): Promise<Result> {
  const conn = await getFreeeConnection();
  if (!conn || conn.status !== "active") return { ok: false, message: "freee につながっていません（設定の「freee との接続」から）。" };
  const { rows } = await listImportDeals();
  const row = rows.find((r) => r.kind === kind && r.id === id);
  if (!row) return { ok: false, message: "それは、もう登録したか、ありません。" };
  if (row.pending) return { ok: false, message: "送った記録があります。freee で確かめてから、片づけてください。" };
  if (row.draft.state !== "ready") return { ok: false, message: row.draft.reason };
  return sendDeal(actorId, config, conn.companyId, kind === "prepayment" ? "agent_prepayment" : "purchase", id, row.draft, f);
}

export type RegisteredImportDeal = { id: number; title: string; issueDate: string; amount: number; kind: "deal" | "transfer"; freeeDealId: number; registeredAt: Date };

export async function listRegisteredImportDeals(limit = 30): Promise<RegisteredImportDeal[]> {
  return query<RegisteredImportDeal>(
    `SELECT d.id, d.issue_date AS "issueDate", d.amount, d.freee_kind AS kind, d.freee_deal_id AS "freeeDealId", d.registered_at AS "registeredAt",
            CASE WHEN d.source_type = 'agent_prepayment'
                 THEN (SELECT s.name || ' への前払い' FROM core.agent_prepayments a JOIN core.suppliers s ON s.id = a.supplier_id WHERE a.id = d.source_id)
                 ELSE (SELECT s.name || coalesce('（' || p.supplier_order_no || '）', '') || ' の買い付け'
                         FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id WHERE p.id = d.source_id) END AS title
       FROM core.freee_deals d
      WHERE d.status = 'registered'
        AND (d.source_type = 'agent_prepayment'
             OR (d.source_type = 'purchase' AND EXISTS (SELECT 1 FROM core.purchases p WHERE p.id = d.source_id AND p.kind = 'import')))
      ORDER BY d.registered_at DESC LIMIT $1`,
    [limit],
  );
}
