// Amazon の入金のまとまりから freee の取引（収入）の下書きを作る（仕様書 F8「freee への記帳」）。DB を使わないので、そのままテストできる。
//   ・締まって（Closed）取引を取り込み終え、検算（入金額 − 繰越 − 取引の合計）が 0 のものだけ
//   ・明細行は売上・割引・返金・Amazon 手数料・FBA 手数料・広告費（売上・入金の画面の区分）。費用はマイナスの行（控除）
//     部門は販売、広告費はマーケティング。消費税の区分は売上の行に足す（税込で登録する）
//   ・「その他」の内訳があれば要確認（区分のことばを足すか、freee で手で直す）
//   ・繰越がなく、入金が済んでいれば、入金先の口座への入金（決済あり）で登録する。それ以外は未決済
import type { SettlementTotals } from "@/lib/amazon/finance-calc";
import { todayJst } from "@/lib/format";
import type { DealBody } from "@/lib/freee/purchase-deal-calc";

export type AmazonDealSettings = {
  salesAccount: number;
  salesTax: number;
  feeAccount: number;
  feeTax: number;
  adsAccount: number;
  sectionSales: number;
  sectionMarketing: number;
  /** Amazon からの入金先（freee の銀行口座の ID）。なければ未決済で登録する */
  depositWalletable: number | null;
};

export type SettlementForDeal = {
  id: number;
  settlementId: string;
  periodStart: Date;
  periodEnd: Date | null;
  depositDate: string | null;
  total: number;
  status: "Open" | "Closed";
  fundTransferStatus: string | null;
  beginningBalance: number | null;
  complete: boolean;
  totals: SettlementTotals;
  diff: number | null;
};

export type AmazonDealDraft =
  | { state: "ready"; settled: boolean; body: DealBody; amount: number; note: string | null }
  | { state: "waiting" | "review"; reason: string; amount: number };

const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

/** 明細行の素（区分 → 科目・税区分・部門・説明） */
function lineSpecs(t: SettlementTotals, s: AmazonDealSettings) {
  return [
    { amount: t.sales + t.tax, account: s.salesAccount, tax: s.salesTax, section: s.sectionSales, label: "売上（商品代金・送料、税込）" },
    { amount: t.promotion, account: s.salesAccount, tax: s.salesTax, section: s.sectionSales, label: "割引・クーポン" },
    { amount: t.refund, account: s.salesAccount, tax: s.salesTax, section: s.sectionSales, label: "返金" },
    { amount: t.amazon_fees, account: s.feeAccount, tax: s.feeTax, section: s.sectionSales, label: "Amazon 手数料" },
    { amount: t.fba_fees, account: s.feeAccount, tax: s.feeTax, section: s.sectionSales, label: "FBA 手数料" },
    { amount: t.ads, account: s.adsAccount, tax: s.feeTax, section: s.sectionMarketing, label: "広告費" },
  ];
}

/** 取引の金額（このまとまりの取引の合計。振込・振替と繰越は入れない） */
export function settlementNet(t: SettlementTotals): number {
  return t.sales + t.tax + t.promotion + t.refund + t.amazon_fees + t.fba_fees + t.ads + t.other;
}

export function buildAmazonDeal(s: SettlementForDeal, companyId: number, settings: AmazonDealSettings | null): AmazonDealDraft {
  const amount = settlementNet(s.totals);
  if (s.status !== "Closed" || !s.complete || !s.periodEnd) {
    return { state: "waiting", reason: "入金のまとまりが締まって、取引を取り込み終えるのを待っています。", amount };
  }
  if (s.diff !== 0) return { state: "review", reason: `検算が合いません（差額 ${yen(s.diff ?? 0)}）。売上・入金の画面で確かめてください。`, amount };
  if (s.totals.other !== 0) {
    return { state: "review", reason: `区分が「その他」の内訳が ${yen(s.totals.other)} あります。区分を決めてから登録します（freee で手で登録してもかまいません）。`, amount };
  }
  if (!settings) return { state: "review", reason: "Amazon の入金の勘定科目・税区分・部門を選んでください（この画面の上）。", amount };
  if (amount <= 0) return { state: "review", reason: `取引の合計が ${yen(amount)} です（収入として登録できません）。freee で手で登録してください。`, amount };

  const details = lineSpecs(s.totals, settings)
    .filter((l) => l.amount !== 0)
    .map((l) => ({
      account_item_id: l.account,
      tax_code: l.tax,
      section_id: l.section,
      amount: l.amount,
      description: `Amazon 入金 ${s.settlementId}：${l.label}`.slice(0, 250),
    }));
  const body: DealBody = { company_id: companyId, issue_date: todayJst(s.periodEnd), type: "income", ref_number: s.settlementId.slice(0, 50), details };

  const noCarry = (s.beginningBalance ?? 0) === 0;
  const deposited = s.fundTransferStatus === "Succeeded" && s.depositDate !== null;
  if (noCarry && deposited && settings.depositWalletable !== null && s.total === amount) {
    body.payments = [{ date: s.depositDate!, from_walletable_type: "bank_account", from_walletable_id: settings.depositWalletable, amount }];
    return { state: "ready", settled: true, body, amount, note: null };
  }
  const note = !noCarry
    ? `前回からの繰越（${yen(s.beginningBalance ?? 0)}）があり、入金額（${yen(s.total)}）と取引の合計が違うので、未決済で登録します。入金の消し込みは freee で行ってください。`
    : !deposited
      ? "まだ入金が済んでいないので、未決済で登録します。"
      : settings.depositWalletable === null
        ? "入金先の口座を選んでいないので、未決済で登録します。"
        : null;
  return { state: "ready", settled: false, body, amount, note };
}
