// 代行業者への前払いと輸入の買い付けから、freee に送る中身を作る（仕様書 F8）。DB を使わないので、そのままテストできる。
//   ・前払い：銀行口座 →「前払いの口座」（freee のその他の決済口座）への口座振替
//   ・買い付け：原価を確定したら、支出の取引（日付は買い付けの日、部門は製造）。前払いの口座から払った（決済あり）で登録。
//     商品代と諸費用（輸入消費税以外）は仕入高などの科目、輸入消費税は別の科目・税区分の行
import { costKindLabel, type CostKind } from "@/lib/import-calc";
import type { DealBody } from "@/lib/freee/purchase-deal-calc";

export type ImportDealSettings = {
  goodsAccount: number;
  goodsTax: number;
  vatAccount: number;
  vatTax: number;
  section: number;
  /** 前払いの口座（freee のその他の決済口座の ID） */
  prepaidWallet: number;
  /** 前払いを振り込む銀行口座（freee の ID） */
  fromBank: number;
};

export type TransferBody = {
  company_id: number;
  date: string;
  from_walletable_type: "bank_account";
  from_walletable_id: number;
  to_walletables: { type: "wallet"; id: number; amount: number; description: string }[];
};

export type PrepaymentForDeal = { id: number; agent: string; paidOn: string; amount: number; note: string | null };

export type TransferDraft =
  | { state: "ready"; settled: true; body: TransferBody; amount: number }
  | { state: "review"; reason: string; amount: number };

export function buildPrepaymentTransfer(p: PrepaymentForDeal, companyId: number, s: ImportDealSettings | null): TransferDraft {
  if (!s) return { state: "review", reason: "輸入の勘定科目・税区分・口座を選んでください（この画面の上）。", amount: p.amount };
  const description = `${p.agent} への前払い${p.note ? `（${p.note}）` : ""}`.slice(0, 250);
  return {
    state: "ready",
    settled: true,
    amount: p.amount,
    body: {
      company_id: companyId,
      date: p.paidOn,
      from_walletable_type: "bank_account",
      from_walletable_id: s.fromBank,
      to_walletables: [{ type: "wallet", id: s.prepaidWallet, amount: p.amount, description }],
    },
  };
}

export type ImportForDeal = {
  id: number;
  agent: string;
  orderNo: string | null;
  orderedOn: string;
  total: number;
  confirmed: boolean;
  lines: { description: string; qty: number; unitPrice: number; costKind: CostKind | null }[];
};

export type ImportDealDraft =
  | { state: "ready"; settled: true; body: DealBody; amount: number }
  | { state: "waiting" | "review"; reason: string; amount: number };

export function buildImportDeal(p: ImportForDeal, companyId: number, s: ImportDealSettings | null): ImportDealDraft {
  const amount = p.total;
  if (!p.confirmed) return { state: "waiting", reason: "原価の確定を待っています（請求がそろったら、仕入れの画面で「原価を確定」）。", amount };
  if (!s) return { state: "review", reason: "輸入の勘定科目・税区分・口座を選んでください（この画面の上）。", amount };
  const sum = p.lines.reduce((a, l) => a + l.qty * l.unitPrice, 0);
  if (sum !== p.total || p.total <= 0) {
    return { state: "review", reason: `明細の合計（${sum}円）と買い付けの合計（${p.total}円）が合いません。`, amount };
  }
  const head = `${p.agent}${p.orderNo ? ` ${p.orderNo}` : ""}`;
  const details = p.lines
    .filter((l) => l.qty * l.unitPrice > 0)
    .map((l) => {
      const vat = l.costKind === "import_vat";
      const what = l.costKind ? (l.description || costKindLabel[l.costKind]) : `${l.description} ${l.qty}×${l.unitPrice.toLocaleString("ja-JP")}円`;
      return {
        account_item_id: vat ? s.vatAccount : s.goodsAccount,
        tax_code: vat ? s.vatTax : s.goodsTax,
        section_id: s.section,
        amount: l.qty * l.unitPrice,
        description: `${head}：${what}`.slice(0, 250),
      };
    });
  const body: DealBody = {
    company_id: companyId,
    issue_date: p.orderedOn,
    type: "expense",
    details,
    payments: [{ date: p.orderedOn, from_walletable_type: "wallet", from_walletable_id: s.prepaidWallet, amount: p.total }],
  };
  if (p.orderNo) body.ref_number = p.orderNo.slice(0, 50);
  return { state: "ready", settled: true, body, amount };
}
