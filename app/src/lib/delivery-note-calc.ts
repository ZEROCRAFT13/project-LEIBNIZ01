// PC に同梱する納品書（仕様書 F13）の組み立て（DB を使わない）。
//   ・自社出荷（FBM）用：注文番号・注文日・金額（税込）が載る。1つの注文で1枚
//   ・FBA 用：箱を閉じるときに買う人が決まっていないので、注文番号・宛名・金額はない。1台で1枚
// お客様の名前・住所は、このシステムに持たないので載せない（F5）。

export type DeliveryLine = { name: string; qty: number; mgmtNos: string[]; unitPrice: number; amount: number };
export type FbmDeliveryNote = { orderNo: string; orderedAt: Date; issuedAt: Date; lines: DeliveryLine[]; total: number };

type Order = {
  orderNo: string;
  status: string;
  orderedAt: Date;
  shippedAt: Date | null;
  qty: number;
  linked: number;
  totalAmount: number;
  lines: { skuCode: string; skuName: string; qty: number; unitPrice: number }[];
  units: { mgmtNo: string; skuCode: string }[];
};

/** 自社出荷の納品書。刷れないときは、その理由 */
export function fbmDeliveryNote(o: Order, now: Date): { ok: true; note: FbmDeliveryNote } | { ok: false; message: string } {
  if (o.status === "cancelled") return { ok: false, message: "取り消した注文の納品書は刷れません。" };
  if (o.qty === 0 || o.linked !== o.qty) return { ok: false, message: `納品書は、出荷する個体を全部結びつけると刷れます（いま ${o.linked} / ${o.qty}台）。` };
  // 同じ機種の明細が2つに分かれていても、個体は1回ずつ載せる
  const rest = [...o.units];
  const lines = o.lines.map((l) => {
    const mgmtNos: string[] = [];
    while (mgmtNos.length < l.qty) {
      const i = rest.findIndex((u) => u.skuCode === l.skuCode);
      if (i < 0) break;
      mgmtNos.push(rest.splice(i, 1)[0].mgmtNo);
    }
    return { name: l.skuName, qty: l.qty, mgmtNos, unitPrice: l.unitPrice, amount: l.unitPrice * l.qty };
  });
  if (lines.reduce((n, l) => n + l.amount, 0) !== o.totalAmount) {
    return { ok: false, message: "明細の金額を足した額と、注文の合計が合いません。注文の金額を確かめてください。" };
  }
  return { ok: true, note: { orderNo: o.orderNo, orderedAt: o.orderedAt, issuedAt: o.shippedAt ?? now, lines, total: o.totalAmount } };
}
