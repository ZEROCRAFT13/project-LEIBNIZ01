// 国内の仕入れから freee の取引（支出）の下書きを作る（仕様書 F8「freee への記帳」）。DB を使わないので、そのままテストできる。
//   ・取引の日付は発注日、科目は仕入高（送料などの諸掛を含む）、部門は製造。明細行は仕入れの明細ごと（何を買ったか）
//   ・値引き・ポイントの行はマイナスの行（控除）。どちらも仕入高から引く（ポイントの扱いは税理士に確認して決める）
//   ・金額は DB の値（円の整数）。明細行の合計は取引の金額と必ず同じ。合わなければ要確認で登録させない
//   ・支払いの明細と照合できていれば、その口座からの支払い済み（決済あり）で登録する
//   ・照合できないまま発注の月が終わったら、未決済で登録できる（あとで消し込む）。月の途中は照合を待つ

export type DealSettings = { accountItemId: number; taxCode: number; sectionId: number };

export type PurchaseForDeal = {
  id: number;
  supplier: string;
  orderNo: string | null;
  orderedOn: string;
  total: number;
  paidSource: string | null;
  lines: { description: string; qty: number; unitPrice: number }[];
  /** 照合した支払いの明細（freee の口座） */
  payments: { date: string; walletableType: "bank_account" | "credit_card" | "wallet"; walletableFreeeId: number; amount: number }[];
};

export type DealBody = {
  company_id: number;
  issue_date: string;
  type: "expense" | "income";
  ref_number?: string;
  details: { account_item_id: number; tax_code: number; section_id: number; amount: number; description: string }[];
  payments?: { date: string; from_walletable_type: string; from_walletable_id: number; amount: number }[];
};

export type DealDraft =
  | { state: "ready"; settled: boolean; body: DealBody; amount: number }
  | { state: "waiting" | "review"; reason: string; amount: number };

/** 発注の月が終わったか（今日がその月より後の月） */
export function monthEnded(orderedOn: string, today: string): boolean {
  return today.slice(0, 7) > orderedOn.slice(0, 7);
}

/** freee の明細行の説明（250文字まで） */
export function detailDescription(p: Pick<PurchaseForDeal, "supplier" | "orderNo">, l: PurchaseForDeal["lines"][number]): string {
  const head = `${p.supplier}${p.orderNo ? ` ${p.orderNo}` : ""}`;
  return `${head}：${l.description} ${l.qty}×${l.unitPrice.toLocaleString("ja-JP")}円`.slice(0, 250);
}

export function buildPurchaseDeal(p: PurchaseForDeal, companyId: number, settings: DealSettings | null, today: string): DealDraft {
  const amount = p.total;
  if (!settings) return { state: "review", reason: "freee の勘定科目・税区分・部門を選んでください（この画面の上）。", amount };
  const sum = p.lines.reduce((a, l) => a + l.qty * l.unitPrice, 0);
  if (p.lines.length === 0 || sum !== p.total) {
    return { state: "review", reason: `明細の合計（${sum}円）と仕入れの合計（${p.total}円）が合いません。仕入れを確かめてください。`, amount };
  }
  if (p.total <= 0) return { state: "review", reason: "合計が 0円 の仕入れは記帳しません。", amount };

  const details = p.lines
    .filter((l) => l.qty * l.unitPrice !== 0)
    .map((l) => ({
      account_item_id: settings.accountItemId,
      tax_code: settings.taxCode,
      section_id: settings.sectionId,
      amount: l.qty * l.unitPrice,
      description: detailDescription(p, l),
    }));
  const body: DealBody = { company_id: companyId, issue_date: p.orderedOn, type: "expense", details };
  if (p.orderNo) body.ref_number = p.orderNo.slice(0, 50);

  const paid = p.payments.reduce((a, x) => a + x.amount, 0);
  if (p.paidSource === "statement" && paid === p.total) {
    body.payments = p.payments.map((x) => ({
      date: x.date,
      from_walletable_type: x.walletableType,
      from_walletable_id: x.walletableFreeeId,
      amount: x.amount,
    }));
    return { state: "ready", settled: true, body, amount };
  }
  if (monthEnded(p.orderedOn, today)) return { state: "ready", settled: false, body, amount };
  return {
    state: "waiting",
    reason: "支払いの明細との照合を待っています（発注の月が終わっても照合できなければ、未決済で登録できます）。",
    amount,
  };
}
